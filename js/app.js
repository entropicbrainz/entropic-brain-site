// Entropic Brain Explorer — loads data/manifest.json (or ?data=<url>) and draws any atlas the datasets use.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { renderPlots, watchResize, esc, fp, fnum } from './plots.js';

const params = new URLSearchParams(location.search);
const DATA = (params.get('data') || 'data/').replace(/\/?$/, '/');
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------ colormaps ---
// sequential: viridis from blue to green-yellow (its dark purple end left out, to stay visible on the dark page)
const SEQ = [[59,82,139],[44,114,142],[33,145,140],[40,174,128],[94,201,98],[170,220,50],[253,231,37]];
const DIV = [[33,102,172],[67,147,195],[146,197,222],[209,229,240],[240,240,240],[253,219,199],[244,165,130],[214,96,77],[178,24,43]];
function sampleMap(stops, t) {
  if (!Number.isFinite(t)) return null;
  t = Math.min(1, Math.max(0, t));
  const x = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(x)), f = x - i;
  return [0, 1, 2].map((k) => (stops[i][k] + (stops[i + 1][k] - stops[i][k]) * f) / 255);
}
const cssGradient = (s) => `linear-gradient(90deg, ${s.map((c, i) => `rgb(${c}) ${(100 * i) / (s.length - 1)}%`).join(',')})`;
const toLin = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const NO_DATA = [0.30, 0.32, 0.36], MEDIAL = [0.16, 0.18, 0.22];

// ---------------------------------------------------------------- names ---
const NET = { Vis: 'Visual', SomMot: 'Somatomotor', DorsAttn: 'Dorsal attention', SalVentAttn: 'Salience / ventral attention',
  Limbic: 'Limbic', Cont: 'Frontoparietal control', Default: 'Default mode' };
const pretty = (n) => String(n).replace(/^Cerebellar_Region(\d+)$/, 'Cerebellar region $1').replace(/^LH_/, 'L ').replace(/^RH_/, 'R ').replace(/^L_/, 'L ').replace(/^R_/, 'R ').replace(/_/g, ' ');
const fmt = (v) => (v == null || !Number.isFinite(v) ? '–' : fnum(v));

// ---------------------------------------------------------------- state ---
const state = { family: 'all', datasetId: null, view: null, cond: null, diff: null, surf: 'pial', glass: false,
  unit: 0, frame: 0, playing: false, subject: 0, hiddenHemi: null };
let manifest, brain = null, D = null, raw = null, display = null;
const cache = new Map();
const getJSON = (url) => {
  if (!cache.has(url)) cache.set(url, fetch(url).then((r) => { if (!r.ok) throw new Error(`${r.status} ${url}`); return r.json(); }));
  return cache.get(url);
};
const dataset = () => manifest.datasets.find((d) => d.id === state.datasetId);
const measureInfo = (id) => manifest.measures.find((m) => m.id === id);
const label = (c) => dataset()?.condition_labels?.[c] || c;

// ---------------------------------------------------------------- three ---
const canvas = $('brainCanvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, 1, 1, 5000);
camera.up.set(0, 0, 1);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xdde6ff, 0x202030, 1.1));
const head = new THREE.DirectionalLight(0xffffff, 1.9);
camera.add(head); head.position.set(0.3, 0.5, 1); scene.add(camera);
const hemis = {};
const cortexMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.02 });
const extraGroup = new THREE.Group(); scene.add(extraGroup);
let extra = []; // {mesh, region, structure}

