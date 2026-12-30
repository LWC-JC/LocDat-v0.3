// ===== LocDat Groundwater Purging (v0.6.4) =====
// One gwPurges record per purge event. Its readings are waterParams records with purgeId set.
// Surface water readings are waterParams records with no purgeId.

const WATER_GW = 'Groundwater';
const WATER_SW = 'Surface Water';
const isGwReading = (w) => w.waterType === WATER_GW;
const dayKey = (r) => new Date(recordTime(r)).toDateString();
const purgeLabel = (p) => `P${p.purgeNo || '?'}`;
const roundTo = (n, dp) => Number(n.toFixed(dp));

// ---------------------------------------------------------------------------
// Calculations
// ---------------------------------------------------------------------------

// V (L) = [H·π·r² + 0.2·h·π·(R² − r²)] × 1000, multiplied by the number of well volumes.
// Depths are mBTOC. Construction depths are taken as m below ground, and stick-up (TOC above
// ground, negative if below) converts between them. Blank stick-up is taken as 0.
// p = purge record, wc = well construction record or null.
function purgeCalc(p, wc) {
  const out = { H: null, h: null, hAuto: null, basis: '', oneVol: null, target: null, casingOnly: false, lnapl: null, problems: [] };
  const { depthToWater: dtw, depthToBase: base, depthToLnapl: dl, casingDiameter: dc, boreDiameter: db } = p;

  if (dl != null && dtw != null) {
    if (dl > dtw) out.problems.push('Depth to LNAPL is deeper than depth to groundwater. Check both.');
    else out.lnapl = roundTo(dtw - dl, 3);
  }

  if (dtw != null && wc && wc.sandFrom != null && wc.sandTo != null) {
    const waterBgl = dtw - (p.stickUp ?? 0);
    out.hAuto = roundTo(Math.max(0, wc.sandTo - Math.max(wc.sandFrom, waterBgl)), 3);
  }

  const missing = [];
  if (dtw == null) missing.push('depth to groundwater');
  if (base == null) missing.push('depth to base');
  if (dc == null) missing.push('casing diameter');
  if (missing.length) { out.missing = missing; return out; }
  if (dtw < 0) { out.problems.push('Depth to groundwater cannot be negative.'); return out; }
  if (base <= dtw) { out.problems.push('Depth to base must be greater than depth to groundwater.'); return out; }
  if (dc <= 0) { out.problems.push('Casing diameter must be more than 0.'); return out; }
  if (dc > 1 || db > 1) { out.problems.push('Diameters are in metres, e.g. 0.05 for a 50 mm casing.'); return out; }

  out.H = roundTo(base - dtw, 3);
  const r = dc / 2;
  let litres = out.H * Math.PI * r * r;

  if (p.filterPackEntered != null && p.filterPackEntered < 0) {
    out.problems.push('Saturated filter pack cannot be negative.');
    return out;
  }
  if (p.filterPackEntered != null) { out.h = p.filterPackEntered; out.basis = 'Entered'; }
  else if (out.hAuto != null) { out.h = out.hAuto; out.basis = 'Calculated from sand interval'; }

  if (out.h == null) out.casingOnly = true;
  else {
    if (db == null) { out.missing = ['bore hole diameter']; return out; }
    if (db <= dc) { out.problems.push('Bore hole diameter must be greater than casing diameter.'); return out; }
    const R = db / 2;
    litres += PURGE_FILTER_POROSITY * out.h * Math.PI * (R * R - r * r);
  }
  out.oneVol = roundTo(litres * 1000, 2);
  // The target is held to 0.1 L, so what is shown is exactly what the total is compared with.
  out.target = roundTo(litres * 1000 * (p.volumes || 1), 1);
  return out;
}

// Running total after each reading. readings must be sorted oldest to newest.
function purgeTotals(readings) {
  const byId = new Map();
  let total = 0, blank = 0;
  for (const w of readings) {
    if (w.volumeRemoved == null) blank++;
    total = roundTo(total + (w.volumeRemoved ?? 0), 3);
    byId.set(w.id, total);
  }
  return { byId, total, blank };
}
const targetMet = (total, target) => total >= target;

