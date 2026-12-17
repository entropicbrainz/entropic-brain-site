// Panels A (conditions), B (sex), C (age) + the statistics table, for one unit of a measure.
// Works with per-subject data (points, violins) and with group-only data (means ± SD, fitted lines).
export const COND_COL = ['#6fa8dc', '#e8845a', '#8fcf72', '#c9a0ff', '#f2c94c', '#5fd3c4'];
const SEX_COL = { F: '#d58bbd', M: '#4fb39a' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f2 = (v) => (v == null || !Number.isFinite(v) ? '–' : v.toFixed(2));
export const fp = (p) => (p == null || !Number.isFinite(p) ? '–' : p < 0.001 ? '< 0.001' : p.toFixed(3));
export const fnum = (v) => (v == null || !Number.isFinite(v) ? '–' : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : Math.abs(v) >= 1 ? v.toFixed(2) : v.toFixed(3));
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

function niceTicks(lo, hi, n = 5) {
  const span = hi - lo || 1, step0 = span / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || step0;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}
function kde(vals, steps = 40) {
  const n = vals.length;
  if (n < 3) return [];
  const lo = Math.min(...vals), hi = Math.max(...vals), m = mean(vals);
  const sd = Math.sqrt(vals.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)) || 1, bw = 1.06 * sd * n ** -0.2;
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const y = lo + ((hi - lo) * i) / steps;
    let d = 0; for (const v of vals) d += Math.exp(-0.5 * ((y - v) / bw) ** 2);
    out.push([y, d / (n * bw)]);
  }
  return out;
}
const jitter = (j, w) => ((((j * 7919) % 101) / 101) - 0.5) * w;
function violin(dens, cx, halfW, maxD, Y, side) {
  if (!dens.length) return '';
  const w = (d) => (d / maxD) * halfW;
  const right = dens.map(([y, d]) => `${cx + (side === -1 ? 0 : w(d))},${Y(y)}`);
  const left = dens.slice().reverse().map(([y, d]) => `${cx - (side === 1 ? 0 : w(d))},${Y(y)}`);
  return `M${right.join('L')}L${left.join('L')}Z`;
}
function frame(el) { return { W: el.clientWidth, H: el.clientHeight, ml: 44, mr: 8, mt: 28, mb: 46 }; }
function yAxis(Y, yr, x0, x1) {
  return niceTicks(yr[0], yr[1]).map((t) => `<line x1="${x0}" x2="${x1}" y1="${Y(t)}" y2="${Y(t)}" stroke="#1d2636"/><text x="${x0 - 6}" y="${Y(t) + 4}" text-anchor="end">${fnum(t)}</text>`).join('');
}
const meanSd = (x, m, sd, Y, col, w = 14) => (m == null ? '' :
  `<line x1="${x}" x2="${x}" y1="${Y(m - (sd || 0))}" y2="${Y(m + (sd || 0))}" stroke="${col}" stroke-width="1.6"/>` +
  `<line x1="${x - w}" x2="${x + w}" y1="${Y(m)}" y2="${Y(m)}" stroke="${col}" stroke-width="3"/>`);