async function loadMeshes() {
  for (const h of ['lh', 'rh']) {
    const [p, inf] = await Promise.all([getJSON(`assets/meshes/pial_${h}.json`), getJSON(`assets/meshes/inflated_${h}.json`)]);
    const geom = new THREE.BufferGeometry(), n = p.v.length / 3;
    const pial = new Float32Array(p.v), infl = new Float32Array(inf.v);
    for (let i = 0; i < n; i++) infl[3 * i] += h === 'lh' ? -46 : 46;
    geom.setIndex(p.f);
    const norms = {};
    for (const [k, arr] of [['pial', pial], ['inflated', infl]]) {
      geom.setAttribute('position', new THREE.BufferAttribute(arr, 3)); geom.computeVertexNormals();
      norms[k] = geom.getAttribute('normal').array.slice();
    }
    const colors = new Float32Array(n * 3).fill(0.3);
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mesh = new THREE.Mesh(geom, cortexMat); mesh.userData.hemi = h; scene.add(mesh);
    hemis[h] = { mesh, geom, n, colors, pos: { pial, inflated: infl }, norm: norms };
  }
  setSurface('pial');
}
function setSurface(s) {
  state.surf = s;
  for (const h of Object.values(hemis)) {
    h.geom.setAttribute('position', new THREE.BufferAttribute(h.pos[s], 3));
    h.geom.setAttribute('normal', new THREE.BufferAttribute(h.norm[s], 3));
    h.geom.computeBoundingSphere();
  }
  document.querySelectorAll('#surfBtns button').forEach((b) => b.classList.toggle('on', b.dataset.surf === s));
  updateExtraVisibility();
}
function setGlass(on) {
  state.glass = on;
  cortexMat.transparent = on; cortexMat.opacity = on ? 0.16 : 1; cortexMat.depthWrite = !on; cortexMat.needsUpdate = true;
  $('glassBtn').classList.toggle('on', on);
  updateExtraVisibility();
}
let covered = null; // regions that carry a value in the current measure (null = all)
function updateExtraVisibility() {
  // cerebellum / brainstem: always shown (outside the cortex); subcortex: with the glass cortex;
  // shapes with no value in the current measure are hidden
  for (const e of extra) e.mesh.visible = state.surf === 'pial' && (e.structure !== 'subcortex' || state.glass) &&
    (!covered || (e.labels ? [...e.regions].some((r) => covered.has(r)) : covered.has(e.region)));
}
const CAMS = {
  left: { pos: [-1, 0, 0], up: [0, 0, 1] }, right: { pos: [1, 0, 0], up: [0, 0, 1] },
  lmed: { pos: [1, 0, 0], up: [0, 0, 1], hide: 'rh', target: [-30, -18, 10] },
  rmed: { pos: [-1, 0, 0], up: [0, 0, 1], hide: 'lh', target: [30, -18, 10] },
  top: { pos: [0, 0, 1], up: [0, 1, 0] }, bottom: { pos: [0, 0, -1], up: [0, 1, 0] },
  front: { pos: [0, 1, 0], up: [0, 0, 1] }, back: { pos: [0, -1, 0], up: [0, 0, 1] },
};
function setCamera(key) {
  const c = CAMS[key], t = new THREE.Vector3(...(c.target || [0, -18, 5]));
  if (state.surf === 'inflated' && c.target) t.x = c.target[0] > 0 ? 46 : -46;
  camera.up.set(...c.up);
  camera.position.copy(t).add(new THREE.Vector3(...c.pos).multiplyScalar(camDistance()));
  state.cam = key;
  controls.target.copy(t); controls.update();
  state.hiddenHemi = c.hide || null;
  for (const [h, o] of Object.entries(hemis)) o.mesh.visible = h !== state.hiddenHemi;
  document.querySelectorAll('#camBtns button').forEach((b) => b.classList.toggle('on', b.dataset.cam === key));
}
// back the camera off on narrow (portrait) viewers so the whole brain fits
const camDistance = () => 360 * Math.max(1, 1.35 / (camera.aspect || 1.6));
function resize() {
  const r = canvas.parentElement.getBoundingClientRect();
  if (!r.width) return;
  renderer.setSize(r.width, r.height, false); camera.aspect = r.width / r.height; camera.updateProjectionMatrix();
  if (state.cam) { // keep the view direction, adjust the distance
    const dir = camera.position.clone().sub(controls.target).normalize();
    camera.position.copy(controls.target).add(dir.multiplyScalar(camDistance())); controls.update();
  }
}
new ResizeObserver(resize).observe(canvas.parentElement);

