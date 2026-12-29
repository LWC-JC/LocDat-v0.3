// ===== LocDat Field Borelog export (v0.6.2) =====
// One A4 PDF per soil bore: a printable copy of the Borehole Overview, for initial review.
// Built on the device with jsPDF (jspdf.umd.min.js, stored in the app folder), so it works offline.
//
// Rules this file must keep:
//  - Bars, bands and layer boundaries are drawn to true depth. Text that will not fit beside its
//    depth is moved down or up, with a leader line back to the true depth.
//  - No recorded text is cut off silently. Text too long for its space continues on a Notes page.

const FB = {
  left: 12, width: 186, bandTop: 8, bandH: 19, bottom: 277,
  font: 7.5, line: 3.1, small: 6.2,
  colHead: 6,
  maxPages: 12,          // most log pages used to give crowded text more room
  maxHeaderLines: 3,     // longer header entries continue on the Notes page
  maxBlockLines: 24      // so do longer layer or measurement descriptions
};
const FB_COLOURS = {     // as on the Borehole Overview
  Fill: [255, 224, 178], Natural: [220, 237, 200], 'Re-worked Natural': [255, 245, 200], '': [245, 245, 245],
  sand: [255, 241, 118], bentonite: [120, 144, 156], grout: [189, 189, 189], backfill: [161, 136, 127]
};

// ----- Text helpers -----
// The PDF's built-in font covers Western European characters only. Common symbols are swapped for
// an equivalent; anything else (e.g. emoji) prints as "?".
function pdfText(v) {
  return String(v ?? '').normalize('NFC')
    .replace(/\u03BC/g, '\u00B5').replace(/\u2264/g, '<=').replace(/\u2265/g, '>=')
    .replace(/[\u2212\u2010\u2011]/g, '-').replace(/\u2082/g, '2').replace(/\u2192/g, '->')
    .replace(/\r\n?/g, '\n').replace(/[\t\u00A0\u2000-\u200A\u202F]/g, ' ').replace(/[\u200B-\u200D\uFE0F]/g, '')
    .replace(/[^\n\x20-\x7E\u00A1-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC\u2122]/gu, '?')
    .trim();
}

function fmtDepth(v) {
  if (v == null || v === '') return '?';
  const s = String(+Number(v).toFixed(3));
  return s.includes('.') ? s : s + '.0';
}
function fmtRange(from, to) { return `${fmtDepth(from)}\u2013${fmtDepth(to)} m`; }

// First line (soil type) and remaining description of a layer, using the recorded values.
function describeLayer(l) {
  const low = (s) => (s || '').toLowerCase();
  const soil = [l.minorConstituents, l.majorConstituent].filter(Boolean).join(' ');
  const title = [(l.fillNatural || '').toUpperCase(), soil].filter(Boolean).join(': ') || 'Soil type not recorded';
  let colour = [low(l.colourShade), low(l.primaryColour)].filter(Boolean).join(' ');
  if (l.secondaryColour) {
    const join = l.combination === 'Mottled' ? ' mottled ' : (l.combination === '-' ? '-' : ' / ');
    colour = colour ? colour + join + low(l.secondaryColour) : low(l.secondaryColour);
  } else if (l.combination === 'Mottled') colour = (colour + ' mottled').trim();
  const plasticity = l.plasticity ? (l.plasticity === 'Non-plastic' ? 'non-plastic' : low(l.plasticity) + ' plasticity') : '';
  const parts = [
    colour,
    l.grainSize ? low(l.grainSize) + ' grained' : '',
    l.grading ? low(l.grading) + ' graded' : '',
    low(l.particleShape), plasticity, low(l.moisture),
    low(l.consistencyCohesive), low(l.consistencyNonCohesive)
  ].filter(Boolean);
  const inc = [1, 2, 3].filter(i => l['inclusion' + i])
    .map(i => low(l['inclusion' + i]) + (l[`inclusion${i}Amount`] ? ` (${low(l[`inclusion${i}Amount`])})` : ''));
  let rest = parts.join(', ');
  if (rest) rest = rest[0].toUpperCase() + rest.slice(1) + '.';
  const add = (s) => { rest = (rest + ' ' + s).trim(); };
  if (inc.length) add(`Inclusions: ${inc.join(', ')}.`);
  if (l.odour) add(l.odour === 'No odour' ? 'No odour.' : `Odour: ${low(l.odour)}.`);
  if (l.staining) add(`Staining: ${low(l.staining)}.`);
  if (l.notes) add(`Notes: ${l.notes}`);
  if (l.copiedFrom) add(`[Copied from ${l.copiedFrom.label}]`);
  return { title: pdfText(title), rest: pdfText(rest) };
}