// ---------------------------------------------------------------- panel A ---
function drawGroup(el, D, k, ctx) {
  const { W, H, ml, mr, mt, mb } = frame(el), conds = ctx.conds, yr = ctx.yr;
  const Y = (v) => mt + (1 - (v - yr[0]) / (yr[1] - yr[0])) * (H - mt - mb);
  const X = (i) => ml + ((i + 0.5) / conds.length) * (W - ml - mr);
  const halfW = Math.min(56, (W - ml - mr) / conds.length / 2 - 8);
  let svg = yAxis(Y, yr, ml, W - mr);
  if (D.subjects) {
    const groups = conds.map((c) => D.subjects.filter((s) => s.condition === c && Number.isFinite(s.values[k])));
    if (D.design === 'within') { // lines joining each subject's conditions
      const byId = {};
      groups.forEach((g, i) => g.forEach((s) => { (byId[s.id] ||= [])[i] = s.values[k]; }));
      Object.values(byId).forEach((vs) => {
        let d = ''; vs.forEach((v, i) => { if (v != null) d += `${d ? 'L' : 'M'}${X(i)},${Y(v)}`; });
        if (d.includes('L')) svg += `<path d="${d}" fill="none" stroke="#8b97ab" stroke-opacity=".25"/>`;
      });
    }
    const dens = groups.map((g) => kde(g.map((s) => s.values[k])));
    const maxD = Math.max(1e-9, ...dens.flat().map((d) => d[1]));
    groups.forEach((g, i) => {
      const col = COND_COL[i % COND_COL.length];
      svg += `<path d="${violin(dens[i], X(i), halfW, maxD, Y, 0)}" fill="${col}" fill-opacity=".2" stroke="${col}" stroke-opacity=".55"/>`;
      g.forEach((s, j) => (svg += `<circle cx="${X(i) + (D.design === 'within' ? 0 : jitter(j, halfW * 0.7))}" cy="${Y(s.values[k])}" r="3.2" fill="${col}"/>`));
      if (g.length) svg += `<line x1="${X(i) - halfW * 0.55}" x2="${X(i) + halfW * 0.55}" y1="${Y(mean(g.map((s) => s.values[k])))}" y2="${Y(mean(g.map((s) => s.values[k])))}" stroke="#f2f5fa" stroke-width="3"/>`;
    });
  } else {
    conds.forEach((c, i) => { const S = D.summary[c]; if (S) svg += meanSd(X(i), S.mean[k], S.sd[k], Y, COND_COL[i % COND_COL.length], 18); });
  }
  conds.forEach((c, i) => {
    const n = D.summary[c]?.n[k];
    svg += `<text x="${X(i)}" y="${H - mb + 18}" text-anchor="middle" class="ann">${esc(ctx.label(c))}</text><text x="${X(i)}" y="${H - mb + 33}" text-anchor="middle">n = ${n ?? '–'}</text>`;
  });
  const t = D.tests[ctx.cmp];
  if (t) {
    const lines = [`${ctx.cmp} vs ${D.baseline}`, `d = ${f2(t.d[k])}`, `p = ${fp(t.p[k])}`];
    if (t.adj_p[k] != null) lines.push(`adj. p = ${fp(t.adj_p[k])}`);
    const bx = W - mr - 128;
    svg += `<rect x="${bx}" y="${mt - 22}" width="124" height="${lines.length * 14 + 8}" rx="6" fill="#0f1420" stroke="#2c3a52"/>` +
      lines.map((l, i) => `<text x="${bx + 116}" y="${mt - 8 + i * 14}" text-anchor="end" class="ann" style="font-size:11px">${esc(l)}</text>`).join('');
  }
  el.innerHTML = `<svg>${svg}</svg>`;
}

// ---------------------------------------------------------------- panel B ---
function drawSex(el, D, k, ctx) {
  if (!D.sex) { el.innerHTML = '<p class="muted empty">No sex information for this dataset.</p>'; return; }
  const { W, H, ml, mr, mt, mb } = frame(el), conds = ctx.conds, yr = ctx.yr;
  const Y = (v) => mt + (1 - (v - yr[0]) / (yr[1] - yr[0])) * (H - mt - mb);
  const X = (i) => ml + ((i + 0.5) / conds.length) * (W - ml - mr);
  const halfW = Math.min(56, (W - ml - mr) / conds.length / 2 - 8);
  let svg = yAxis(Y, yr, ml, W - mr);
  conds.forEach((c, i) => {
    const S = D.sex[c]; if (!S) return;
    if (D.subjects) {
      const halves = ['F', 'M'].map((sx) => D.subjects.filter((s) => s.condition === c && s.sex === sx).map((s) => s.values[k]).filter(Number.isFinite));
      const dens = halves.map((v) => kde(v));
      const maxD = Math.max(1e-9, ...dens.flat().map((d) => d[1]));
      ['F', 'M'].forEach((sx, h) => {
        const side = h ? 1 : -1, v = halves[h], col = SEX_COL[sx];
        svg += `<path d="${violin(dens[h], X(i), halfW, maxD, Y, side)}" fill="${col}" fill-opacity=".2" stroke="${col}" stroke-opacity=".55"/>`;
        v.forEach((y, j) => (svg += `<circle cx="${X(i) + side * (halfW * 0.22 + Math.abs(jitter(j, halfW * 0.3)))}" cy="${Y(y)}" r="2.7" fill="${col}"/>`));
        if (v.length) svg += `<line x1="${X(i)}" x2="${X(i) + side * halfW * 0.6}" y1="${Y(mean(v))}" y2="${Y(mean(v))}" stroke="#f2f5fa" stroke-width="3"/>`;
      });
    } else {
      ['F', 'M'].forEach((sx, h) => (svg += meanSd(X(i) + (h ? 16 : -16), S[sx].mean[k], S[sx].sd[k], Y, SEX_COL[sx], 10)));
    }
    svg += `<text x="${X(i)}" y="${mt - 10}" text-anchor="middle" class="ann">p = ${fp(S.p[k])}</text>`;
    svg += `<text x="${X(i)}" y="${H - mb + 18}" text-anchor="middle" class="ann">${esc(ctx.label(c))}</text><text x="${X(i)}" y="${H - mb + 33}" text-anchor="middle">${S.F.n[k]} F, ${S.M.n[k]} M</text>`;
  });
  el.innerHTML = `<svg>${svg}</svg>`;
}