// ---------------------------------------------------------------- atlas ---
async function loadBrain(ds) {
  const key = ds.atlas.join('+');
  if (brain && brain.key === key) return;
  const comps = await Promise.all(ds.atlas.map((a) => getJSON(`assets/atlases/${a}.json`)));
  const regions = [], lh = new Int32Array(hemis.lh.n).fill(-1), rh = new Int32Array(hemis.rh.n).fill(-1);
  extraGroup.clear(); extra = [];
  let hasSurface = false;
  comps.forEach((a, ci) => {
    const start = ds.atlas_regions[ci].start;
    a.regions.forEach((r) => regions.push({ ...r, atlas: a.id }));
    if (a.lh) {
      hasSurface = true;
      a.lh.forEach((v, i) => { if (v >= 0) lh[i] = start + v; });
      a.rh.forEach((v, i) => { if (v >= 0) rh[i] = start + v; });
    }
    for (const [ri, m] of Object.entries(a.meshes || {})) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(m.v), 3)); g.setIndex(m.f); g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ roughness: 0.5, color: 0x777777 }));
      mesh.userData.region = start + +ri;
      extraGroup.add(mesh); extra.push({ mesh, region: start + +ri, structure: a.regions[+ri].structure });
    }
    for (const sf of a.surfaces || []) { // one shape coloured per vertex by region (the cerebellum)
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(sf.v), 3)); g.setIndex(sf.f); g.computeVertexNormals();
      const labels = Int32Array.from(sf.r, (r) => (r >= 0 ? start + r : -1));
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(labels.length * 3).fill(0.3), 3));
      const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55 }));
      mesh.userData.labels = labels;
      extraGroup.add(mesh); extra.push({ mesh, labels, regions: new Set(labels), structure: a.regions[sf.r.find((r) => r >= 0)]?.structure || 'cerebellum' });
    }
  });
  brain = { key, regions, lh, rh, hasSurface };
  updateExtraVisibility();
}

// -------------------------------------------------------------- painting ---
function regionValues() {
  // values per atlas region from the current display (unit values spread to their regions)
  const vals = new Float32Array(brain.regions.length).fill(NaN);
  if (!display) return vals;
  if (display.byRegion) return display.byRegion;
  D.units.forEach((u, k) => u.regions.forEach((r) => { vals[r] = display.byUnit[k]; }));
  return vals;
}
function paint() {
  if (!brain || !hemis.lh) return;
  const vals = regionValues(), { lo, hi, cmap } = display || { lo: 0, hi: 1, cmap: SEQ };
  const focus = focusRegions();
  const rgb = Array.from(vals, (v, r) => {
    let c = sampleMap(cmap, (v - lo) / (hi - lo || 1)) || NO_DATA;
    c = c.map(toLin);
    if (focus && !focus.has(r)) { const g = 0.05 + 0.08 * (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]); c = [g, g, g * 1.08]; } // unselected: grey
    return c;
  });
  for (const h of ['lh', 'rh']) {
    const lab = brain[h], col = hemis[h].colors;
    for (let i = 0; i < lab.length; i++) {
      const c = lab[i] < 0 ? MEDIAL.map(toLin) : rgb[lab[i]];
      col[3 * i] = c[0]; col[3 * i + 1] = c[1]; col[3 * i + 2] = c[2];
    }
    hemis[h].geom.getAttribute('color').needsUpdate = true;
  }
  extra.forEach((e) => {
    if (!e.labels) { e.mesh.material.color.setRGB(...rgb[e.region], THREE.LinearSRGBColorSpace); return; }
    const col = e.mesh.geometry.getAttribute('color');
    e.labels.forEach((r, i) => { const c = r >= 0 ? rgb[r] : NO_DATA; col.array[3 * i] = c[0]; col.array[3 * i + 1] = c[1]; col.array[3 * i + 2] = c[2]; });
    col.needsUpdate = true;
  });
}
function focusRegions() {
  if (!D || state.view === 'raw' || !state.focusOn || D.measure.level !== 'network') return null;
  const u = D.units[state.unit];
  if (!u || u.summary) return null;
  return new Set(u.regions); // empty set = not drawable: the whole brain turns grey
}
function viewerNote() {
  const u = D && state.view !== 'raw' && D.measure.level === 'network' ? D.units[state.unit] : null;
  const show = !!(u && !u.summary && !u.regions.length);
  $('viewerNote').hidden = !show;
  if (show) $('viewerNote').innerHTML = `<b>${esc(u.label)}</b> is not part of the atlas drawn here, so it cannot be shown on the brain. Its values are in the plots and table below.`;
}
function drawColorbar() {
  const el = $('colorbar');
  if (!display) { el.innerHTML = ''; return; }
  el.innerHTML = `<span class="lbl">${esc(display.label)}</span><span>${fmt(display.lo)}</span><div class="bar" style="background:${cssGradient(display.cmap)}"></div><span>${fmt(display.hi)}</span>`;
}