// Wells recorded at a location: bores with a construction record.
async function wellsAt(locationId) {
  const wells = [];
  for (const bore of await dbGetAllByIndex('soilBoreholes', 'locationId', locationId)) {
    const wc = await dbGet('wellConstruction', bore.id);
    if (wc) wells.push({ bore, wc });
  }
  return wells;
}
// The well a purge event is for: the one chosen, else the only one there is, else null.
function purgeWell(p, wells) {
  return wells.find(w => w.bore.id === p.boreholeId) || (wells.length === 1 ? wells[0] : null);
}

async function purgesAt(locationId) {
  return sortByDateTime(await dbGetAllByIndex('gwPurges', 'locationId', locationId));
}
async function purgeReadings(p) {
  return sortByDateTime((await dbGetAllByIndex('waterParams', 'locationId', p.locationId)).filter(w => w.purgeId === p.id));
}
// Latest well gauge taken at this location on the same day as the purge event.
async function sameDayGauge(p) {
  const all = await dbGetAllByIndex('gwWellGauges', 'locationId', p.locationId);
  return sortByDateTime(all.filter(g => (g.depthToWater != null || g.wellDepth != null) && dayKey(g) === dayKey(p))).pop() || null;
}
const gaugeMatches = (g, p) => (g.depthToWater ?? null) === (p.depthToWater ?? null) && (g.wellDepth ?? null) === (p.depthToBase ?? null);

// ---------------------------------------------------------------------------
// Moving readings between groundwater and surface water
// ---------------------------------------------------------------------------

function txDone(t) {
  return new Promise((res, rej) => {
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Database write was aborted'));
  });
}

// Puts readings into purge events, one event per day. Uses an event already on that day, else
// makes one with its details blank: nothing is filled in that was not recorded in the field.
async function moveToGroundwater(locationId, readings) {
  const purges = await purgesAt(locationId);
  const ids = new Set(readings.map(w => w.id));
  const surfaceLeft = (await dbGetAllByIndex('waterParams', 'locationId', locationId)).some(w => !ids.has(w.id) && !isGwReading(w));
  const days = new Map();
  for (const w of sortByDateTime([...readings])) {
    if (!days.has(dayKey(w))) days.set(dayKey(w), []);
    days.get(dayKey(w)).push(w);
  }
  let no = Math.max(0, ...purges.map(p => p.purgeNo || 0));
  const t = _db.transaction(['waterParams', 'gwPurges', 'locations'], 'readwrite');
  const done = txDone(t);
  for (const [day, list] of days) {
    const assign = (purgeId) => {
      for (const w of list) t.objectStore('waterParams').put({ ...w, waterType: WATER_GW, purgeId });
    };
    const existing = purges.find(p => dayKey(p) === day);
    if (existing) { assign(existing.id); continue; }
    const purge = {
      ...blankPurge(locationId), purgeNo: ++no, fromReadings: true,
      dateTime: list[0].dateTime || '', createdAt: list[0].createdAt || new Date().toISOString()
    };
    t.objectStore('gwPurges').add(purge).onsuccess = (e) => assign(e.target.result);
  }
  if (!surfaceLeft) {
    const locs = t.objectStore('locations');
    locs.get(locationId).onsuccess = (e) => {
      const loc = e.target.result;
      if (loc) locs.put({ ...loc, addedGroups: (loc.addedGroups || []).filter(k => k !== 'waterParams') });
    };
  }
  await done;
}

async function moveToSurface(readings) {
  const t = _db.transaction('waterParams', 'readwrite');
  const done = txDone(t);
  for (const w of readings) {
    const { purgeId, ...rest } = w;
    t.objectStore('waterParams').put({ ...rest, waterType: WATER_SW });
  }
  await done;
}

// Readings saved before v0.6.4 do not say which water they are. They are taken as groundwater if
// the location has a well gauge or well construction record, otherwise surface water. Runs at
// every start and only touches readings with no type, so it also covers restored backups.
async function sortUntypedReadings() {
  const byLoc = new Map();
  for (const w of await dbGetAll('waterParams')) {
    if (w.waterType) continue;
    if (!byLoc.has(w.locationId)) byLoc.set(w.locationId, []);
    byLoc.get(w.locationId).push(w);
  }
  for (const [locId, list] of byLoc) {
    const isWell = (await dbGetAllByIndex('gwWellGauges', 'locationId', locId)).length > 0 || (await wellsAt(locId)).length > 0;
    if (isWell) await moveToGroundwater(locId, list);
    else await moveToSurface(list);
  }
}

