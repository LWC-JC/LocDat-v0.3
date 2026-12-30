// ===== LocDat Field Sampling Records (v0.6.5) =====
// Two things live here:
//  - Weather and sampler for a surface water sampling day (swConditions, one per location per day).
//  - The groundwater and surface water sampling field records: A4 PDFs, one per sampling event.
// Built on the device with jsPDF, so it works offline. Uses helpers from borelog.js and purge.js.
//
// Rules this file must keep:
//  - Print what was recorded. A blank prints as "Not recorded", never as an assumed value.
//  - One page wherever it fits. If it does not, tighten the text a little, then carry on to
//    another page. Nothing recorded is cut off.

const FR = { left: 12, width: 186, bandTop: 8, bandH: 19, bottom: 277, font: 7.5, line: 3.1, densities: [1, 0.93, 0.86] };
const FR_SAMPLE_GAP_DAYS = 3;   // a sample up to this many days after a purge belongs to that purge
const SAMPLE_TYPE_LABELS = { Normal: 'Primary', Field_D: 'Field duplicate', Interlab_D: 'Inter-lab duplicate', Rinse: 'Rinse', 'Trip Blank': 'Trip blank' };

const recordDay = (r) => todayIso(new Date(recordTime(r)));
const isoToText = (iso) => (iso || '').split('-').reverse().join('/');
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);   // a, b: yyyy-mm-dd
const byIdText = (a, b) => (a || '').localeCompare(b || '', undefined, { numeric: true });

// ---------------------------------------------------------------------------
// Surface water: weather and sampler for a day
// ---------------------------------------------------------------------------

async function swConditionsAt(locationId) {
  return (await dbGetAllByIndex('swConditions', 'locationId', locationId)).sort((a, b) => a.date.localeCompare(b.date));
}

// The weather and sampler panel on the Surface water parameters screen.
// Returns { node, saveThen, save }. A day is only stored once something has been entered for it.
async function swConditionsPanel(locationId, readings, date, reopen) {
  const all = await swConditionsAt(locationId);
  const c = all.find(x => x.date === date) || {};
  const days = [...new Set([...readings.map(recordDay), ...all.map(x => x.date)])].filter(d => d !== date).sort();

  const dateI = el('input', { type: 'date', id: 'sw-date', value: date });
  dateI.addEventListener('change', () => {
    if (!dateI.value) { dateI.value = date; return; }
    const next = dateI.value;
    saveThen(() => reopen(next));
  });
  const comment = textArea('sw-weather', c.weatherComment);
  comment.rows = 1;
  const node = el('div', { class: 'gp-section', style: 'margin:0 0 14px' }, [
    el('h3', {}, 'Weather conditions and sampler'),
    el('div', { class: 'gp-grid' }, [
      gpField('Sampling date', dateI),
      days.length ? el('div', { class: 'gp-hint' }, ['Other days here: ', ...days.map(d =>
        el('button', { class: 'btn btn-small', type: 'button', style: 'margin:2px 6px 2px 0', onclick: () => saveThen(() => reopen(d)) },
          isoToText(d) + (all.some(x => x.date === d) ? '' : ' (no weather)')))]) : null,
      await personRow('Sampler:', 'sw-person', c.person),
      gpField('Rain?', buttonGroup('sw-rain', PURGE_YES_NO, c.rain)),
      gpField('Wind speed', buttonGroup('sw-wind', PURGE_WIND_SPEED, c.windSpeed)),
      gpField('Approx. air temperature (°C)', gpNum('sw-air', c.airTemperature)),
      gpField('Wind direction (from)', buttonGroup('sw-winddir', PURGE_WIND_DIR, c.windDirection), 'gp-wide'),
      gpField('Conditions comment', comment, 'gp-wide')
    ])
  ]);

  async function save() {
    const f = {
      person: getVal('sw-person').trim(), rain: getButtonGroupVal('sw-rain'), windSpeed: getButtonGroupVal('sw-wind'),
      windDirection: getButtonGroupVal('sw-winddir'), airTemperature: numVal('sw-air'), weatherComment: getVal('sw-weather').trim()
    };
    const blank = Object.values(f).every(v => v === '' || v == null);
    if (blank) {
      if (c.id != null) await dbDelete('swConditions', c.id);
      delete c.id;
      return;
    }
    const now = new Date().toISOString();
    Object.assign(c, f, { locationId, date, createdAt: c.createdAt || now, updatedAt: now });
    c.id = await dbPut('swConditions', c);
  }
  // Leaving through a button on this screen keeps what was entered
  async function saveThen(next) {
    try {
      if (state.dirty) await save();
      setDirty(false);
    } catch (err) {
      console.error(err);
      await alertDialog('Error saving: ' + (err?.message || err), 'Error');
      return;
    }
    await next();
  }
  return { node, save, saveThen };
}