// ------------------------------------------------------------------ UI ---
function buttons(el, items, onClick) {
  el.innerHTML = '';
  for (const it of items) {
    const b = document.createElement('button');
    b.innerHTML = it.html ?? esc(it.label);
    if (it.on) b.classList.add('on');
    if (it.cls) b.classList.add(it.cls);
    if (it.disabled) { b.disabled = true; b.title = it.title || 'No data for this dataset'; }
    b.onclick = () => onClick(it);
    el.appendChild(b);
  }
}
const visibleDatasets = () => manifest.datasets.filter((d) => state.family === 'all' || d.family === state.family);
function renderControls() {
  buttons($('familyBtns'), [{ id: 'all', label: 'All datasets' }, ...manifest.families].map((f) => ({ ...f, on: f.id === state.family })), (f) => {
    state.family = f.id; const l = visibleDatasets();
    if (!l.some((d) => d.id === state.datasetId) && l.length) return selectDataset(l[0].id);
    renderControls();
  });
  buttons($('datasetBtns'), visibleDatasets().map((d) => ({ id: d.id, label: d.title, on: d.id === state.datasetId,
    html: `${esc(d.title)}${d.sharing === 'group-only' ? '<span class="tag">group</span>' : ''}` })), (d) => selectDataset(d.id));
  const ds = dataset(); if (!ds) return;
  const views = [{ id: 'raw', label: 'Raw' }, ...manifest.measures.map((m) => ({ id: m.id, label: m.short || m.label,
    html: `${esc(m.short || m.label)}${m.level === 'whole-brain' ? '<span class="tag">whole brain</span>' : ''}` }))];
  buttons($('viewBtns'), views.map((v) => ({ ...v, on: v.id === state.view, disabled: !ds.available.includes(v.id) })), (v) => selectView(v.id));
  const conds = ds.conditions.map((c) => ({ cond: c, label: label(c), on: !state.diff && state.cond === c }));
  const diffs = state.view === 'raw' ? [] : ds.conditions.filter((c) => c !== ds.baseline)
    .map((c) => ({ diff: [c, ds.baseline], label: `${c} − ${ds.baseline}`, cls: 'diff', on: state.diff && state.diff[0] === c }));
  buttons($('condBtns'), [...conds, ...diffs], (it) => { if (it.diff) state.diff = it.diff; else { state.cond = it.cond; state.diff = null; } update(); });
}
async function selectDataset(id) {
  stopPlay();
  state.datasetId = id;
  const ds = dataset();
  state.cond = ds.conditions.find((c) => c !== ds.baseline) || ds.conditions[0];
  state.diff = null; state.unit = 0; state.subject = 0; state.frame = 0; state.focusOn = false;
  if (!ds.available.includes(state.view)) state.view = ds.available.find((v) => v !== 'raw') || ds.available[0];
  $('demoBanner').hidden = !ds.demo;
  if (ds.atlas.length) await loadBrain(ds);
  update();
}
function selectView(v) { stopPlay(); state.view = v; state.unit = 0; state.focusOn = false; if (v === 'raw') state.diff = null; update(); }
function selectUnit(k, fromBrain) {
  state.unit = k; state.focusOn = true;
  paint(); viewerNote(); renderUnit(); renderNetworks(); renderTop(); if (D) drawPlots();
  if (fromBrain && !$('plots').hidden && D.measure.level !== 'whole-brain') {/* keep scroll */}
}