// Tick-list of readings to move. Resolves true if any were moved.
function chooseReadingsToMove(readings, toType, locationId) {
  return new Promise((resolve) => {
    const boxes = readings.map(w => {
      const cb = el('input', { type: 'checkbox', class: 'export-checkbox' });
      cb.checked = true;
      return { w, cb };
    });
    const toGw = toType === WATER_GW;
    const m = modal([
      el('h3', {}, toGw ? 'Move to Groundwater Purging' : 'Move to Surface water'),
      el('p', {}, toGw ? 'Readings go into the purge event for the same day. A new event is made if there is none.'
                       : 'Ticked readings leave this purge event and its running total.'),
      el('div', { class: 'copy-list' }, boxes.map(({ w, cb }) => el('label', { class: 'gp-move' }, [
        cb, el('span', {}, `${w.dateTime || '(no time)'} · pH ${w.pH ?? '—'} · EC ${w.ec ?? '—'}`)
      ]))),
      el('div', { class: 'modal-actions' }, [
        el('button', { class: 'btn', onclick: () => { m.close(); resolve(false); } }, 'Cancel'),
        el('button', { class: 'btn btn-primary', onclick: async () => {
          const chosen = boxes.filter(b => b.cb.checked).map(b => b.w);
          if (!chosen.length) { toast('Tick at least one reading'); return; }
          m.close();
          if (toGw) await moveToGroundwater(locationId, chosen);
          else await moveToSurface(chosen);
          toast(`${chosen.length} reading${chosen.length === 1 ? '' : 's'} moved`);
          resolve(true);
        } }, 'Move')
      ])
    ], () => resolve(false));
  });
}

// ---------------------------------------------------------------------------
// Creating a purge event
// ---------------------------------------------------------------------------

function blankPurge(locationId) {
  return {
    locationId, purgeNo: null, dateTime: '', person: '', boreholeId: null,
    depthToWater: null, depthToBase: null, depthToLnapl: null,
    casingDiameter: null, boreDiameter: null, stickUp: null, filterPackEntered: null,
    surfaceCover: '', surfaceCoverOther: '', wellCondition: '',
    rain: '', windSpeed: '', windDirection: '', airTemperature: null, weatherComment: '',
    method: '', methodOther: '', pumpDepth: null, tubingInWell: '', pumpCalibration: '', purgeComment: '',
    volumes: 1, depthSource: ''
  };
}

async function createAndEditPurge(locationId) {
  const settings = await getSettings();
  const existing = await purgesAt(locationId);
  const wells = await wellsAt(locationId);
  const p = {
    ...blankPurge(locationId),
    purgeNo: Math.max(0, ...existing.map(x => x.purgeNo || 0)) + 1,
    dateTime: nowStr(),
    person: settings.userName || '',
    casingDiameter: PURGE_DEFAULT_CASING_M,
    boreDiameter: PURGE_DEFAULT_BORE_M,
    createdAt: new Date().toISOString()
  };
  const well = purgeWell(p, wells);
  if (well) applyWell(p, well);
  const g = await sameDayGauge(p);
  if (g) {
    p.depthToWater = g.depthToWater ?? null;
    p.depthToBase = g.wellDepth ?? null;
  }
  p.id = await dbAdd('gwPurges', p);
  navigate(screenGwPurge, p.id);
}
// Values taken from the well construction record
function applyWell(p, { bore, wc }) {
  p.boreholeId = bore.id;
  if (wc.casingDiameter) p.casingDiameter = wc.casingDiameter / 1000;   // recorded in mm
  if (PURGE_COVER.includes(wc.surfaceCompletion)) p.surfaceCover = wc.surfaceCompletion;
}

// ---------------------------------------------------------------------------
// Screen: Groundwater Purging
// ---------------------------------------------------------------------------