// ----- Data -----
async function loadBorelogData(boreId) {
  const bore = await dbGet('soilBoreholes', boreId);
  const loc = await dbGet('locations', bore.locationId);
  const byDepth = (a, b) => (a.depthFrom || 0) - (b.depthFrom || 0) || (a.depthTo || 0) - (b.depthTo || 0) || (a.id - b.id);
  return {
    bore, loc,
    proj: await dbGet('projects', loc.projectId),
    spatial: (await dbGet('spatial', loc.id)) || {},
    liths: (await dbGetAllByIndex('soilLithologies', 'boreholeId', boreId)).sort(byDepth),
    samples: (await dbGetAllByIndex('soilBoreSamples', 'boreholeId', boreId)).sort(byDepth),
    meas: (await dbGetAllByIndex('soilBoreFieldMeas', 'boreholeId', boreId)).sort(byDepth),
    wc: (await dbGet('wellConstruction', boreId)) || null
  };
}

// Put each duplicate with its primary sample: by the stored link, otherwise by a single
// primary at the same depths. A duplicate with no clear parent is listed on its own.
function groupSamples(samples) {
  const isDup = (s) => s.sampleType === 'Field_D' || s.sampleType === 'Interlab_D';
  const same = (a, b) => Math.abs((a ?? 0) - (b ?? 0)) < 1e-6;
  const rows = samples.filter(s => !isDup(s)).map(s => ({ s, dups: [] }));
  for (const d of samples.filter(isDup)) {
    const normals = rows.filter(r => r.s.sampleType === 'Normal');
    let r = d.parentRecId != null ? normals.find(x => x.s.id === d.parentRecId) : null;
    if (!r) {
      const m = normals.filter(x => same(x.s.depthFrom, d.depthFrom) && same(x.s.depthTo, d.depthTo));
      if (m.length === 1) r = m[0];
    }
    if (r && same(r.s.depthFrom, d.depthFrom) && same(r.s.depthTo, d.depthTo)) r.dups.push(d);
    else rows.push({ s: d, dups: [] });
  }
  return rows.sort((a, b) => (a.s.depthFrom || 0) - (b.s.depthFrom || 0));
}

const FB_WELL_BANDS = [['Screen', 'screen'], ['Sand', 'sand'], ['Bentonite', 'bentonite'], ['Grout', 'grout'], ['Backfill', 'backfill']];

function wellSummary(wc) {
  if (!wc) return '';
  const out = [];
  if (wc.surfaceCompletion) out.push(wc.surfaceCompletion);
  const mat = wc.casingMaterialOther || wc.casingMaterial;
  if (wc.casingDiameter != null || mat) out.push(`Casing ${[wc.casingDiameter != null ? wc.casingDiameter + ' mm' : '', mat].filter(Boolean).join(' ')}`);
  for (const [label, k] of FB_WELL_BANDS) {
    if (wc[k + 'From'] != null || wc[k + 'To'] != null) out.push(`${label} ${fmtRange(wc[k + 'From'], wc[k + 'To'])}`);
  }
  if (wc.waterIntersectionDepth != null) out.push(`Water intersection ${fmtDepth(wc.waterIntersectionDepth)} m`);
  return out.join('; ');
}

// ----- Layout -----
// Place blocks of text at their depth, moving them only as far as needed to avoid overlap.
// Returns false if they cannot all fit between top and bottom.
function placeItems(items, top, bottom) {
  items.sort((a, b) => a.target - b.target);
  let y = top;
  for (const it of items) { it.y = Math.max(it.target, y); y = it.y + it.h; }
  let next = bottom;
  for (let i = items.length - 1; i >= 0; i--) { items[i].y = Math.min(items[i].y, next - items[i].h); next = items[i].y; }
  return items.length === 0 || items[0].y >= top - 1e-6;
}

// Metres per page: 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 15 … starting from the scale that
// shows the whole bore on one page, then finer.
function scaleOptions(maxDepth) {
  const all = [];
  for (let p = 0.1; p < 1e6; p *= 10) for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8]) all.push(+(m * p).toFixed(3));
  const whole = all.find(m => m >= maxDepth - 1e-9);
  return all.filter(m => m <= whole && Math.ceil(maxDepth / m - 1e-9) <= FB.maxPages).reverse();
}