const SW_CONDITIONS_HEADER = ['Location_Code', 'Sampling_Date', 'Sampler', 'Rain', 'Wind_Speed', 'Wind_Direction_From', 'Air_Temperature_C', 'Weather_Comment'];
async function swConditionsExportRows(loc) {
  return (await swConditionsAt(loc.id)).map(c => [loc.locationId, isoToText(c.date), c.person || '', c.rain || '', c.windSpeed || '', c.windDirection || '', c.airTemperature ?? '', c.weatherComment || '']);
}

// ---------------------------------------------------------------------------
// Sampling events
// ---------------------------------------------------------------------------

// Everything a location's records are made from, grouped into events:
//   groundwater   one per purge event
//   surface water one per day with readings, weather or samples
// Water samples do not store which event they belong to, so they are matched by date:
//   1. the same day as an event
//   2. up to FR_SAMPLE_GAP_DAYS after a purge (a well left to recover)
//   3. otherwise an event of their own: groundwater if the location has a purge, gauge or well
//      construction, else surface water (the rule used to sort readings in v0.6.4)
// Duplicates go with their primary sample.
async function samplingEvents(loc) {
  const wells = await wellsAt(loc.id);
  const purges = await purgesAt(loc.id);
  const gauges = await dbGetAllByIndex('gwWellGauges', 'locationId', loc.id);
  const water = await dbGetAllByIndex('waterParams', 'locationId', loc.id);
  const conditions = await swConditionsAt(loc.id);
  const samples = sortByDateTime(await dbGetAllByIndex('gwSamples', 'locationId', loc.id));
  const isWell = purges.length > 0 || gauges.length > 0 || wells.length > 0;

  const events = [];
  const add = (e) => { events.push({ loc, wells, gauges, purge: null, conditions: null, readings: [], samples: [], shared: false, ...e }); return events[events.length - 1]; };
  for (const p of purges) {
    const readings = sortByDateTime(water.filter(w => isGwReading(w) && w.purgeId === p.id));
    const days = [recordDay(p), ...readings.map(recordDay)].sort();
    add({ kind: 'gw', purge: p, readings, day: recordDay(p), first: days[0], last: days[days.length - 1], time: recordTime(p) });
  }
  const swDay = (day) => events.find(e => e.kind === 'sw' && e.day === day) || add({ kind: 'sw', day, first: day, last: day });
  for (const w of sortByDateTime(water.filter(w => !isGwReading(w)))) swDay(recordDay(w)).readings.push(w);
  for (const c of conditions) swDay(c.date).conditions = c;

  const home = new Map();   // sample record id -> events it is listed on
  const place = (s) => {
    const day = recordDay(s), t = recordTime(s);
    const gwSame = events.filter(e => e.purge && day >= e.first && day <= e.last);
    const gw = gwSame.filter(e => e.time <= t).pop() || gwSame[0];
    const sw = events.find(e => e.kind === 'sw' && e.day === day);
    if (gw && sw) { gw.shared = sw.shared = true; return [gw, sw]; }
    if (gw || sw) return [gw || sw];
    const recent = events.filter(e => e.purge && e.last < day && daysBetween(e.last, day) <= FR_SAMPLE_GAP_DAYS).pop();
    if (recent) return [recent];
    return [isWell ? events.find(e => e.kind === 'gw' && !e.purge && e.day === day) || add({ kind: 'gw', day, first: day, last: day }) : swDay(day)];
  };
  const parents = new Map(samples.map(s => [s.id, duplicateParent(s, samples)]));
  for (const s of [...samples.filter(x => !parents.get(x.id)), ...samples.filter(x => parents.get(x.id))]) {
    const parent = parents.get(s.id);
    const at = parent ? home.get(parent.id) : place(s);
    home.set(s.id, at);
    for (const e of at) e.samples.push({ ...s, parentId: parent ? parent.sampleId || '(no ID)' : '' });
  }
  for (const e of events) {
    const order = (s) => s.parentId ? 1 : 0;
    const primaries = e.samples.filter(s => !order(s));
    e.samples = primaries.flatMap(p => [p, ...e.samples.filter(d => order(d) && parents.get(d.id)?.id === p.id)]);
    e.label = e.purge ? `Purge event ${purgeLabel(e.purge)}` : (e.kind === 'gw' ? 'No purge event recorded' : `Sampling day ${isoToText(e.day)}`);
  }
  return events.sort((a, b) => a.day.localeCompare(b.day) || (a.time || 0) - (b.time || 0) || a.kind.localeCompare(b.kind));
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

const other = (v, o) => v === 'Other' && o ? o : (v || '');
const withUnit = (v, unit) => v == null || v === '' ? '' : `${v} ${unit}`;

// A record as plain content: header pairs and sections. Drawing is separate, so the same content
// can be laid out again at a tighter spacing.
function fieldRecordContent(ev, proj, batchNames) {
  const { loc, purge: p, readings, samples, kind } = ev;
  const gw = kind === 'gw';
  const uniq = (list) => [...new Set(list.map(v => String(v || '').trim()).filter(Boolean))];

  let samplers = uniq([gw ? '' : ev.conditions?.person, ...samples.map(s => s.sampler)]).join(', ');
  if (!samplers && p?.person) samplers = `${p.person} (purging)`;
  const dates = uniq(samples.map(s => { const d = parseDateTimeText(s.dateTime); return d ? todayStr(d) : s.dateTime; })).join(', ');
  const pairs = [
    ['Project', [proj.projectNumber, proj.projectName].filter(Boolean).join(' \u2013 '), 'Location', [loc.locationId, loc.siteName].filter(Boolean).join(' \u2013 ')],
    ['Client', proj.client, 'Event', ev.label],
    ['Sample date', samples.length ? dates : 'No sample recorded', 'Sampler', samplers]
  ];
  const sections = [];

  // ----- Well -----
  if (gw) {
    const well = p ? purgeWell(p, ev.wells) : (ev.wells.length === 1 ? ev.wells[0] : null);
    const calc = p ? purgeCalc(p, well?.wc) : null;
    const ownDepths = p && (p.depthToWater != null || p.depthToBase != null);
    const sameDay = ev.gauges.filter(g => (g.depthToWater != null || g.wellDepth != null) && recordDay(g) === ev.day);
    const g = ownDepths ? null : sortByDateTime(sameDay).pop();
    const dtw = ownDepths ? p.depthToWater : g?.depthToWater, base = ownDepths ? p.depthToBase : g?.wellDepth;
    const source = ownDepths ? (p.depthSource || '') : (g ? `GW Well Gauge ${g.dateTime || ''}`.trim() : '');
    const wc = well?.wc;
    const screen = wc && (wc.screenFrom != null || wc.screenTo != null) ? fmtRange(wc.screenFrom, wc.screenTo) : '';
    const items = [
      ['Well ID', well?.bore.boreholeId], ['Depth to water', withUnit(dtw, 'mBTOC')], ['Depth to base', withUnit(base, 'mBTOC')],
      ['Water column', withUnit(dtw != null && base != null && base > dtw ? roundTo(base - dtw, 3) : '', 'm')], ['Depths from', source], ['Screen interval', screen],
      ['Casing diameter', withUnit(p?.casingDiameter ?? (wc?.casingDiameter ? wc.casingDiameter / 1000 : null), 'm')], ['Bore diameter', withUnit(p?.boreDiameter, 'm')], ['Casing stick-up', withUnit(p?.stickUp, 'm')],
      ['Surface cover', other(p?.surfaceCover, p?.surfaceCoverOther) || wc?.surfaceCompletion],
      ['Depth to LNAPL', p?.depthToLnapl != null ? `${p.depthToLnapl} mBTOC` : ''], ['LNAPL thickness', withUnit(calc?.lnapl, 'm')]
    ];
    sections.push({ title: 'Groundwater well information', items, wide: [['Well condition', p?.wellCondition]] });
  }

  // ----- Weather -----
  const w = (gw ? p : ev.conditions) || {};
  sections.push({ title: 'Weather conditions', items: [
    ['Rain', w.rain], ['Wind', [w.windSpeed, w.windDirection ? `from ${w.windDirection}` : ''].filter(Boolean).join(' ')], ['Air temperature', withUnit(w.airTemperature, '°C')]
  ], wide: [['Comment', w.weatherComment]] });

  // ----- Purging -----
  const totals = purgeTotals(readings);
  if (gw) {
    const calc = p ? purgeCalc(p, purgeWell(p, ev.wells)?.wc) : {};
    const target = calc.target != null ? `${calc.target} L (${p.volumes || 1} x well volume${calc.casingOnly ? ', casing only' : ''}${p.method === 'Micro-purge pump' ? ', guide only' : ''})` : '';
    sections.push({ title: 'Groundwater purging', items: [
      ['Purge date / time', p?.dateTime], ['Purged by', p?.person], ['Method', other(p?.method, p?.methodOther)],
      ['Pump depth', withUnit(p?.pumpDepth, 'm')], ['Tubing in well', p?.tubingInWell], ['Pump calibration', p?.pumpCalibration],
      ['Target volume', target], ['Total purged', readings.length > totals.blank ? `${totals.total} L` : '']
    ], wide: [['Comment', p?.purgeComment]],
    note: totals.blank && readings.length > totals.blank ? `${totals.blank} reading${totals.blank === 1 ? ' has' : 's have'} no volume, so the total may be low.` : '' });
  }

  // ----- Water parameters -----
  const units = (key, dflt, value) => [...new Set(readings.filter(r => r[value] != null).map(r => r[key] || dflt))];
  const ecU = units('ecUnits', 'μS/cm', 'ec'), doU = units('doUnits', 'ppm', 'dissolvedOxygen');
  const oneDay = new Set(readings.map(recordDay)).size <= 1;
  const any = (key) => readings.some(r => r[key] != null && r[key] !== '');
  const time = (r) => {
    const d = parseDateTimeText(r.dateTime);
    if (!d) return r.dateTime || '\u2013';
    const text = r.dateTime.match(TIME_RX)[0];
    return oneDay ? text : `${text} ${todayStr(d)}`;
  };
  const cols = [
    ['Time', 17, time],
    gw || any('volumeRemoved') ? [gw ? 'Vol. since last (L)' : 'Volume (L)', 14, r => r.volumeRemoved] : null,
    gw ? ['Total (L)', 12, r => totals.byId.get(r.id)] : null,
    gw || any('waterDepthMBTOC') ? ['Water level (mBTOC)', 16, r => r.waterDepthMBTOC] : null,
    !gw || any('waterDepth') ? ['Water depth (m)', 14, r => r.waterDepth] : null,
    ['pH', 11, r => r.pH],
    [ecU.length === 1 ? `EC (${ecU[0]})` : 'EC', 16, r => r.ec == null ? '' : (ecU.length === 1 ? r.ec : `${r.ec} ${r.ecUnits || 'μS/cm'}`)],
    ['Redox (mV)', 13, r => r.redox], ['Temp. (°C)', 12, r => r.temperature],
    [doU.length === 1 ? `DO (${doU[0]})` : 'DO', 13, r => r.dissolvedOxygen == null ? '' : (doU.length === 1 ? r.dissolvedOxygen : `${r.dissolvedOxygen} ${r.doUnits || 'ppm'}`)],
    ['Colour', 14, r => r.colour], ['Turbidity', 16, r => r.turbidity], ['Odour', 19, r => r.odour], ['Sheen', 11, r => r.sheen],
    readings.some(r => r.abstractionMethod && r.abstractionMethod !== p?.method) ? ['Method', 19, r => r.abstractionMethod] : null
  ].filter(Boolean);
  sections.push({ title: `Water parameters${readings.length && oneDay ? ` \u2013 ${isoToText(recordDay(readings[0]))}` : ''}`, table: {
    heads: cols.map(c => c[0]), widths: cols.map(c => c[1]), centre: true,
    rows: readings.map(r => ({ cells: cols.map(c => c[2](r)), note: r.notes })), empty: 'No readings recorded.' } });

  // ----- Samples -----
  const depth = (s) => !s.depthFrom && !s.depthTo ? '' : (s.depthTo && s.depthTo !== s.depthFrom ? fmtRange(s.depthFrom, s.depthTo) : `${fmtDepth(s.depthFrom)} m`);
  sections.push({ title: 'Samples', table: {
    heads: ['Sample ID', 'Type', 'Duplicate of', 'Date / time', 'Depth', 'Method', 'Containers', 'COC batch'], widths: [27, 22, 24, 23, 16, 22, 29, 23], boldFirst: true,
    rows: samples.map(s => ({
      cells: [s.sampleId || '(no ID)', SAMPLE_TYPE_LABELS[s.sampleType] || s.sampleType,
        s.parentId || (s.sampleType === 'Field_D' || s.sampleType === 'Interlab_D' ? 'Not identified' : ''),
        s.dateTime, depth(s), s.sampleMethod,
        s.containerQty ? containerText(s.containers, s.containerQty) : (s.containers || []).join(', '), batchNames.get(s.cocBatchId)],
      note: s.notes
    })), empty: 'No water sample recorded.' },
  note: ev.shared ? 'Groundwater and surface water were both recorded here on this day, so these samples are on both records. Check which record each belongs to.' : '' });

  return { title: gw ? 'Groundwater Sampling Field Record' : 'Surface Water Sampling Field Record', name: pdfText(loc.locationId) || '(unnamed)', pairs, sections };
}

function drawFieldRecord(content, proj, logo, exportedAt, density) {
  const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const L = FR.left, W = FR.width, R = L + W, size = FR.font * density, LH = FR.line * density, PAD = 1.2;
  const BLACK = [25, 25, 25], GREY = [100, 100, 100], PALE = [140, 140, 140];
  const font = (bold, s = size) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(s); };
  const colour = (c) => doc.setTextColor(...c);
  const wrap = (text, w, bold = false) => { font(bold); const t = pdfText(text); return t ? doc.splitTextToSize(t, w) : []; };
  const rule = (y) => { doc.setDrawColor(205, 205, 205); doc.setLineWidth(0.15); doc.line(L, y, R, y); };
  const base = LH * 0.95;   // text baseline below the top of its line
  let y = 0;

  function startPage(first) {
    if (!first) doc.addPage();
    doc.setFillColor(242, 242, 242); doc.rect(L, FR.bandTop, W, FR.bandH, 'F');   // the logo's own background colour
    colour(BLACK);
    font(true, 16); doc.text(content.title, L + 4, FR.bandTop + 9);
    font(true, 11);
    doc.text(doc.splitTextToSize(content.name + (first ? '' : ' (continued)'), 125)[0], L + 4, FR.bandTop + 15.5);
    if (logo) { const w = 40, h = w * logo.height / logo.width; doc.addImage(logo.data, 'PNG', R - w - 1, FR.bandTop + (FR.bandH - h) / 2, w, h, 'logo', 'FAST'); }
    doc.setDrawColor(139, 195, 74); doc.setLineWidth(0.7);
    doc.line(L, FR.bandTop + FR.bandH, R, FR.bandTop + FR.bandH);
    y = FR.bandTop + FR.bandH + 2;
  }
  // Moves to a new page if h does not fit. Returns true if it did.
  const need = (h) => { if (y + h <= FR.bottom) return false; startPage(false); return true; };

  // One row of label / value cells across the page
  function pairRow(cells, labelW) {
    const cw = W / cells.length;
    const lines = cells.map(([, v]) => wrap(v, cw - labelW - 2));
    const h = Math.max(1, ...lines.map(l => l.length)) * LH + 1.5 * density;
    need(h);
    cells.forEach(([label], i) => {
      const x = L + i * cw;
      if (!label) return;
      font(false); colour(GREY); doc.text(label, x + PAD, y + 0.5 + base);
      colour(lines[i].length ? BLACK : PALE);
      (lines[i].length ? lines[i] : ['Not recorded']).forEach((t, n) => doc.text(t, x + labelW, y + 0.5 + base + n * LH));
    });
    y += h; rule(y);
  }
  // Text the full width of the page, which may run over a page end
  function wideText(label, text, labelW = 25) {
    const lines = wrap(text, W - labelW - 2);
    need(LH + 1.5);
    font(false); colour(GREY); doc.text(label, L + PAD, y + 0.5 + base);
    if (!lines.length) { colour(PALE); doc.text('None recorded', L + labelW, y + 0.5 + base); y += LH; }
    for (const t of lines) { need(LH); font(false); colour(BLACK); doc.text(t, L + labelW, y + 0.5 + base); y += LH; }
    y += 1.5 * density; rule(y);
  }
  function heading(title, after) {
    y += 2.4 * density;
    const h = 5.2 * density;
    need(h + after);
    doc.setFillColor(224, 224, 224); doc.rect(L, y, W, h, 'F');
    font(true, 8.5 * density); colour(BLACK); doc.text(title, L + PAD, y + h * 0.7);
    y += h;
  }

  function table({ heads, widths, rows, empty, centre, boldFirst }) {
    if (!rows.length) { font(false); colour(PALE); doc.text(empty, L + PAD, y + 1 + base); y += LH + 2; rule(y); return; }
    const k = W / widths.reduce((a, b) => a + b, 0);
    const ws = widths.map(w => w * k);
    const xs = ws.map((_, i) => L + ws.slice(0, i).reduce((a, b) => a + b, 0));
    const put = (lines, i, top) => lines.forEach((t, n) => centre
      ? doc.text(t, xs[i] + ws[i] / 2, top + base + n * LH, { align: 'center' }) : doc.text(t, xs[i] + PAD, top + base + n * LH));
    const headLines = heads.map((t, i) => wrap(t, ws[i] - 1.6, true));
    const headH = Math.max(...headLines.map(l => l.length)) * LH + 1.4;
    const drawHead = () => {
      doc.setFillColor(241, 248, 233); doc.rect(L, y, W, headH, 'F');
      font(true); colour(BLACK); headLines.forEach((l, i) => put(l, i, y + 0.7));
      y += headH; rule(y);
    };
    if (y + headH + 8 > FR.bottom) startPage(false);
    drawHead();
    for (const r of rows) {
      const lines = r.cells.map((c, i) => { const l = wrap(c, ws[i] - 1.6, boldFirst && i === 0); return l.length ? l : ['\u2013']; });
      const h = Math.max(...lines.map(l => l.length)) * LH + 1.4 * density;
      if (need(h)) drawHead();
      lines.forEach((l, i) => { font(!!boldFirst && i === 0); colour(BLACK); put(l, i, y + 0.6 * density); });
      y += h;
      const note = pdfText(r.note);
      if (note) {
        for (const t of wrap(`Note: ${note}`, W - 6)) { if (need(LH)) drawHead(); font(false); colour(GREY); doc.text(t, L + 4, y + base - 0.3); y += LH; }
        y += 0.8;
      }
      rule(y);
    }
  }

  startPage(true);
  for (const [l1, v1, l2, v2] of content.pairs) pairRow([[l1, v1], [l2, v2]], 22);
  for (const s of content.sections) {
    heading(s.title, 10);
    if (s.items) {
      for (let i = 0; i < s.items.length; i += 3) pairRow([0, 1, 2].map(n => s.items[i + n] || ['', '']), 25);
      for (const [label, text] of s.wide || []) wideText(label, text);
    }
    if (s.table) table(s.table);
    if (s.note) for (const t of wrap(s.note, W - 3)) { need(LH + 1); font(false); colour([163, 58, 0]); doc.text(t, L + PAD, y + 0.8 + base); y += LH; }
  }

  const count = doc.getNumberOfPages();
  for (let i = 1; i <= count; i++) {
    doc.setPage(i);
    font(false, 7); colour(GREY);
    doc.text(`Exported ${exportedAt} from LocDat v${APP_VERSION}`, L, 283);
    doc.text('Field record for initial review.', L + W / 2, 283, { align: 'center' });
    doc.text(`Page ${i} of ${count}`, R, 283, { align: 'right' });
  }
  doc.setProperties({ title: `${content.title} ${content.name}`, subject: pdfText(proj.projectNumber), creator: `LocDat v${APP_VERSION}` });
  return doc;
}