// ---------------------------------------------------------------- panel C ---
function drawAge(el, D, k, ctx) {
  if (!D.age) { el.innerHTML = '<p class="muted empty">No age information for this dataset.</p>'; return; }
  const { W, H, ml, mr, mt, mb } = frame(el), conds = ctx.conds, yr = ctx.yr;
  const lines = conds.map((c) => D.age[c]?.lines[k]).filter(Boolean);
  const xs = lines.flatMap((l) => l.x).concat((D.subjects || []).filter((s) => Number.isFinite(s.age)).map((s) => s.age));
  if (!xs.length) { el.innerHTML = '<p class="muted empty">Not enough age data.</p>'; return; }
  let a0 = Math.min(...xs), a1 = Math.max(...xs); const pad = (a1 - a0) * 0.04 || 1; a0 -= pad; a1 += pad;
  const Y = (v) => mt + (1 - (v - yr[0]) / (yr[1] - yr[0])) * (H - mt - mb);
  const X = (a) => ml + ((a - a0) / (a1 - a0)) * (W - ml - mr);
  let svg = yAxis(Y, yr, ml, W - mr);
  svg += niceTicks(a0, a1, 4).map((t) => `<text x="${X(t)}" y="${H - mb + 18}" text-anchor="middle">${t}</text>`).join('');
  svg += `<text x="${(ml + W - mr) / 2}" y="${H - mb + 36}" text-anchor="middle" class="ann">Age (years)</text>`;
  conds.forEach((c, i) => {
    const col = COND_COL[i % COND_COL.length], L = D.age[c]?.lines[k];
    if (L) {
      const up = L.x.map((x, j) => `${X(x)},${Y(L.hi[j])}`), dn = L.x.map((x, j) => `${X(x)},${Y(L.lo[j])}`).reverse();
      svg += `<path d="M${up.join('L')}L${dn.join('L')}Z" fill="${col}" fill-opacity=".12"/>`;
      svg += `<path d="M${L.x.map((x, j) => `${X(x)},${Y(L.y[j])}`).join('L')}" fill="none" stroke="${col}" stroke-width="2.2"/>`;
    }
    (D.subjects || []).filter((s) => s.condition === c && Number.isFinite(s.age) && Number.isFinite(s.values[k]))
      .forEach((s) => (svg += `<circle cx="${X(s.age)}" cy="${Y(s.values[k])}" r="3" fill="${col}" fill-opacity=".9"/>`));
  });
  el.innerHTML = `<svg>${svg}</svg>`;
}

// ------------------------------------------------------------------ table ---
let showAll = false;
function drawTable(D, ctx, sel, onSelect) {
  const t = D.tests[ctx.cmp], base = D.baseline, cmp = ctx.cmp;
  const table = document.getElementById('statsTable'), more = document.getElementById('tblMore');
  if (!t) { table.innerHTML = ''; more.hidden = true; return; }
  let order = D.units.map((_, i) => i);
  const many = order.length > 25;
  if (many) order.sort((a, b) => (t.p[a] ?? 2) - (t.p[b] ?? 2));
  more.hidden = !many; more.textContent = showAll ? 'Show top 20' : `Show all ${order.length}`;
  more.onclick = () => { showAll = !showAll; drawTable(D, ctx, sel, onSelect); };
  if (many && !showAll) order = order.slice(0, 20);
  const sig = (p) => (p != null && p < 0.05 ? ' class="sig"' : '');
  const hasAdj = t.adj_p.some((v) => v != null);
  let html = `<thead><tr><th>${D.measure.level === 'region' ? 'Region' : 'Unit'}</th><th>mean ${esc(base)}</th><th>mean ${esc(cmp)}</th><th>d</th><th>p</th><th>q (FDR)</th>${hasAdj ? '<th>adj. p</th><th>adj. q</th>' : ''}</tr></thead><tbody>`;
  for (const k of order) {
    const u = D.units[k];
    html += `<tr data-k="${k}" class="${k === sel ? 'on' : ''}"${u.excluded ? ` title="greyed out: ${esc(u.excluded)}"` : ''}><td class="${u.regions.length || u.summary || D.measure.level !== 'network' ? '' : 'offbrain'}">${esc(String(u.label).replace(/^Cerebellar_Region(\d+)$/, 'Cerebellar region $1'))}${u.excluded ? ' ⊘' : ''}</td>
      <td>${fnum(D.summary[base]?.mean[k])}</td><td>${fnum(D.summary[cmp]?.mean[k])}</td><td>${f2(t.d[k])}</td>
      <td${sig(t.p[k])}>${fp(t.p[k])}</td><td${sig(t.q[k])}>${u.summary ? '–' : fp(t.q[k])}</td>
      ${hasAdj ? `<td${sig(t.adj_p[k])}>${fp(t.adj_p[k])}</td><td${sig(t.adj_q[k])}>${u.summary ? '–' : fp(t.adj_q[k])}</td>` : ''}</tr>`;
  }
  table.innerHTML = html + '</tbody>';
  table.querySelectorAll('tr[data-k]').forEach((tr) => (tr.onclick = () => onSelect(+tr.dataset.k)));
  const nTested = D.units.filter((u) => !u.summary).length;
  document.getElementById('tblTitle').textContent = `Statistics · ${cmp} vs ${base}`;
  document.getElementById('statsNote').textContent =
    `${t.test}. ` + (nTested ? `q: Benjamini–Hochberg across ${nTested} ${D.measure.level === 'region' ? 'regions' : 'units'}` +
    `${D.units.some((u) => u.summary) ? ' (whole brain excluded)' : ''}. ` : '') +
    (D.sex ? 'Sex: Welch\'s t-test, F vs M within each condition. ' : '') +
    (D.age ? 'Age: least-squares line with 95% confidence band; Spearman\'s ρ in the legend. ' : '') +
    (D.data === 'group' || D.sharing === 'group-only' ? 'Group results only: bars are mean ± SD. ' : '') +
    (many ? `Sorted by p. ` : '') + 'Orange = p or q < 0.05.' + (D.units.some((u) => u.excluded) ? ` ⊘ = greyed out (missing in 25% or more of a group): ${D.units.filter((u) => u.excluded).length} regions.` : '') + (D.measure.level === 'network' ? ' ○ = not drawn on the brain.' : '');
}