function buildBorelogPdf(data, logo, exportedAt) {
  const { bore, loc, proj, spatial, liths, samples, meas, wc } = data;
  const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const L = FB.left, W = FB.width, R = L + W;
  const font = (bold, size = FB.font) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); };
  const wrap = (text, w, bold = false, size = FB.font) => { font(bold, size); return doc.splitTextToSize(pdfText(text), w); };
  const colour = (c) => doc.setTextColor(...c);
  const BLACK = [25, 25, 25], GREY = [110, 110, 110];
  const notesPage = [];   // [heading, text] that did not fit on the log

  // ----- Header entries -----
  const boreName = pdfText(bore.boreholeId) || '(unnamed)';
  const zone = spatialZone(spatial);
  const coords = spatial.easting != null && spatial.northing != null
    ? `${spatial.easting} E, ${spatial.northing} N (${COORD_DATUM}${zone ? ' MGA' + zone : ', zone not recorded'})`
    : (spatial.latitude != null && spatial.longitude != null ? `${spatial.latitude}, ${spatial.longitude}` : '');
  const pairs = [
    ['Project', [proj.projectNumber, proj.projectName].filter(Boolean).join(' \u2013 '), 'Borehole ID', bore.boreholeId],
    ['Client', proj.client, 'Location', [loc.locationId, loc.siteName].filter(Boolean).join(' \u2013 ')],
    ['Drill date', bore.drillDate, 'Total depth', bore.totalDepth != null ? fmtDepth(bore.totalDepth) + ' m' : ''],
    ['Driller', bore.driller, 'Drilling method', bore.drillingMethod],
    ['Logger', bore.logger, 'Coordinates', coords]
  ];
  const labelW = 24, cellW = W / 2;
  const headerLines = (label, value, w) => {
    const text = pdfText(value);
    if (!text) return null;
    const lines = wrap(text, w);
    if (lines.length <= FB.maxHeaderLines) return lines;
    notesPage.push([label, text]);
    return [...lines.slice(0, FB.maxHeaderLines - 1), '(continued on Notes page)'];
  };
  const rows = pairs.map(([l1, v1, l2, v2]) => {
    const a = headerLines(l1, v1, cellW - labelW - 3), b = headerLines(l2, v2, cellW - labelW - 3);
    return { l1, a, l2, b, h: Math.max(a?.length || 1, b?.length || 1) * FB.line + 1.6 };
  });
  for (const [label, value] of [
    ['GW well', wellSummary(wc)], ['Well notes', wc?.notes], ['Bore notes', bore.notes],
    ['Copied from', bore.copiedFrom ? `${bore.copiedFrom.label} on ${todayStr(new Date(bore.copiedFrom.at))}` : '']
  ]) {
    const a = headerLines(label, value, W - labelW - 3);
    if (a) rows.push({ l1: label, a, wide: true, h: a.length * FB.line + 1.6 });
  }
  const infoTop = FB.bandTop + FB.bandH + 2;
  const colTop = infoTop + rows.reduce((n, r) => n + r.h, 0) + 3;
  const top = colTop + FB.colHead, bottom = FB.bottom, bodyH = bottom - top;

  function drawBand() {
    doc.setFillColor(242, 242, 242);                       // the logo's own background colour
    doc.rect(L, FB.bandTop, W, FB.bandH, 'F');
    colour(BLACK);
    font(true, 18); doc.text('Field Borelog', L + 4, FB.bandTop + 9);
    font(true, 11);
    doc.text(wrap(boreName, 115, true, 11)[0], L + 4, FB.bandTop + 15.5);
    if (logo) { const w = 40, h = w * logo.height / logo.width; doc.addImage(logo.data, 'PNG', R - w - 1, FB.bandTop + (FB.bandH - h) / 2, w, h, 'logo', 'FAST'); }
    doc.setDrawColor(139, 195, 74); doc.setLineWidth(0.7);
    doc.line(L, FB.bandTop + FB.bandH, R, FB.bandTop + FB.bandH);
  }

  function drawHeader() {
    drawBand();
    let y = infoTop;
    doc.setDrawColor(205, 205, 205); doc.setLineWidth(0.15);
    const entry = (label, lines, x) => {
      font(true); colour(GREY); doc.text(label, x + 1, y + 3.1);
      font(false); colour(lines ? BLACK : [150, 150, 150]);
      doc.text(lines || 'Not recorded', x + labelW, y + 3.1, { lineHeightFactor: FB.line / (FB.font * 0.3528) });
    };
    for (const r of rows) {
      entry(r.l1, r.a, L);
      if (!r.wide) entry(r.l2, r.b, L + cellW);
      y += r.h;
      doc.line(L, y, R, y);
    }
  }

  // ----- Columns -----
  const bands = wc ? FB_WELL_BANDS.map(([label, k]) => ({ label, k, from: wc[k + 'From'], to: wc[k + 'To'] })).filter(b => b.from != null && b.to != null) : [];
  const water = wc?.waterIntersectionDepth ?? null;
  const hasWell = bands.length > 0 || water != null;
  const cols = hasWell ? { depth: 16, lith: 80, pid: 24, samp: 36, well: 30 } : { depth: 16, lith: 95, pid: 27, samp: 48 };
  let x = L;
  for (const k of Object.keys(cols)) { cols[k] = { x, w: cols[k] }; x += cols[k].w; }
  const STRIP = 6, GAP = 4;   // to-scale bar, then room for the leader line

  const pidOnly = meas.every(m => !m.measurementType || m.measurementType === 'PID');
  const pidUnits = [...new Set(meas.map(m => m.units || ''))];
  const oneUnit = pidOnly && pidUnits.length === 1 && pidUnits[0] ? pidUnits[0] : '';
  const heads = { depth: 'Depth (m)', lith: 'Soil Lithology', pid: pidOnly ? `PID (${oneUnit || (meas.length ? 'mixed' : 'ppm')})` : 'PID / other', samp: 'Soil Bore Sample', well: 'GW Well' };

  // Text blocks, each with the depth it belongs to
  const lithTextW = cols.lith.w - STRIP - GAP - 1.5;
  const sampBar = 2.5, sampTextW = cols.samp.w - sampBar - GAP - 1;
  const pidBar = 2, pidTextW = cols.pid.w - pidBar - GAP - 1;
  const block = (kind, depth, head, body, w, name, extra = {}) => {
    const lines = [...wrap(head, w, true).map(t => ({ t, b: true })), ...(body ? wrap(body, w).map(t => ({ t })) : [])];
    const full = [head, body].filter(Boolean).join('. ');
    if (lines.length > FB.maxBlockLines) {
      notesPage.push([name, full]);
      lines.splice(8, Infinity, { t: '(continued on Notes page)' });
    }
    return { kind, depth: Math.max(0, depth || 0), lines, h: lines.length * FB.line + (kind === 'pid' ? 0.4 : 1.4), full, name, ...extra };
  };
  const lithBlocks = liths.map(l => {
    const d = describeLayer(l);
    return block('lith', l.depthFrom, `${fmtRange(l.depthFrom, l.depthTo)}  ${d.title}`, d.rest, lithTextW, 'Layer', { layer: l, title: d.title });
  });
  if (bore.totalDepth != null) lithBlocks.push(block('lith', bore.totalDepth, `End of bore ${fmtDepth(bore.totalDepth)} m`, '', lithTextW, '', { end: true }));
  const pidBlocks = meas.map(m => {
    const type = m.measurementType === 'PID' || pidOnly && !m.measurementType && oneUnit ? '' : (m.measurementType || 'Type not set');
    const val = m.measurement == null ? 'No value' : String(m.measurement);
    const head = [type, val, oneUnit ? '' : m.units].filter(Boolean).join(' ');
    return block('pid', m.depthFrom, head, m.notes, pidTextW, `Measurement ${fmtRange(m.depthFrom, m.depthTo)}`, { rec: m });
  });
  const sampBlocks = groupSamples(samples).map(({ s, dups }) => {
    const short = { Field_D: 'FD', Interlab_D: 'ILD' };
    const type = s.sampleType && s.sampleType !== 'Normal' ? ` (${short[s.sampleType] || s.sampleType})` : '';
    const body = [fmtRange(s.depthFrom, s.depthTo), ...dups.map(d => `${short[d.sampleType]}: ${d.sampleId || '(no ID)'}`)].join('\n');
    return block('samp', s.depthFrom, (s.sampleId || '(no ID)') + type, body, sampTextW, 'Sample', { rec: s });
  });
  const allBlocks = [...lithBlocks, ...pidBlocks, ...sampBlocks];

  let maxDepth = 1;
  for (const v of [bore.totalDepth, water, ...liths.flatMap(l => [l.depthFrom, l.depthTo]), ...samples.flatMap(s => [s.depthFrom, s.depthTo]),
    ...meas.flatMap(m => [m.depthFrom, m.depthTo]), ...bands.flatMap(b => [b.from, b.to])]) if (Number.isFinite(v) && v > maxDepth) maxDepth = v;

  // Lay out every page at one scale. Returns the pages, whether everything fits, and the
  // furthest any text sits from its true depth.
  function layout(mpp) {
    const n = Math.max(1, Math.ceil(maxDepth / mpp - 1e-9));
    const k = bodyH / mpp;
    const pages = [];
    let fits = true, near = true;
    for (let p = 0; p < n; p++) {
      const d0 = p * mpp;
      const on = (b) => (b.end ? Math.max(0, Math.ceil(b.depth / mpp - 1e-9) - 1) : Math.min(n - 1, Math.floor(b.depth / mpp + 1e-9))) === p;
      const page = { d0, k, lith: [], pid: [], samp: [] };
      for (const l of lithBlocks) {
        if (l.layer && l.depth < d0 - 1e-9 && l.layer.depthTo > d0 + 1e-9) {
          page.lith.push({ ...block('lith', d0, `${l.title} (continued to ${fmtDepth(l.layer.depthTo)} m)`, '', lithTextW, ''), target: top, cont: true });
        }
      }
      for (const b of allBlocks) if (on(b)) page[b.kind].push({ ...b, target: top + (b.depth - d0) * k });
      for (const kind of ['lith', 'pid', 'samp']) {
        if (!placeItems(page[kind], top, bottom)) fits = false;
        const limit = kind === 'lith' ? 40 : 12;
        if (page[kind].some(it => Math.abs(it.y - it.target) > limit)) near = false;
      }
      pages.push(page);
    }
    return { pages, fits, near, mpp };
  }

  const tries = scaleOptions(maxDepth).map(layout);
  const chosen = tries.find(t => t.fits && t.near) || tries.find(t => t.fits) || tries[tries.length - 1];

  // Last resort for exceptionally long or crowded records: move text to the Notes page.
  if (!chosen.fits) {
    for (const page of chosen.pages) {
      for (const kind of ['lith', 'pid', 'samp']) {
        const items = page[kind];
        while (!placeItems(items, top, bottom)) {
          const long = items.filter(it => it.lines.length > 2 && !it.short).sort((a, b) => b.h - a.h)[0];
          if (long) {
            if (!notesPage.some(n => n[1] === long.full)) notesPage.push([long.name, long.full]);
            long.lines = [long.lines[0], { t: '(see Notes page)' }];
            long.h = 2 * FB.line + 1.4; long.short = true;
          } else {
            const moved = items.pop();
            notesPage.push([moved.name, `${moved.full} (at ${fmtDepth(moved.depth)} m)`]);
          }
        }
      }
    }
  }

  // ----- Drawing -----
  function drawLog({ d0, k, lith, pid, samp }) {
    const yOf = (d) => top + (d - d0) * k;
    const clip = (from, to) => {   // part of a depth range on this page, or null
      const a = Math.max(yOf(Math.min(from, to)), top), b = Math.min(yOf(Math.max(from, to)), bottom);
      return b < top || a > bottom || (b - a < 1e-6 && Math.abs(from - to) > 1e-9) ? null : [a, Math.max(b - a, 0.4)];
    };
    // Column headings and frame
    doc.setFillColor(224, 224, 224); doc.rect(L, colTop, W, FB.colHead, 'F');
    font(true, 8); colour(BLACK);
    for (const [key, c] of Object.entries(cols)) doc.text(heads[key], c.x + c.w / 2, colTop + 4.1, { align: 'center', maxWidth: c.w });

    // Depth ticks
    const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(s => s * k >= 7) || 5000;
    const mpp = bodyH / k;
    font(false, 7); colour([70, 70, 70]); doc.setDrawColor(130, 130, 130); doc.setLineWidth(0.15);
    for (let i = Math.ceil(d0 / step - 1e-6); i * step <= d0 + mpp + 1e-6; i++) {
      const y = yOf(i * step);
      doc.line(cols.depth.x + cols.depth.w - 2.5, y, cols.depth.x + cols.depth.w, y);
      doc.text((i * step).toFixed(1), cols.depth.x + cols.depth.w - 3.5, Math.min(Math.max(y + 0.9, top + 2.3), bottom - 0.5), { align: 'right' });
    }

    const drawBlocks = (items, xBar, xText) => {
      for (const it of items) {
        if (!it.cont) {   // leader from true depth to text
          doc.setDrawColor(140, 140, 140); doc.setLineWidth(0.15);
          doc.line(xBar, it.target, xText - 0.8, it.y + (it.kind === 'pid' ? 1.6 : 0));
        }
        if (it.kind === 'lith') { doc.setDrawColor(190, 190, 190); doc.line(xText - 0.8, it.y, cols.lith.x + cols.lith.w, it.y); }
        it.lines.forEach((ln, i) => {
          font(!!ln.b); colour(it.cont ? GREY : BLACK);
          doc.text(ln.t, xText, it.y + 2.7 + i * FB.line);
        });
      }
    };

    // Lithology
    doc.setLineWidth(0.2);
    for (const l of liths) {
      const c = clip(l.depthFrom || 0, l.depthTo || 0);
      if (!c) continue;
      doc.setFillColor(...(FB_COLOURS[l.fillNatural || ''] || FB_COLOURS[''])); doc.setDrawColor(90, 90, 90);
      doc.rect(cols.lith.x, c[0], STRIP, c[1], 'FD');
    }
    drawBlocks(lith, cols.lith.x + STRIP, cols.lith.x + STRIP + GAP);
    const end = lith.find(it => it.end);
    if (end) { doc.setDrawColor(25, 25, 25); doc.setLineWidth(0.6); doc.line(cols.depth.x + cols.depth.w, end.target, cols.lith.x + STRIP, end.target); }

    // PID and samples
    const bars = (recs, xBar, w, fill) => {
      doc.setLineWidth(0.15); doc.setDrawColor(85, 139, 47); doc.setFillColor(...fill);
      for (const r of recs) { const c = clip(r.depthFrom || 0, r.depthTo ?? r.depthFrom ?? 0); if (c) doc.rect(xBar, c[0], w, c[1], 'FD'); }
    };
    bars(meas, cols.pid.x, pidBar, [200, 230, 160]);
    drawBlocks(pid, cols.pid.x + pidBar, cols.pid.x + pidBar + GAP);
    bars(samples, cols.samp.x, sampBar, [200, 230, 160]);
    drawBlocks(samp, cols.samp.x + sampBar, cols.samp.x + sampBar + GAP);

    // Well: annulus fill, screen, water intersection side by side, so sand beside the screen shows
    if (hasWell) {
      const wx = cols.well.x + 0.5, annW = 11.5, scrW = 8;
      for (const b of bands) {
        const c = clip(b.from, b.to);
        if (!c) continue;
        const isScreen = b.k === 'screen', bx = isScreen ? wx + annW : wx, bw = isScreen ? scrW : annW;
        doc.setDrawColor(90, 90, 90); doc.setLineWidth(0.15);
        if (isScreen) {
          doc.setFillColor(225, 240, 252); doc.rect(bx, c[0], bw, c[1], 'FD');
          doc.setDrawColor(21, 101, 192);
          for (let y = c[0] + 1; y < c[0] + c[1] - 0.2; y += 1.2) doc.line(bx + 1, y, bx + bw - 1, y);
        } else { doc.setFillColor(...FB_COLOURS[b.k]); doc.rect(bx, c[0], bw, c[1], 'FD'); }
        if (c[1] >= 3) {
          font(true, FB.small);
          const ty = c[0] + c[1] / 2;
          if (isScreen) { doc.setFillColor(255, 255, 255); doc.rect(bx + 0.4, ty - 1.4, bw - 0.8, 2.8, 'F'); }
          colour(isScreen ? [13, 71, 161] : (b.k === 'bentonite' || b.k === 'backfill' ? [255, 255, 255] : BLACK));
          doc.text(b.label, bx + bw / 2, ty + 0.8, { align: 'center' });
        }
      }
      if (water != null && water >= d0 - 1e-9 && (water < d0 + mpp - 1e-9 || water >= maxDepth - 1e-9 && water <= d0 + mpp + 1e-9)) {
        const y = yOf(water), tx = wx + annW + scrW + 2;
        doc.setFillColor(25, 118, 210); doc.setDrawColor(25, 118, 210); doc.setLineWidth(0.3);
        doc.triangle(tx - 1.2, y - 2.2, tx + 1.2, y - 2.2, tx, y, 'F');
        doc.line(tx - 1.6, y, tx + 1.6, y);
        font(true, FB.small); colour([25, 118, 210]);
        doc.text(`${fmtDepth(water)} m`, tx + 1.9, Math.max(y - 0.4, top + 2.2));
      }
    }

    doc.setDrawColor(90, 90, 90); doc.setLineWidth(0.25);
    doc.rect(L, colTop, W, bottom - colTop);
    doc.line(L, top, R, top);
    for (const c of Object.values(cols).slice(1)) doc.line(c.x, colTop, c.x, bottom);
  }

  chosen.pages.forEach((page, i) => { if (i) doc.addPage(); drawHeader(); drawLog(page); });

  // ----- Notes page(s) -----
  if (notesPage.length) {
    let y = Infinity;
    const newLine = (need = FB.line) => {
      if (y + need <= bottom) return;
      doc.addPage(); drawBand();
      y = infoTop + 6;
      font(true, 10); colour(BLACK); doc.text('Notes (continued from log)', L, y); y += 6;
    };
    for (const [heading, text] of notesPage) {
      const lines = wrap(text, W - 2);
      newLine(FB.line * 3);
      if (heading) { font(true); colour(GREY); doc.text(heading, L, y); y += FB.line + 0.4; }
      for (const t of lines) { newLine(); font(false); colour(BLACK); doc.text(t, L, y); y += FB.line; }
      y += 3;
    }
  }

  // ----- Footers (added last, when the page count is known) -----
  const count = doc.getNumberOfPages();
  for (let i = 1; i <= count; i++) {
    doc.setPage(i);
    font(false, 7); colour(GREY);
    doc.text(`Exported ${exportedAt} from LocDat v${APP_VERSION}`, L, 283);
    doc.text(`Page ${i} of ${count}`, R, 283, { align: 'right' });
    doc.text('Field record for initial review. Not a final borelog.', L + W / 2, 283, { align: 'center' });
  }
  doc.setProperties({ title: `Field Borelog ${boreName}`, subject: pdfText(proj.projectNumber), creator: `LocDat v${APP_VERSION}` });
  return doc.output('blob');
}