// Compact field: label above the input, for use in .gp-grid
function gpField(label, input, cls = '') {
  return el('div', { class: 'gp-field ' + cls }, [el('label', {}, label), input]);
}
function gpNum(id, value) {
  const i = numInput(id, value ?? '');
  i.inputMode = 'decimal';
  return i;
}

async function screenGwPurge(purgeId) {
  clearApp();
  const p = await dbGet('gwPurges', purgeId);
  const loc = await dbGet('locations', p.locationId);
  const wells = await wellsAt(p.locationId);
  const readings = await purgeReadings(p);
  const totals = purgeTotals(readings);
  const gauge = await sameDayGauge(p);

  $app().appendChild(header({ title: 'Groundwater Purging', breadcrumb: loc.locationId || 'Location', subtitle: `Purge event ${purgeLabel(p)}` }));
  const content = el('div', { class: 'content' });

  // ----- Details -----
  const dtCtrl = buildDateTimeControl('gp-dt', p.dateTime || '');
  const wellInfo = el('div', { class: 'gp-info' });
  // Kept in place, not redrawn: replacing a button while it is being tapped loses the tap
  const gaugeText = el('span');
  const useGaugeBtn = el('button', { class: 'btn btn-small', type: 'button', hidden: true, onclick: () => {
    document.getElementById('gp-dtw').value = gauge.depthToWater ?? '';
    document.getElementById('gp-base').value = gauge.wellDepth ?? '';
    setDirty();
  } }, 'Use these');
  const gaugeInfo = el('div', { class: 'gp-hint', hidden: !gauge }, [gaugeText, useGaugeBtn]);
  const packHint = el('div', { class: 'gp-hint' });
  const lnaplNote = el('div', { class: 'gp-warn' });
  const packI = gpNum('gp-pack', p.filterPackEntered);

  const wellSel = el('select', { id: 'gp-well' }, [
    el('option', { value: '' }, '— choose well —'),
    ...wells.map(w => el('option', { value: w.bore.id }, w.bore.boreholeId || '(unnamed)'))
  ]);
  wellSel.value = String(purgeWell(p, wells)?.bore.id ?? '');
  wellSel.addEventListener('change', () => {
    const w = wells.find(x => String(x.bore.id) === wellSel.value);
    if (w?.wc.casingDiameter) document.getElementById('gp-casing').value = w.wc.casingDiameter / 1000;
    setDirty();
  });

  const coverBg = buttonGroup('gp-cover', PURGE_COVER, p.surfaceCover);
  const coverOther = textInput('gp-cover-other', p.surfaceCoverOther, { placeholder: 'Describe cover' });
  const methodBg = buttonGroup('gp-method', PURGE_METHODS, p.method);
  const methodOther = textInput('gp-method-other', p.methodOther, { placeholder: 'Describe method' });
  const volBg = buttonGroup('gp-volumes', ['1', '2', '3'], String(p.volumes || 1));
  const wide = (label, id, value) => {
    const t = textArea(id, value);
    t.rows = 1;
    return gpField(label, t, 'gp-wide');
  };
  const section = (title, children) => el('div', { class: 'gp-section' }, [el('h3', {}, title), el('div', { class: 'gp-grid' }, children)]);

  const form = el('div', { class: 'gp-form' }, [
    el('div', { class: 'form-field' }, [el('label', {}, 'Purge Date / Time:'), dtCtrl]),
    await personRow('Field Person:', 'gp-person', p.person),
    section('Groundwater bore information', [
      wells.length > 1 ? gpField('Well', wellSel, 'gp-wide') : null,
      wellInfo,
      gpField('Depth to groundwater (mBTOC)', gpNum('gp-dtw', p.depthToWater)),
      gpField('Depth to base of well (mBTOC)', gpNum('gp-base', p.depthToBase)),
      gpField('Depth to LNAPL (mBTOC)', gpNum('gp-lnapl', p.depthToLnapl)),
      gaugeInfo, lnaplNote,
      gpField('Well casing diameter (m)', gpNum('gp-casing', p.casingDiameter)),
      gpField('Bore hole diameter (m)', gpNum('gp-bore', p.boreDiameter)),
      gpField('Casing stick-up (m)', gpNum('gp-stick', p.stickUp)),
      gpField('Saturated filter pack (m)', packI),
      packHint,
      gpField('Well surface cover', el('div', { class: 'gp-inline' }, [coverBg, coverOther]), 'gp-wide'),
      wide('Well condition comment', 'gp-condition', p.wellCondition)
    ]),
    section('Weather conditions', [
      gpField('Rain?', buttonGroup('gp-rain', PURGE_YES_NO, p.rain)),
      gpField('Wind speed', buttonGroup('gp-wind', PURGE_WIND_SPEED, p.windSpeed)),
      gpField('Approx. air temperature (°C)', gpNum('gp-air', p.airTemperature)),
      gpField('Wind direction (from)', buttonGroup('gp-winddir', PURGE_WIND_DIR, p.windDirection), 'gp-wide'),
      wide('Conditions comment', 'gp-weather', p.weatherComment)
    ]),
    section('Groundwater purging', [
      gpField('Method', el('div', { class: 'gp-inline' }, [methodBg, methodOther]), 'gp-two-thirds'),
      gpField('Pump depth (m)', gpNum('gp-pump', p.pumpDepth)),
      gpField('Tubing in well', buttonGroup('gp-tubing', PURGE_YES_NO, p.tubingInWell)),
      gpField('Pump calibration record', buttonGroup('gp-cal', PURGE_YES_NO, p.pumpCalibration)),
      gpField('Target well volumes', volBg),
      wide('Purge comment', 'gp-comment', p.purgeComment)
    ])
  ]);

  const summary = el('div', { class: 'gp-summary' });
  const toggle = el('button', { class: 'btn btn-small', type: 'button', onclick: () => show(form.hidden) });
  const show = (open) => {
    form.hidden = !open;
    summary.hidden = open;
    toggle.textContent = open ? 'Hide details' : 'Edit details';
  };
  content.appendChild(el('div', { class: 'attr-group-header', style: 'border-top:0; padding-top:0' }, [
    el('h3', {}, 'Bore, weather and purge details'), toggle,
    el('button', { class: 'btn btn-danger btn-small', style: 'margin-left:8px', type: 'button', onclick: remove }, 'Delete')
  ]));
  content.appendChild(summary);
  content.appendChild(form);

  // ----- Target and readings -----
  const targetBar = el('div', { class: 'gp-target' });
  content.appendChild(targetBar);
  content.appendChild(el('div', { style: 'text-align:right; margin-bottom:12px' }, [
    el('button', { class: 'btn btn-primary', onclick: () => saveThen(() => createAndEditWaterParam(p.locationId, {
      waterType: WATER_GW, purgeId: p.id, abstractionMethod: p.method || ''
    })) }, '+ Add Reading')
  ]));
  if (readings.length === 0) {
    content.appendChild(el('p', { class: 'hub-empty' }, 'No readings yet. Enter the details above, then tap + Add Reading.'));
  } else {
    content.appendChild(buildWaterTable(readings, { totals, onOpen: (id) => saveThen(() => navigate(screenWaterParamEdit, id)) }));
    content.appendChild(waterLimitsNote());
    content.appendChild(el('button', { class: 'btn btn-small', onclick: () => saveThen(async () => {
      if (!await chooseReadingsToMove(readings, WATER_SW, p.locationId)) return;
      // An event that only existed to hold these readings has nothing left in it
      if (p.fromReadings && !p.updatedAt && !(await purgeReadings(p)).length) { await dbDelete('gwPurges', p.id); navBack(); }
      else screenGwPurge(p.id);
    }) }, 'Not groundwater? Move readings…'));
  }
  content.appendChild(collectSampleBlock(() => saveThen(() => createAndEditGwSample(p.locationId))));

  // ----- Behaviour -----
  function readForm() {
    const chosen = wells.find(w => String(w.bore.id) === wellSel.value);
    return {
      ...p,
      dateTime: dtCtrl.value,
      person: getVal('gp-person').trim(),
      boreholeId: chosen ? chosen.bore.id : null,
      depthToWater: numVal('gp-dtw'), depthToBase: numVal('gp-base'), depthToLnapl: numVal('gp-lnapl'),
      casingDiameter: numVal('gp-casing'), boreDiameter: numVal('gp-bore'),
      stickUp: numVal('gp-stick'), filterPackEntered: numVal('gp-pack'),
      surfaceCover: coverBg.dataset.value, surfaceCoverOther: coverBg.dataset.value === 'Other' ? coverOther.value.trim() : '',
      wellCondition: getVal('gp-condition'),
      rain: getButtonGroupVal('gp-rain'), windSpeed: getButtonGroupVal('gp-wind'), windDirection: getButtonGroupVal('gp-winddir'),
      airTemperature: numVal('gp-air'), weatherComment: getVal('gp-weather'),
      method: methodBg.dataset.value, methodOther: methodBg.dataset.value === 'Other' ? methodOther.value.trim() : '',
      pumpDepth: numVal('gp-pump'),
      tubingInWell: getButtonGroupVal('gp-tubing'), pumpCalibration: getButtonGroupVal('gp-cal'), purgeComment: getVal('gp-comment'),
      volumes: parseInt(volBg.dataset.value, 10) || 1
    };
  }

  async function save() {
    const f = readForm();
    const hasDepth = f.depthToWater != null || f.depthToBase != null;
    f.depthSource = !hasDepth ? '' : (gauge && gaugeMatches(gauge, f) ? `GW Well Gauge ${gauge.dateTime || ''}`.trim() : 'Entered');
    f.updatedAt = new Date().toISOString();
    Object.assign(p, f);
    await dbPut('gwPurges', p);
  }
  // Leaving through a button on this screen keeps the details; nobody should lose them to "Discard?"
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

  async function remove() {
    const n = readings.length;
    const run = async () => {
      for (const w of await purgeReadings(p)) await dbDelete('waterParams', w.id);
      await dbDelete('gwPurges', p.id);
    };
    if (n) {
      if (!await guardedDelete({ title: 'Delete purge event', message: `This permanently deletes purge event ${purgeLabel(p)} and its ${n} water parameter reading${n === 1 ? '' : 's'}.`, run })) return;
    } else {
      if (!await confirmDialog('Delete this purge event?', 'Delete purge event', 'Delete', 'Cancel')) return;
      await run();
    }
    setDirty(false); toast('Purge event deleted'); navBack();
  }

  // Redraws everything that depends on the values typed
  function refresh() {
    const f = readForm();
    const well = purgeWell(f, wells);
    const c = purgeCalc(f, well?.wc);
    coverOther.style.display = f.surfaceCover === 'Other' ? '' : 'none';
    methodOther.style.display = f.method === 'Other' ? '' : 'none';

    wellInfo.replaceChildren(...wellInfoText(well, wells, f));

    if (gauge) {
      const when = gauge.dateTime || 'today';
      if (gaugeMatches(gauge, f)) gaugeText.textContent = `Depths match the well gauge at ${when}.`;
      else gaugeText.textContent = `Same-day well gauge ${when}: water ${gauge.depthToWater ?? '—'} m, base ${gauge.wellDepth ?? '—'} m. `;
      useGaugeBtn.hidden = gaugeMatches(gauge, f);
    }

    lnaplNote.textContent = c.lnapl != null ? `LNAPL present: ${c.lnapl} m thick. No density correction is applied to the water level.` : '';

    packI.placeholder = c.hAuto != null ? `${c.hAuto} (calculated)` : 'Enter';
    const datum = f.stickUp == null ? ' Stick-up is blank, so ground level is taken as top of casing.' : '';
    packHint.textContent = c.hAuto != null
      ? `Filter pack: ${c.hAuto} m calculated from sand ${well.wc.sandFrom}–${well.wc.sandTo} m below ground.` + (f.filterPackEntered != null ? ' Your entry is used instead; clear it to go back.' : '') + datum
      : (well && well.wc.sandFrom != null && well.wc.sandTo != null ? 'Filter pack is calculated once depth to groundwater is entered.' : 'No sand interval is recorded for this well. Enter the filter pack below the water level.');

    drawTarget(f, c);

    const d = (x, unit = '') => x == null || x === '' ? '—' : x + unit;
    const note = (t) => t && t.trim() ? ` · “${t.trim()}”` : '';
    const other = (v, o) => v === 'Other' && o ? o : d(v);
    summary.replaceChildren(
      ...[
        ['Bore', `Water ${d(f.depthToWater)} · base ${d(f.depthToBase)} mBTOC` + (f.depthToLnapl != null ? ` · LNAPL ${f.depthToLnapl}` : '') + ` · casing ${d(f.casingDiameter, ' m')} · bore ${d(f.boreDiameter, ' m')} · cover ${other(f.surfaceCover, f.surfaceCoverOther)}` + note(f.wellCondition)],
        ['Weather', `Rain ${d(f.rain)} · wind ${d(f.windSpeed)}` + (f.windDirection ? ` from ${f.windDirection}` : '') + ` · ${d(f.airTemperature, ' °C')}` + note(f.weatherComment)],
        ['Purging', `${other(f.method, f.methodOther)} · pump depth ${d(f.pumpDepth, ' m')} · tubing in well ${d(f.tubingInWell)} · pump calibration ${d(f.pumpCalibration)} · by ${d(f.person)}` + note(f.purgeComment)]
      ].map(([k, v]) => el('div', {}, [el('strong', {}, k + ': '), v]))
    );
  }

  function drawTarget(f, c) {
    const met = c.target != null && targetMet(totals.total, c.target);
    const kids = [];
    if (c.target != null) {
      kids.push(el('div', { class: 'gp-target-main' }, [
        el('span', {}, ['Target purge volume ', el('strong', {}, `${c.target} L`)]),
        el('span', { class: met ? 'gp-met' : 'gp-notmet' }, `Purged ${totals.total} L`)
      ]));
      kids.push(el('div', { class: 'gp-hint' }, `${f.volumes} × ${c.oneVol} L well volume. Water column ${c.H} m, ` + (c.casingOnly ? 'filter pack not included.' : `saturated filter pack ${c.h} m at ${PURGE_FILTER_POROSITY} porosity.`)));
      if (c.casingOnly) kids.push(el('div', { class: 'gp-warn' }, 'Casing only. Enter the saturated filter pack to complete the target.'));
      if (f.method === 'Micro-purge pump') kids.push(el('div', { class: 'gp-hint' }, 'Micro-purge: parameter stabilisation governs. The target is a guide.'));
    } else {
      kids.push(el('div', { class: 'gp-target-main' }, [
        el('span', {}, 'Target purge volume —'), el('span', {}, `Purged ${totals.total} L`)
      ]));
      if (c.missing) kids.push(el('div', { class: 'gp-hint' }, `Enter ${c.missing.join(', ')}.`));
    }
    for (const t of c.problems) kids.push(el('div', { class: 'gp-warn' }, t));
    if (totals.blank) kids.push(el('div', { class: 'gp-warn' }, `${totals.blank} reading${totals.blank === 1 ? ' has' : 's have'} no volume, so the total may be low.`));
    targetBar.replaceChildren(...kids);
    content.querySelectorAll('.wp-total').forEach(td => {
      td.classList.toggle('gp-met', c.target != null && targetMet(+td.dataset.total, c.target));
      td.classList.toggle('gp-notmet', c.target != null && !targetMet(+td.dataset.total, c.target));
    });
  }

  content.appendChild(el('div', { class: 'gp-save' }));
  $app().appendChild(content);
  content.querySelector('.gp-save').replaceWith(saveBar(save));
  for (const ev of ['input', 'change', 'click']) form.addEventListener(ev, refresh);
  show(readings.length === 0);
  refresh();
}