// ------------------------------------------------------------------- main ---
let last = null;
export function renderPlots(D, ds, sel, cmp, onSelect, label) {
  last = { D, ds, sel, cmp, onSelect, label };
  const ex = D.units[sel]?.excluded;
  if (ex) {
    const msg = `<p class="muted empty">Greyed out: ${esc(ex)}. Regions missing in 25% or more of a group are not analysed.</p>`;
    ['figGroup', 'figSex', 'figAge'].forEach((id) => (document.getElementById(id).innerHTML = msg));
    document.getElementById('figLegend').innerHTML = '';
    drawTable(D, { conds: ds.conditions, cmp, label }, sel, onSelect);
    return;
  }
  const conds = ds.conditions.filter((c) => D.summary[c]);
  const vals = [];
  if (D.subjects) D.subjects.forEach((s) => Number.isFinite(s.values[sel]) && vals.push(s.values[sel]));
  conds.forEach((c) => {
    const S = D.summary[c]; if (S && S.mean[sel] != null) vals.push(S.mean[sel] - (S.sd[sel] || 0), S.mean[sel] + (S.sd[sel] || 0));
    ['F', 'M'].forEach((x) => { const s = D.sex?.[c]?.[x]; if (s && s.mean[sel] != null) vals.push(s.mean[sel] - (s.sd[sel] || 0), s.mean[sel] + (s.sd[sel] || 0)); });
    const L = D.age?.[c]?.lines[sel]; if (L) vals.push(...L.lo, ...L.hi);
  });
  let lo = Math.min(...vals), hi = Math.max(...vals); const pad = (hi - lo) * 0.1 || 1; lo -= pad; hi += pad * 1.8;
  const ctx = { conds, yr: [lo, hi], cmp, label };
  drawGroup(document.getElementById('figGroup'), D, sel, ctx);
  drawSex(document.getElementById('figSex'), D, sel, ctx);
  drawAge(document.getElementById('figAge'), D, sel, ctx);
  const ages = D.age ? conds.map((c, i) => `<span><i style="background:${COND_COL[i % COND_COL.length]}"></i>${esc(label(c))}: ρ = ${f2(D.age[c]?.rho[sel])}, p = ${fp(D.age[c]?.p[sel])}</span>`).join('') : '';
  document.getElementById('figLegend').innerHTML = (D.sex ? `<span><i style="background:${SEX_COL.F}"></i>Female</span><span><i style="background:${SEX_COL.M}"></i>Male</span>` : '') +
    (ages ? `<span style="margin-left:auto">Age:</span>${ages}` : '');
  drawTable(D, ctx, sel, onSelect);
}
let ro = null;
export function watchResize() {
  if (ro) return;
  ro = new ResizeObserver(() => { if (last && !document.getElementById('plots').hidden) renderPlots(last.D, last.ds, last.sel, last.cmp, last.onSelect, last.label); });
  ['figGroup', 'figSex', 'figAge'].forEach((id) => ro.observe(document.getElementById(id)));
}