// ------------------------------------------------------------- update ---
async function update() {
  renderControls();
  const ds = dataset(); if (!ds) return;
  $('loading').hidden = false; $('loading').textContent = 'Loading…';
  try {
    if (state.view === 'raw') { raw = await getJSON(`${DATA}${ds.id}/raw.json`); D = null; setupPlayer(); display = rawDisplay(); }
    else { D = await getJSON(`${DATA}${ds.id}/${state.view}.json`); raw = null; $('player').hidden = true; display = measureDisplay(); }
  } catch (e) { console.error(e); $('loading').textContent = `Could not load: ${e.message}`; return; }
  $('loading').hidden = true;
  covered = D && D.measure.level !== 'whole-brain' ? new Set(D.units.filter((u) => !u.excluded).flatMap((u) => u.regions)) : null;
  updateExtraVisibility();
  const wholeBrain = D && D.measure.level === 'whole-brain';
  $('stage').classList.toggle('no-brain', wholeBrain || !brain);
  $('plots').hidden = !D;
  $('netCard').hidden = !D || wholeBrain;
  if (!wholeBrain) { resize(); paint(); }
  viewerNote();
  drawColorbar(); renderInfo(); renderUnit(); renderNetworks(); renderTop();
  if (D) drawPlots();
}
const compareCond = () => { const ds = dataset(); return state.diff ? state.diff[0] : ds.conditions.find((c) => c !== ds.baseline); };
function drawPlots() {
  const u = D.units[state.unit], lvl = D.measure.level;
  $('unitTitle').textContent = u ? (lvl === 'region' ? pretty(u.label) : u.label) : '';
  $('unitHint').textContent = lvl === 'whole-brain' ? '' : 'You can also click the brain or a table row.';
  $('unitPickLabel').textContent = lvl === 'region' ? 'Region' : lvl === 'network' ? 'Network' : 'Whole brain';
  const chips = $('unitChips'), sel = $('unitSelect');
  chips.hidden = lvl !== 'network'; sel.hidden = lvl !== 'region';
  if (lvl === 'network') {
    chips.innerHTML = D.units.map((x, k) => `<button data-k="${k}" class="${k === state.unit ? 'on' : ''}">${esc(x.label)}${x.regions.length || x.summary ? '' : ' ○'}</button>`).join('');
    chips.querySelectorAll('button').forEach((b) => (b.onclick = () => selectUnit(+b.dataset.k)));
  } else if (lvl === 'region') {
    sel.innerHTML = D.units.map((x, k) => `<option value="${k}" ${k === state.unit ? 'selected' : ''}>${esc(pretty(x.label))}${x.excluded ? ' (greyed out)' : ''}</option>`).join('');
    sel.onchange = () => selectUnit(+sel.value);
  }
  renderPlots(D, dataset(), state.unit, compareCond(), (k) => selectUnit(k), label);
}
function measureDisplay() {
  const ds = dataset(), m = D.measure, short = m.short || m.label;
  if (m.level === 'whole-brain') return null;
  const drawn = D.units.map((u) => u.regions.length > 0 && !u.summary);
  if (state.diff) {
    const [a, b] = state.diff, t = D.tests[a];
    let mx = 0;
    for (const c of Object.keys(D.tests)) D.tests[c].d.forEach((v, k) => { if (drawn[k] && v != null) mx = Math.max(mx, Math.abs(v)); });
    return { byUnit: D.units.map((_, k) => t?.d[k] ?? NaN), lo: -mx, hi: mx, cmap: DIV, diverging: true,
      label: `Effect size d of ${short} (${a} − ${b})` };
  }
  let lo = Infinity, hi = -Infinity;
  for (const c of Object.values(D.summary)) c.mean.forEach((v, k) => { if (drawn[k] && v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
  return { byUnit: D.summary[state.cond].mean.map((v) => v ?? NaN), lo, hi, cmap: SEQ,
    label: `${short} · ${label(state.cond)}${m.units ? ` (${m.units})` : ''}` };
}
function rawDisplay() {
  const s = raw.conditions[state.cond]?.[state.subject]; if (!s) return null;
  return { byRegion: Float32Array.from(s.ts[state.frame]), lo: -2.5, hi: 2.5, cmap: DIV, diverging: true, label: 'BOLD (z)' };
}

// ------------------------------------------------------------- player ---
let lastTick = 0;
function setupPlayer() {
  const subs = raw.conditions[state.cond] || [];
  if (state.subject >= subs.length) state.subject = 0;
  $('player').hidden = false;
  $('subjectSel').innerHTML = subs.map((s, i) => `<option value="${i}" ${i === state.subject ? 'selected' : ''}>${esc(s.id)}</option>`).join('');
  const T = subs[state.subject]?.ts.length || 1;
  state.frame = Math.min(state.frame, T - 1); $('frameSlider').max = T - 1; $('frameSlider').value = state.frame; frameLabel();
}
function frameLabel() { $('frameLabel').textContent = `t = ${(state.frame * (raw?.tr || 1)).toFixed(0)} s`; }
function setFrame(f) {
  const s = raw.conditions[state.cond][state.subject];
  state.frame = (f + s.ts.length) % s.ts.length; $('frameSlider').value = state.frame; frameLabel();
  display = rawDisplay(); paint(); drawTimeseries();
}
function stopPlay() { state.playing = false; $('playBtn').textContent = '▶'; }
function tick(t) {
  if (state.playing && raw && t - lastTick > 1000 / +$('speedSel').value) { lastTick = t; setFrame(state.frame + 1); }
  controls.update(); renderer.render(scene, camera); requestAnimationFrame(tick);
}

// --------------------------------------------------------- side panels ---
function renderInfo() {
  const ds = dataset(), fam = manifest.families.find((f) => f.id === ds.family), m = D ? measureInfo(state.view) : null;
  const atl = ds.atlas.map((a) => esc(manifest.atlases[a]?.label || a)).join(' + ') || '–';
  const n = D ? ds.conditions.map((c) => `${esc(label(c))}: n=${D.summary[c]?.n[0] ?? 0}`).join(' · ') : '';
  $('infoCard').innerHTML = `<h3>${esc(fam?.label || '')}</h3><div class="region-name">${esc(ds.title)}
      <span class="badge ${ds.sharing === 'group-only' ? 'private' : ''}">${ds.sharing === 'group-only' ? 'group results only' : 'per-subject values'}</span></div>
    ${ds.description ? `<div class="desc">${esc(ds.description)}</div>` : ''}
    ${m ? `<div class="desc"><b>${esc(m.label)}</b>${m.description ? ` — ${esc(m.description)}` : ''}</div>` : '<div class="desc">Region-wise BOLD signal (z-scored), one subject at a time. Press play.</div>'}
    <div class="kv"><span>Atlas</span><span>${atl}</span>
    <span>Design</span><span>${ds.design === 'within' ? 'within-subject (same people in every condition)' : 'between groups'}</span>
    ${n ? `<span>Subjects</span><span>${n}</span>` : ''}
    ${ds.reference ? `<span>Source</span><span>${esc(ds.reference)}</span>` : ''}
    ${ds.contact_public ? `<span>Contact</span><span>${esc(ds.contact_public)}</span>` : ''}</div>
    ${state.view === 'raw' ? '<div class="note">Raw signals are not averaged: resting-state time series are not time-locked across people.</div>' : ''}`;
}
function renderUnit() {
  const body = $('unitBody'), tsC = $('tsCanvas');
  tsC.hidden = !(state.view === 'raw' && state.rawRegion != null);
  if (state.view === 'raw') {
    $('unitCardTitle').textContent = 'Selected region';
    body.innerHTML = state.rawRegion == null ? 'Click a region to see its signal.' : `<div class="region-name">${esc(pretty(brain.regions[state.rawRegion].name))}</div>`;
    drawTimeseries(); return;
  }
  if (!D) return;
  const u = D.units[state.unit], ds = dataset(), t = D.tests[compareCond()];
  $('unitCardTitle').textContent = D.measure.level === 'region' ? 'Selected region' : D.measure.level === 'network' ? 'Selected network' : 'Whole brain';
  if (u.excluded) { body.innerHTML = `<div class="region-name">${esc(pretty(u.label))}</div><div class="note">Greyed out: ${esc(u.excluded)} (rule: missing in 25% or more of a group).</div>`; return; }
  body.innerHTML = `<div class="region-name">${esc(pretty(u.label))}</div>
    <div class="region-vals">${ds.conditions.map((c) => { const S = D.summary[c]; return S ? `<span>${esc(c.padEnd(9, ' '))} ${fmt(S.mean[state.unit])} ± ${fmt(S.sd[state.unit])} (n=${S.n[state.unit]})</span>` : ''; }).join('')}
    ${t ? `<span>d ${fmt(t.d[state.unit])} · p ${fp(t.p[state.unit])}${t.adj_p[state.unit] != null ? ` · adj. p ${fp(t.adj_p[state.unit])}` : ''}</span>` : ''}</div>
    ${D.measure.level === 'network' ? `<div class="muted" style="font-size:12px;margin-top:6px">${u.regions.length ? 'Coloured on the brain.' : 'Not drawn on the brain (no matching atlas regions).'}</div>` : ''}`;
}
function drawTimeseries() {
  const r = state.rawRegion, c = $('tsCanvas');
  if (r == null || !raw || c.hidden) return;
  const ts = raw.conditions[state.cond][state.subject].ts, w = c.clientWidth, h = c.clientHeight, dpr = devicePixelRatio;
  c.width = w * dpr; c.height = h * dpr; const g = c.getContext('2d'); g.scale(dpr, dpr);
  const y = (v) => h / 2 - (v / 3.2) * (h / 2);
  g.strokeStyle = '#243045'; g.beginPath(); g.moveTo(0, y(0)); g.lineTo(w, y(0)); g.stroke();
  g.strokeStyle = '#5cc8ff'; g.lineWidth = 1.3; g.beginPath();
  ts.forEach((row, i) => { const x = (i / (ts.length - 1)) * w; i ? g.lineTo(x, y(row[r])) : g.moveTo(x, y(row[r])); }); g.stroke();
  const x = (state.frame / (ts.length - 1)) * w; g.strokeStyle = '#ffb547'; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
}
function bar(v, lo, hi, cmap, diverging) {
  const span = hi - lo || 1, t = Math.min(1, Math.max(0, (v - lo) / span)), zero = diverging ? (0 - lo) / span : 0;
  const [r, g, b] = (sampleMap(cmap, t) || NO_DATA).map((x) => Math.round(x * 255));
  return `<div class="net-track"><div class="net-fill" style="left:${Math.min(t, zero) * 100}%;width:${Math.max(Math.abs(t - zero) * 100, 0.8)}%;background:rgb(${r},${g},${b})"></div>${diverging ? `<div class="net-zero" style="left:${zero * 100}%"></div>` : ''}</div>`;
}
function renderNetworks() {
  const el = $('netBars');
  if (!D || !display || D.measure.level === 'whole-brain') { el.innerHTML = ''; return; }
  const { lo, hi, cmap, diverging } = display;
  if (D.measure.level === 'network') {
    $('netTitle').textContent = 'Networks';
    el.innerHTML = D.units.map((u, k) => {
      const v = display.byUnit[k];
      return `<div class="net-row click ${k === state.unit ? 'on' : ''}" data-k="${k}"><span>${esc(u.label)}${u.regions.length || u.summary ? '' : ' ○'}</span>${Number.isFinite(v) ? bar(v, lo, hi, cmap, diverging) : '<div></div>'}<span class="v">${fmt(v)}</span></div>`;
    }).join('');
    el.querySelectorAll('.net-row').forEach((d) => (d.onclick = () => selectUnit(+d.dataset.k)));
    return;
  }
  // region level: average of the regions in each atlas network
  $('netTitle').textContent = 'Average by network';
  const sums = {}, cnt = {};
  D.units.forEach((u, k) => { const v = display.byUnit[k]; if (!Number.isFinite(v)) return; const n = brain.regions[u.regions[0]].network || brain.regions[u.regions[0]].structure;
    sums[n] = (sums[n] || 0) + v; cnt[n] = (cnt[n] || 0) + 1; });
  el.innerHTML = Object.keys(sums).map((n) => `<div class="net-row"><span>${esc(NET[n] || n)}</span>${bar(sums[n] / cnt[n], lo, hi, cmap, diverging)}<span class="v">${fmt(sums[n] / cnt[n])}</span></div>`).join('');
}
function renderTop() {
  const el = $('topList');
  if (!D || !display || D.measure.level !== 'region') { $('topCard').hidden = true; return; }
  $('topCard').hidden = false;
  const idx = D.units.map((_, k) => k).filter((k) => Number.isFinite(display.byUnit[k]));
  if (display.diverging) { idx.sort((a, b) => Math.abs(display.byUnit[b]) - Math.abs(display.byUnit[a])); $('topTitle').textContent = 'Largest effects'; }
  else { idx.sort((a, b) => display.byUnit[b] - display.byUnit[a]); $('topTitle').textContent = 'Highest regions'; }
  el.innerHTML = idx.filter((k) => !D.units[k].excluded).slice(0, 10).map((k) => `<li data-k="${k}" class="${k === state.unit && state.focusOn ? 'on' : ''}">${esc(pretty(D.units[k].label))}<span class="v">${fmt(display.byUnit[k])}</span></li>`).join('');
  el.querySelectorAll('li').forEach((li) => (li.onclick = () => selectUnit(+li.dataset.k)));
}

// ------------------------------------------------------------- picking ---
const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
function pick(ev) {
  const r = canvas.getBoundingClientRect();
  mouse.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(mouse, camera);
  const targets = [...Object.values(hemis).filter((h) => h.mesh.visible).map((h) => h.mesh), ...extra.filter((e) => e.mesh.visible).map((e) => e.mesh)];
  const hit = ray.intersectObjects(targets, false)[0];
  if (!hit || !brain) return null;
  if (hit.object.userData.region != null) return hit.object.userData.region;
  if (hit.object.userData.labels) { const r = hit.object.userData.labels[hit.face.a]; return r >= 0 ? r : null; }
  const reg = brain[hit.object.userData.hemi][hit.face.a];
  return reg >= 0 ? reg : null;
}
const unitOf = (r) => (D ? D.units.findIndex((u) => !u.summary && u.regions.includes(r)) : -1);
let downAt = null;
canvas.addEventListener('pointerdown', (e) => (downAt = [e.clientX, e.clientY]));
canvas.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
  const r = pick(e); if (r == null) return;
  if (state.view === 'raw') { state.rawRegion = r; renderUnit(); return; }
  const k = unitOf(r); if (k >= 0) selectUnit(k, true);
});
canvas.addEventListener('pointermove', (e) => {
  const tip = $('tooltip'); if (e.buttons) { tip.hidden = true; return; }
  const r = pick(e); if (r == null || !display) { tip.hidden = true; return; }
  const rr = canvas.getBoundingClientRect(), v = regionValues()[r], reg = brain.regions[r];
  const k = state.view === 'raw' ? -1 : unitOf(r);
  const unitLbl = D && D.measure.level === 'network' ? (k >= 0 ? D.units[k].label : 'no value for this region') : (NET[reg.network] || reg.network || reg.structure);
  tip.style.left = `${e.clientX - rr.left}px`; tip.style.top = `${e.clientY - rr.top}px`;
  const ex = k >= 0 && D?.units[k]?.excluded;
  tip.innerHTML = `${esc(pretty(reg.name))} <span class="muted">· ${esc(unitLbl)}</span><br>${ex ? `<span class="muted">greyed out: ${esc(ex)}</span>` : `<b>${fmt(v)}</b> <span class="muted">${esc(display.label)}</span>`}`;
  tip.hidden = false;
});
canvas.addEventListener('pointerleave', () => ($('tooltip').hidden = true));

// --------------------------------------------------------------- wiring ---
document.querySelectorAll('#surfBtns button').forEach((b) => (b.onclick = () => setSurface(b.dataset.surf)));
document.querySelectorAll('#camBtns button').forEach((b) => (b.onclick = () => setCamera(b.dataset.cam)));
$('glassBtn').onclick = () => setGlass(!state.glass);
$('playBtn').onclick = () => { state.playing = !state.playing; $('playBtn').textContent = state.playing ? '❚❚' : '▶'; };
$('frameSlider').oninput = (e) => { stopPlay(); setFrame(+e.target.value); };
$('subjectSel').onchange = (e) => { state.subject = +e.target.value; setupPlayer(); setFrame(state.frame); };

(async function init() {
  try { manifest = await getJSON(`${DATA}manifest.json`); }
  catch (e) { $('loading').textContent = `Could not load ${DATA}manifest.json`; return; }
  resize(); await loadMeshes(); setCamera('left'); requestAnimationFrame(tick); watchResize();
  if (manifest.datasets.length) await selectDataset(manifest.datasets[0].id);
  else $('loading').textContent = 'No datasets yet.';
})();