// Key details from GW Well Construction, for the info box
function wellInfoText(well, wells, f) {
  if (!well) return [wells.length ? 'Choose the well being purged to use its construction details.' : 'No well construction is recorded for this location.'];
  const { bore, wc } = well;
  const span = (a, b) => (a == null && b == null) ? '—' : `${a ?? '?'}–${b ?? '?'} m`;
  const material = wc.casingMaterialOther || wc.casingMaterial;
  const out = [
    el('strong', {}, `Installed well ${bore.boreholeId || ''}: `),
    [`screen ${span(wc.screenFrom, wc.screenTo)}`, `sand ${span(wc.sandFrom, wc.sandTo)}`, `bentonite ${span(wc.bentoniteFrom, wc.bentoniteTo)}`,
      `casing ${wc.casingDiameter ? wc.casingDiameter + ' mm' : '—'}${material ? ' ' + material : ''}`,
      `drilled ${bore.totalDepth != null ? bore.totalDepth + ' m' : '—'}`,
      `water cut ${wc.waterIntersectionDepth != null ? wc.waterIntersectionDepth + ' m' : '—'}`,
      bore.drillDate ? `drill date ${bore.drillDate}` : null].filter(Boolean).join(' · ')
  ];
  if (wc.casingDiameter && f.casingDiameter != null && Math.abs(wc.casingDiameter / 1000 - f.casingDiameter) > 1e-6) {
    out.push(el('div', { class: 'gp-warn' }, `Casing diameter below differs from the construction record (${wc.casingDiameter / 1000} m).`));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

const PURGE_EXPORT_HEADER = ['Location_Code', 'Purge_Event', 'Purge_Date_Time', 'Field_Person', 'Borehole_ID',
  'Depth_To_Groundwater_mBTOC', 'Depth_To_Base_mBTOC', 'Depth_To_LNAPL_mBTOC', 'LNAPL_Thickness_m', 'Depth_Source',
  'Casing_Diameter_m', 'Bore_Diameter_m', 'Casing_Stick_Up_m', 'Surface_Cover', 'Well_Condition_Comment',
  'Rain', 'Wind_Speed', 'Wind_Direction_From', 'Air_Temperature_C', 'Weather_Comment',
  'Purge_Method', 'Tubing_In_Well', 'Pump_Calibration_Record', 'Purge_Comment',
  'Water_Column_m', 'Saturated_Filter_Pack_m', 'Filter_Pack_Basis', 'One_Well_Volume_L', 'Target_Well_Volumes',
  'Target_Purge_Volume_L', 'Target_Basis', 'Total_Purged_L', 'Target_Met', 'Readings', 'Readings_Without_Volume', 'Pump_Depth_m'];

const purgeEventId = (loc, p) => `${loc.locationId}-${purgeLabel(p)}`;
const otherText = (v, o) => v === 'Other' && o ? `Other: ${o}` : (v || '');

// Export rows for one location, and what the Water Parameters sheet needs for each reading.
async function purgeExportRows(loc) {
  const rows = [], perReading = new Map();
  const wells = await wellsAt(loc.id);
  for (const p of await purgesAt(loc.id)) {
    const readings = await purgeReadings(p);
    const totals = purgeTotals(readings);
    const well = purgeWell(p, wells);
    const c = purgeCalc(p, well?.wc);
    for (const w of readings) perReading.set(w.id, { event: purgeEventId(loc, p), total: totals.byId.get(w.id) });
    rows.push([loc.locationId, purgeEventId(loc, p), p.dateTime || '', p.person || '', well?.bore.boreholeId || '',
      p.depthToWater ?? '', p.depthToBase ?? '', p.depthToLnapl ?? '', c.lnapl ?? '', p.depthSource || '',
      p.casingDiameter ?? '', p.boreDiameter ?? '', p.stickUp ?? '', otherText(p.surfaceCover, p.surfaceCoverOther), p.wellCondition || '',
      p.rain || '', p.windSpeed || '', p.windDirection || '', p.airTemperature ?? '', p.weatherComment || '',
      otherText(p.method, p.methodOther), p.tubingInWell || '', p.pumpCalibration || '', p.purgeComment || '',
      c.H ?? '', c.h ?? '', c.basis, c.oneVol ?? '', c.target != null ? (p.volumes || 1) : '',
      c.target ?? '', c.target == null ? '' : (c.casingOnly ? 'Casing only' : 'Casing and filter pack'),
      readings.length ? totals.total : '', c.target == null || !readings.length ? '' : (targetMet(totals.total, c.target) ? 'Yes' : 'No'),
      readings.length, totals.blank, p.pumpDepth ?? '']);
  }
  return { rows, perReading };
}