// The LocDat logo as image data for the PDF. Comes from the offline cache.
async function loadPdfLogo() {
  const resp = await fetch('logo.png');
  if (!resp.ok) throw new Error('The LocDat logo could not be loaded.');
  const blob = await resp.blob();
  const bmp = await createImageBitmap(blob);
  return { data: new Uint8Array(await blob.arrayBuffer()), width: bmp.width, height: bmp.height };
}

function safeFileName(s) {
  return String(s || '').normalize('NFC').replace(/[^\p{L}\p{N} ._-]+/gu, '-').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '');
}

async function exportFieldBorelogs(proj, boreIds, onProgress = () => {}) {
  if (!window.jspdf?.jsPDF) throw new Error('PDF library not loaded. Connect to the internet once and reload the app.');
  if (boreIds.length > 1 && typeof JSZip === 'undefined') throw new Error('Zip library not loaded. Connect to the internet once and reload the app.');
  const now = new Date();
  const exportedAt = nowStr();
  const logo = await loadPdfLogo();
  const files = new Map();
  const used = new Set();
  for (const id of boreIds) {
    onProgress(`Creating borelog ${files.size + 1} of ${boreIds.length}…`);
    const data = await loadBorelogData(id);
    const name = data.bore.boreholeId || 'unnamed bore';
    let pdf;
    try {
      pdf = buildBorelogPdf(data, logo, exportedAt);
    } catch (err) {
      console.error(err);
      throw new Error(`${name}: ${err.message || err}`);
    }
    // Bore IDs can repeat between locations or devices, so the location is in the name.
    const base = safeFileName([proj.projectNumber, data.loc.locationId, name, 'Field Borelog'].filter(Boolean).join('_').replace('Field Borelog', 'Field_Borelog'));
    let fname = `${base}.pdf`;
    for (let i = 2; used.has(fname.toLowerCase()); i++) fname = `${base}_${i}.pdf`;
    used.add(fname.toLowerCase());
    files.set(fname, pdf);
    await new Promise(r => setTimeout(r));   // let the progress message update
  }
  if (files.size === 1) {
    const [[filename, blob]] = files;
    return { filename, blob, count: 1 };
  }
  onProgress('Creating zip…');
  const zip = new JSZip();
  for (const [name, pdf] of files) zip.file(name, pdf);
  const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip' });
  return { filename: `${safeFileName(proj.projectNumber) || 'LocDat'}_Field_Borelogs_${dateStamp(now)}.zip`, blob, count: files.size };
}