function buildFieldRecordPdf(ev, proj, batchNames, logo, exportedAt) {
  const content = fieldRecordContent(ev, proj, batchNames);
  for (const d of FR.densities) {
    const doc = drawFieldRecord(content, proj, logo, exportedAt, d);
    if (doc.getNumberOfPages() === 1) return doc.output('blob');
  }
  return drawFieldRecord(content, proj, logo, exportedAt, 1).output('blob');   // several pages: normal text size
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

async function exportFieldRecords(proj, events, onProgress = () => {}) {
  if (!window.jspdf?.jsPDF) throw new Error('PDF library not loaded. Connect to the internet once and reload the app.');
  if (events.length > 1 && typeof JSZip === 'undefined') throw new Error('Zip library not loaded. Connect to the internet once and reload the app.');
  const exportedAt = nowStr();
  const logo = await loadPdfLogo();
  const batchNames = await buildBatchNameMap(proj.id);
  const files = new Map(), used = new Set();
  for (const ev of events) {
    onProgress(`Creating record ${files.size + 1} of ${events.length}…`);
    let pdf;
    try {
      pdf = buildFieldRecordPdf(ev, proj, batchNames, logo, exportedAt);
    } catch (err) {
      console.error(err);
      throw new Error(`${ev.loc.locationId || 'Location'}: ${err.message || err}`);
    }
    const base = safeFileName([proj.projectNumber, ev.loc.locationId, ev.purge ? purgeLabel(ev.purge) : '', ev.day.replace(/-/g, ''), ev.kind === 'gw' ? 'GW_Field_Record' : 'SW_Field_Record'].filter(Boolean).join('_'));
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
  return { filename: `${safeFileName(proj.projectNumber) || 'LocDat'}_Field_Sampling_Records_${dateStamp()}.zip`, blob, count: files.size };
}

// ===== Screen: Export Field Sampling Records =====
async function screenFieldRecordExport(projectId) {
  clearApp();
  const proj = await dbGet('projects', projectId);
  $app().appendChild(header({ title: 'Export Field Sampling Records', breadcrumb: proj.projectName }));
  const content = el('div', { class: 'content' });

  const locs = (await dbGetAllByIndex('locations', 'projectId', projectId)).sort((a, b) => byIdText(a.locationId, b.locationId));
  const items = [];
  for (const loc of locs) for (const ev of await samplingEvents(loc)) items.push({ ev });
  if (items.length === 0) {
    content.appendChild(el('p', {}, 'No groundwater purging, surface water parameters or water samples in this project.'));
    $app().appendChild(content);
    return;
  }

  const counter = el('div', { class: 'text-small', style: 'margin:10px 0' });
  const exportBtn = el('button', { class: 'btn btn-primary', onclick: run }, 'Export Field Records (PDF)');
  const groups = [];
  const refresh = () => {
    const n = items.filter(i => i.cb.checked).length;
    for (const g of groups) g.all.checked = g.items.every(i => i.cb.checked);
    counter.textContent = `${n} of ${items.length} selected. ${n > 1 ? 'Exports one PDF per record in a zip.' : 'One record exports as a PDF; two or more as a zip of PDFs.'}`;
    exportBtn.disabled = n === 0;
    exportBtn.style.opacity = n === 0 ? '0.5' : '';
  };
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  content.appendChild(el('div', { class: 'text-small' }, 'Printable A4 record of each sampling event: one per groundwater purge event, one per surface water sampling day.'));
  for (const [kind, title] of [['gw', 'All groundwater records'], ['sw', 'All surface water records']]) {
    const mine = items.filter(i => i.ev.kind === kind);
    if (!mine.length) continue;
    const all = el('input', { type: 'checkbox', class: 'export-checkbox', id: `fr-all-${kind}` });
    all.addEventListener('change', () => { mine.forEach(i => { i.cb.checked = all.checked; }); refresh(); });
    groups.push({ all, items: mine });
    const list = el('div', { class: 'export-tree', style: 'margin-bottom:14px' }, [
      el('label', { class: 'export-header' }, [el('span', { class: 'name' }, title), all])
    ]);
    for (const it of mine) {
      const { ev } = it;
      it.cb = el('input', { type: 'checkbox', class: 'export-checkbox' });
      it.cb.addEventListener('change', refresh);
      list.appendChild(el('div', { class: 'export-loc' }, [
        el('label', { class: 'export-loc-row' }, [
          el('span', { class: 'name' }, [
            `${ev.loc.locationId || '(unnamed)'} · ${isoToText(ev.day)}${ev.purge ? ` · ${purgeLabel(ev.purge)}` : ''}`,
            el('div', { class: 'text-small' }, [plural(ev.readings.length, 'reading'),
              ev.samples.length ? `${plural(ev.samples.length, 'sample')}: ${ev.samples.map(s => s.sampleId || '(no ID)').join(', ')}` : 'no samples',
              kind === 'gw' && !ev.purge ? 'no purge event' : ''].filter(Boolean).join(' · '))
          ]),
          it.cb
        ])
      ]));
    }
    content.appendChild(list);
  }
  content.appendChild(counter);
  content.appendChild(exportBtn);
  $app().appendChild(content);
  refresh();

  async function run() {
    const chosen = items.filter(i => i.cb.checked).map(i => i.ev);
    if (!chosen.length) return;
    const prog = progressDialog('Export Field Sampling Records');
    let result;
    try {
      result = await exportFieldRecords(proj, chosen, prog.set);
    } catch (err) {
      console.error(err);
      prog.close();
      await alertDialog('No file was created. ' + (err.message || err), 'Export error');
      return;
    }
    prog.close();
    triggerDownload(result.blob, result.filename);
    toast(`Exported ${result.count} record${result.count === 1 ? '' : 's'} → ${result.filename}`, 3000);
  }
}