// ===== Screen: Export Field Borelogs =====
async function screenBorelogExport(projectId) {
  clearApp();
  const proj = await dbGet('projects', projectId);
  $app().appendChild(header({ title: 'Export Field Borelogs', breadcrumb: proj.projectName }));
  const content = el('div', { class: 'content' });

  const items = [];
  for (const loc of await dbGetAllByIndex('locations', 'projectId', projectId)) {
    for (const bore of await dbGetAllByIndex('soilBoreholes', 'locationId', loc.id)) {
      items.push({ bore, loc, layers: (await dbGetAllByIndex('soilLithologies', 'boreholeId', bore.id)).length });
    }
  }
  if (items.length === 0) {
    content.appendChild(el('p', {}, 'No soil bores in this project.'));
    $app().appendChild(content);
    return;
  }
  const byText = (a, b) => (a || '').localeCompare(b || '', undefined, { numeric: true });
  items.sort((a, b) => byText(a.bore.boreholeId, b.bore.boreholeId) || byText(a.loc.locationId, b.loc.locationId));

  const allCb = el('input', { type: 'checkbox', class: 'export-checkbox', id: 'fb-all' });
  const counter = el('div', { class: 'text-small', style: 'margin:10px 0' });
  const exportBtn = el('button', { class: 'btn btn-primary', onclick: run }, 'Export Field Borelogs (PDF)');
  const refresh = () => {
    const n = items.filter(i => i.cb.checked).length;
    allCb.checked = n === items.length;
    counter.textContent = `${n} of ${items.length} selected. ${n > 1 ? 'Exports one PDF per bore in a zip.' : 'One bore exports as a PDF; two or more as a zip of PDFs.'}`;
    exportBtn.disabled = n === 0;
    exportBtn.style.opacity = n === 0 ? '0.5' : '';
  };
  allCb.addEventListener('change', () => { items.forEach(i => { i.cb.checked = allCb.checked; }); refresh(); });

  content.appendChild(el('div', { class: 'text-small' }, 'Printable A4 summary of each soil bore: lithology, PID, samples and GW well.'));
  const list = el('div', { class: 'export-tree' }, [
    el('label', { class: 'export-header' }, [el('span', { class: 'name' }, 'All Soil Bores'), allCb])
  ]);
  for (const it of items) {
    const { bore, loc, layers } = it;
    it.cb = el('input', { type: 'checkbox', class: 'export-checkbox', 'data-bore-id': String(bore.id) });
    it.cb.addEventListener('change', refresh);
    list.appendChild(el('div', { class: 'export-loc' }, [
      el('label', { class: 'export-loc-row' }, [
        el('span', { class: 'name' }, [
          `${bore.boreholeId || '(unnamed)'} · ${loc.locationId}`,
          el('div', { class: 'text-small' }, [bore.drillDate, bore.totalDepth != null ? `${bore.totalDepth} m` : '', `${layers} layer${layers === 1 ? '' : 's'}`].filter(Boolean).join(' · '))
        ]),
        it.cb
      ])
    ]));
  }
  content.appendChild(list);
  content.appendChild(counter);
  content.appendChild(exportBtn);
  $app().appendChild(content);
  refresh();

  async function run() {
    const ids = items.filter(i => i.cb.checked).map(i => i.bore.id);
    if (!ids.length) return;
    const prog = progressDialog('Export Field Borelogs');
    let result;
    try {
      result = await exportFieldBorelogs(proj, ids, prog.set);
    } catch (err) {
      console.error(err);
      prog.close();
      await alertDialog('No file was created. ' + (err.message || err), 'Export error');
      return;
    }
    prog.close();
    triggerDownload(result.blob, result.filename);
    toast(`Exported ${result.count} borelog${result.count === 1 ? '' : 's'} → ${result.filename}`, 3000);
  }
}
