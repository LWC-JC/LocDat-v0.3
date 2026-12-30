// ===== LocDat screens4.js — Project Hub & COC Batch (v0.4.0) =====

// ----- COC Batch helpers -----

// Matrix of a rinse, trip blank or trip spike. Where none has been chosen: Water, or blank for a
// trip spike.
function qcMatrix(q) { return q.sampleMatrix ?? (q.sampleType === 'TS' ? '' : 'Water'); }

// Dispatch company defaults from Configure. A device set up before v0.6.6 has none saved, so it uses
// the built-in ones. A default that was cleared in Configure is saved as '' and stays blank.
function cocCompanyDefaults(settings) {
  const saved = settings.cocDefaults || {}, builtIn = DEFAULT_SETTINGS.cocDefaults;
  return {
    name:    saved.dispatchCompanyName    ?? builtIn.dispatchCompanyName,
    address: saved.dispatchCompanyAddress ?? builtIn.dispatchCompanyAddress
  };
}

// Company name and address fields, full width so a long address can be read on a phone.
// Used by Configure and the COC Batch screen. Input ids are `${prefix}-company` and `${prefix}-address`.
function cocCompanyFields(prefix, name, address) {
  const nameI = textInput(`${prefix}-company`, name || '');
  const addressI = textArea(`${prefix}-address`, address || '');
  addressI.rows = 2;
  const row = (label, input) => el('div', { class: 'form-field vertical' }, [el('label', { for: input.id }, label), input]);
  return { nameI, addressI, rows: [row('Dispatch Company Name:', nameI), row('Dispatch Company Address:', addressI)] };
}

function makeCocBatchName(projNumber, dispatchDate, laboratory) {
  const lab = (laboratory || 'Lab').replace(/\s+/g, '_');
  return `${projNumber || 'PRJ'}_${dispatchDate || 'undated'}_${lab}`;
}

// Returns the best COC batch ID for a new sample:
// - Normal / Field_D  → today's Primary batch (first one if multiple)
// - Interlab_D        → today's Secondary batch, fallback to Primary
async function getDefaultCocBatchId(projectId, sampleType) {
  const today = todayIso();
  const batches = await dbGetAllByIndex('cocBatches', 'projectId', projectId);
  const active  = batches.filter(b => !b.sent && b.dispatchDate === today);

  if (sampleType === 'Interlab_D') {
    const sec = active.find(b => b.labRole === 'Secondary');
    if (sec) return sec.id;
  }
  const pri = active.find(b => b.labRole === 'Primary');
  return pri ? pri.id : null;
}

// Fetch all field samples across every store that belong to a given batch,
// enriched with the location's display code.
async function getAllSamplesForBatch(batchId) {
  const stores = ['soilBoreSamples', 'soilSamples', 'gwSamples', 'svSamples', 'otherSamples'];
  const matrix = { gwSamples: 'Water', svSamples: 'Gas', otherSamples: 'Other' };   // used if none was saved, as in the export
  const results = [];
  const locCache = new Map();

  const getLocCode = async (locId) => {
    if (!locId) return '—';
    if (locCache.has(locId)) return locCache.get(locId);
    const loc = await dbGet('locations', locId);
    const code = loc ? (loc.locationId || '—') : '—';
    locCache.set(locId, code);
    return code;
  };

  for (const store of stores) {
    const all = await dbGetAll(store);
    for (const s of all) {
      if (s.cocBatchId === batchId) {
        let locCode = '—';
        if (store === 'soilBoreSamples' && s.boreholeId) {
          const bore = await dbGet('soilBoreholes', s.boreholeId);
          if (bore) locCode = await getLocCode(bore.locationId);
        } else if (s.locationId) {
          locCode = await getLocCode(s.locationId);
        }
        results.push({ ...s, _store: store, _locCode: locCode, _matrix: s.sampleMatrix || matrix[store] || 'Soil' });
      }
    }
  }
  // Sort by sample ID
  results.sort((a, b) => (a.sampleId || '').localeCompare(b.sampleId || ''));
  return results;
}

// Build a Map<batchId → batchName> for use during export
async function buildBatchNameMap(projectId) {
  const batches = await dbGetAllByIndex('cocBatches', 'projectId', projectId);
  const map = new Map();
  for (const b of batches) map.set(b.id, b.batchName);
  return map;
}

// ----- COC Batch select widget (used in all sample forms) -----
// Returns the wrapping form-field div.  The <select> has id='samp-coc'.
// After quick-create the select is refreshed in-place.
async function buildCocBatchField(projectId, currentBatchId, sampleType) {
  const batches = await dbGetAllByIndex('cocBatches', 'projectId', projectId);
  const defaultId = (currentBatchId != null) ? currentBatchId
                  : await getDefaultCocBatchId(projectId, sampleType);

  const sel = document.createElement('select');
  sel.id = 'samp-coc';
  sel.style.flex = '1';
  sel.addEventListener('change', () => setDirty());

  const populate = (batches, selectedId) => {
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    const none = document.createElement('option');
    none.value = '';
    none.textContent = '— No batch —';
    sel.appendChild(none);
    for (const b of batches) {
      const opt = document.createElement('option');
      opt.value = String(b.id);
      const sent = b.sent ? ' ✓SENT' : '';
      opt.textContent = `${b.batchName} (${b.labRole})${sent}`;
      // Sent batches are disabled for new assignment but selectable if already assigned
      if (b.sent && String(b.id) !== String(selectedId)) opt.disabled = true;
      if (String(b.id) === String(selectedId)) opt.selected = true;
      sel.appendChild(opt);
    }
    if (!selectedId) sel.value = '';
  };

  populate(batches, defaultId);

  const newBtn = el('button', { class: 'btn btn-small', type: 'button', onclick: async () => {
    const batch = await quickCreateCocBatch(projectId);
    if (batch) {
      const updated = await dbGetAllByIndex('cocBatches', 'projectId', projectId);
      populate(updated, batch.id);
      setDirty();
    }
  }}, '+ New');

  return el('div', { class: 'form-field' }, [
    el('label', {}, 'COC Batch:'),
    el('div', { class: 'field-group' }, [sel, newBtn])
  ]);
}

// Quick-create modal: date + lab + role only.  Returns the created batch or null.
async function quickCreateCocBatch(projectId) {
  const settings = await getSettings();
  const proj     = await dbGet('projects', projectId);
  const today    = todayIso();
  const d        = settings.cocDefaults || {};
  const company  = cocCompanyDefaults(settings);

  return new Promise(resolve => {
    const dateI = el('input', { type: 'date', id: 'qcoc-date', value: today, oninput: () => {} });
    const labI  = textInput('qcoc-lab', '');
    const roleI = document.createElement('select');
    roleI.id = 'qcoc-role';
    for (const r of COC_LAB_ROLES) {
      const o = document.createElement('option');
      o.value = r; o.textContent = r;
      roleI.appendChild(o);
    }

    const m = modal([
      el('h3', {}, 'New COC Batch'),
      formRow('Dispatch Date:', dateI),
      formRow('Laboratory:', labI),
      formRow('Lab Role:', roleI),
      el('div', { class: 'modal-actions' }, [
        el('button', { class: 'btn btn-primary', onclick: async () => {
          const dispatchDate = dateI.value || today;
          const laboratory   = labI.value.trim() || 'Lab';
          const labRole      = roleI.value || 'Primary';
          const batchName    = makeCocBatchName(proj.projectNumber, dispatchDate, laboratory);
          const batch = {
            projectId,
            batchName,
            dispatchDate,
            laboratory,
            labRole,
            dispatchCompanyName:    company.name,
            dispatchCompanyAddress: company.address,
            dispatchContactName:  d.dispatchContactName  || '',
            dispatchContactPhone: d.dispatchContactPhone || '',
            dispatchContactEmail: d.dispatchContactEmail || '',
            resultsEmail1: d.resultsEmail1 || '',
            resultsEmail2: d.resultsEmail2 || '',
            sent: false,
            notes: '',
            createdAt: new Date().toISOString()
          };
          batch.id = await dbAdd('cocBatches', batch);
          setDirty(false);  // batch is saved — clear dirty so navigate() doesn't prompt discard
          m.close();
          toast('COC Batch created');
          resolve(batch);
        }}, 'Save & Create'),
        el('button', { class: 'btn', onclick: () => { m.close(); resolve(null); }}, 'Cancel')
      ])
    ]);
  });
}

// ----- Screen: Project Hub -----
async function screenProjectHub(projectId) {
  clearApp();
  const proj = await dbGet('projects', projectId);
  $app().appendChild(header({ title: proj.projectName, breadcrumb: proj.projectNumber || 'Project', onEdit: () => navigate(screenEditProject, projectId), editLabel: 'Edit Project' }));
  const content = el('div', { class: 'content' });

  // ---- Locations section ----
  const locations = await dbGetAllByIndex('locations', 'projectId', projectId);
  locations.sort((a, b) => a.id - b.id);

  let locsOpen = true;
  const locsBody = el('div', { class: 'hub-section-body' });
  const locsToggle = el('button', { class: 'hub-toggle', onclick: () => {
    locsOpen = !locsOpen;
    locsBody.style.display = locsOpen ? '' : 'none';
    locsToggle.textContent = locsOpen ? '▾' : '▸';
  }}, '▾');

  const locsHeader = el('div', { class: 'hub-section-header' }, [
    el('h3', {}, `Locations (${locations.length})`),
    locsToggle,
    el('button', { class: 'btn btn-small hub-add', onclick: async () => {
      const newLoc = await createNewLocation(projectId);
      state.currentLocationId = newLoc.id;
      navigate(screenLocations, projectId);
    }}, '+ Add')
  ]);

  for (const loc of locations) {
    const row = el('div', { class: 'hub-list-item', onclick: () => {
      state.currentLocationId = loc.id;
      navigate(screenLocations, projectId);
    }}, [
      el('div', { class: 'hub-item-main' }, [
        el('span', { class: 'hub-item-id' }, loc.locationId || '(new)'),
        el('span', { class: 'hub-item-name' }, loc.siteName || '')
      ]),
      el('span', { class: 'hub-item-arrow' }, '›')
    ]);
    locsBody.appendChild(row);
  }

  if (locations.length === 0) {
    locsBody.appendChild(el('p', { class: 'hub-empty' }, 'No locations yet. Tap + Add to create one.'));
  }

  content.appendChild(el('div', { class: 'hub-section' }, [locsHeader, locsBody]));

  // ---- COC Batches section ----
  const batches = await dbGetAllByIndex('cocBatches', 'projectId', projectId);
  batches.sort((a, b) => b.id - a.id); // newest first

  let cocsOpen = true;
  const cocsBody = el('div', { class: 'hub-section-body' });
  const cocsToggle = el('button', { class: 'hub-toggle', onclick: () => {
    cocsOpen = !cocsOpen;
    cocsBody.style.display = cocsOpen ? '' : 'none';
    cocsToggle.textContent = cocsOpen ? '▾' : '▸';
  }}, '▾');

  const cocsHeader = el('div', { class: 'hub-section-header' }, [
    el('h3', {}, `COC Batches (${batches.length})`),
    cocsToggle,
    el('button', { class: 'btn btn-small hub-add', onclick: async () => {
      await createAndEditCocBatch(projectId);
    }}, '+ New')
  ]);

  for (const b of batches) {
    const sentBadge = b.sent ? el('span', { class: 'badge badge-sent' }, 'SENT') : null;
    const roleBadge = el('span', { class: `badge badge-${b.labRole === 'Primary' ? 'primary' : 'secondary'}` }, b.labRole);
    const row = el('div', { class: 'hub-list-item', onclick: () => navigate(screenCocBatch, b.id) }, [
      el('div', { class: 'hub-item-main' }, [
        el('div', { style: 'display:flex; gap:6px; align-items:center; flex-wrap:wrap' }, [
          el('span', { class: 'hub-item-id' }, b.batchName),
          roleBadge,
          ...(sentBadge ? [sentBadge] : [])
        ]),
        el('span', { class: 'hub-item-name' }, b.dispatchDate + (b.laboratory ? ' · ' + b.laboratory : ''))
      ]),
      el('span', { class: 'hub-item-arrow' }, '›')
    ]);
    cocsBody.appendChild(row);
  }

  if (batches.length === 0) {
    cocsBody.appendChild(el('p', { class: 'hub-empty' }, 'No COC batches yet. Tap + New to create one.'));
  }

  content.appendChild(el('div', { class: 'hub-section' }, [cocsHeader, cocsBody]));

  // ---- Daily Field Notes section ----
  const noteDays = await dbGetAllByIndex('fieldNoteDays', 'projectId', projectId);
  noteDays.sort((a, b) => (b.date || '').localeCompare(a.date || '')); // newest first

  let notesOpen = true;
  const notesBody = el('div', { class: 'hub-section-body' });
  const notesToggle = el('button', { class: 'hub-toggle', onclick: () => {
    notesOpen = !notesOpen;
    notesBody.style.display = notesOpen ? '' : 'none';
    notesToggle.textContent = notesOpen ? '▾' : '▸';
  }}, '▾');

  const notesHeader = el('div', { class: 'hub-section-header' }, [
    el('h3', {}, `Daily Field Notes (${noteDays.length})`),
    notesToggle,
    el('button', { class: 'btn btn-small hub-add', onclick: async () => {
      await createAndEditFieldNoteDay(projectId);
    }}, '+ New')
  ]);

  for (const nd of noteDays) {
    const row = el('div', { class: 'hub-list-item', onclick: () => navigate(screenFieldNoteDay, nd.id) }, [
      el('div', { class: 'hub-item-main' }, [
        el('span', { class: 'hub-item-id' }, nd.date || '(no date)'),
        el('span', { class: 'hub-item-name' }, nd.person || '')
      ]),
      el('span', { class: 'hub-item-arrow' }, '›')
    ]);
    notesBody.appendChild(row);
  }

  if (noteDays.length === 0) {
    notesBody.appendChild(el('p', { class: 'hub-empty' }, 'No daily notes yet. Tap + New to create one.'));
  }

  content.appendChild(el('div', { class: 'hub-section' }, [notesHeader, notesBody]));
  $app().appendChild(content);
}

// ----- Screen: COC Batch Detail -----
async function screenCocBatch(batchId) {
  clearApp();
  const b    = await dbGet('cocBatches', batchId);
  const proj = await dbGet('projects', b.projectId);
  const readOnly = b.sent;

  $app().appendChild(header({ title: 'COC Batch', breadcrumb: proj.projectName, subtitle: b.batchName }));
  const content = el('div', { class: 'content' });

  // Sent banner
  if (readOnly) {
    content.appendChild(el('div', { class: 'sent-banner', style: 'display:flex; align-items:center; gap:12px' }, [
      el('span', { style: 'flex:1' }, '✓ This batch has been marked as SENT and is locked.'),
      el('button', { class: 'btn btn-small', style: 'white-space:nowrap', onclick: async () => {
        if (await confirmDialog('Unlock this batch to allow editing? You can re-send it afterwards.', 'Unlock Batch', 'Unlock', 'Cancel')) {
          b.sent = false;
          b.updatedAt = new Date().toISOString();
          await dbPut('cocBatches', b);
          setDirty(false);
          toast('Batch unlocked');
          navigate(screenCocBatch, batchId);
        }
      }}, 'Unlock')
    ]));
  }

  // Delete button
  if (!readOnly) {
    content.appendChild(el('div', { class: 'row', style: 'justify-content:flex-end' }, [
      el('button', { class: 'btn btn-danger btn-small', onclick: async () => {
        if (await confirmDialog(`Delete batch "${b.batchName}"? This cannot be undone.`, 'Delete COC Batch')) {
          await dbDelete('cocBatches', batchId);
          setDirty(false); toast('Batch deleted'); navBack();
        }
      }}, 'Delete Batch')
    ]));
  }

  // Dispatch fields
  const dispDateI = el('input', { type: 'date', id: 'coc-date', value: b.dispatchDate || '', disabled: readOnly });
  dispDateI.addEventListener('change', () => {
    setDirty();
    refreshBatchName();
  });

  const labI = textInput('coc-lab', b.laboratory || '');
  labI.addEventListener('input', refreshBatchName);
  if (readOnly) labI.setAttribute('disabled', true);

  const roleI = document.createElement('select');
  roleI.id = 'coc-role';
  if (readOnly) roleI.disabled = true;
  for (const r of COC_LAB_ROLES) {
    const o = document.createElement('option');
    o.value = r; o.textContent = r;
    if (r === b.labRole) o.selected = true;
    roleI.appendChild(o);
  }
  roleI.addEventListener('change', () => setDirty());

  const nameDisplay = el('div', { style: 'font-weight:600; color:#8BC34A; font-size:14px; padding:4px 0 8px' }, b.batchName || '');
  function refreshBatchName() {
    const nm = makeCocBatchName(proj.projectNumber, dispDateI.value, labI.value.trim());
    nameDisplay.textContent = nm;
    setDirty();
  }

  content.appendChild(nameDisplay);
  content.appendChild(formRow('Dispatch Date:', dispDateI));
  content.appendChild(formRow('Laboratory:', labI));
  content.appendChild(el('div', { class: 'form-field' }, [
    el('label', {}, 'Lab Role:'), roleI
  ]));

  const verI = textInput('coc-version', b.cocVersion ?? '1'); if (readOnly) verI.disabled = true;
  content.appendChild(formRow('COC Version:', verI));

  // Contact info
  content.appendChild(el('div', { class: 'settings-section', style: 'margin-top:12px' }, [
    el('h3', {}, 'Dispatch Contact')
  ]));
  const { nameI: compI, addressI: addrI, rows: companyRows } = cocCompanyFields('coc', b.dispatchCompanyName, b.dispatchCompanyAddress);
  if (readOnly) { compI.disabled = true; addrI.disabled = true; }
  companyRows.forEach(r => content.appendChild(r));
  // Batches made before v0.6.6 have no company details. Filling them is the user's choice, and only
  // blank fields are filled.
  const company = cocCompanyDefaults(await getSettings());
  if (!readOnly && ((!compI.value.trim() && company.name) || (!addrI.value.trim() && company.address))) {
    const fillRow = el('div', { style: 'padding:8px 0' }, [
      el('button', { class: 'btn btn-small', onclick: () => {
        if (!compI.value.trim()) compI.value = company.name;
        if (!addrI.value.trim()) addrI.value = company.address;
        setDirty();
        fillRow.remove();
      }}, 'Fill company details from defaults')
    ]);
    content.appendChild(fillRow);
  }
  const cnameI  = textInput('coc-cname',  b.dispatchContactName  || ''); if (readOnly) cnameI.disabled  = true;
  const cphoneI = textInput('coc-cphone', b.dispatchContactPhone || ''); if (readOnly) cphoneI.disabled = true;
  const cemailI = textInput('coc-cemail', b.dispatchContactEmail || ''); if (readOnly) cemailI.disabled = true;
  content.appendChild(formRow('Contact Name:',  cnameI));
  content.appendChild(formRow('Contact Phone:', cphoneI));
  content.appendChild(formRow('Contact Email:', cemailI));

  content.appendChild(el('div', { class: 'settings-section', style: 'margin-top:12px' }, [
    el('h3', {}, 'Lab Results Email')
  ]));
  const em1I = textInput('coc-em1', b.resultsEmail1 || ''); if (readOnly) em1I.disabled = true;
  const em2I = textInput('coc-em2', b.resultsEmail2 || ''); if (readOnly) em2I.disabled = true;
  content.appendChild(formRow('Results Email 1:', em1I));
  content.appendChild(formRow('Results Email 2:', em2I));

  content.appendChild(el('div', { class: 'form-field vertical' }, [
    el('label', {}, 'Notes:'),
    textArea('coc-notes', b.notes || '')
  ]));

  // Field COC. Edits are saved first so the printed form matches the batch.
  content.appendChild(el('div', { style: 'text-align:center; padding:12px 0' }, [
    el('button', { class: 'btn btn-primary', onclick: async () => {
      if (!readOnly && state.dirty) { await saveCocBatch(b, proj); setDirty(false); }
      await exportFieldCoc(batchId);
    }}, 'Export Field COC (PDF)'),
    el('div', { class: 'text-small', style: 'margin-top:6px' }, 'Printable sample list to go with the samples. Does not include the analysis.')
  ]));

  // Mark as Sent button
  if (!readOnly) {
    content.appendChild(el('div', { style: 'text-align:center; padding:12px 0' }, [
      el('button', { class: 'btn', style: 'background:#E0594E; color:#fff', onclick: async () => {
        if (await confirmDialog('Mark this batch as SENT? This will lock it — no new samples can be added.', 'Mark as Sent', 'Mark as Sent', 'Cancel')) {
          await saveCocBatch(b, proj);
          b.sent = true;
          await dbPut('cocBatches', b);
          setDirty(false);
          toast('Batch marked as Sent');
          navigate(screenCocBatch, batchId);
        }
      }}, '✓ Mark as Sent')
    ]));
  }

  // Save bar (hidden if sent)
  if (!readOnly) {
    content.appendChild(saveBar(async () => {
      await saveCocBatch(b, proj);
    }));
  }

  // Assigned samples list
  content.appendChild(el('div', { class: 'settings-section', style: 'margin-top:20px' }, [
    el('h3', {}, 'Samples in this Batch')
  ]));
  const sampList = el('div', { class: 'coc-sample-list' });
  const samplesInBatch = await getAllSamplesForBatch(batchId);
  if (samplesInBatch.length === 0) {
    sampList.appendChild(el('p', { class: 'hub-empty' }, 'No samples assigned yet.'));
  } else {
    // Column header
    sampList.appendChild(el('div', { class: 'coc-sample-header' }, [
      el('span', {}, 'Sample ID'),
      el('span', {}, 'Location'),
      el('span', {}, 'Date / Time'),
      el('span', {}, 'Matrix'),
      el('span', {}, 'Containers')
    ]));
    for (const s of samplesInBatch) {
      const containers = containerText(s.containers, s.containerQty) || '—';
      sampList.appendChild(el('div', { class: 'coc-sample-row coc-sample-row--cols' }, [
        el('span', { class: 'coc-col-id' }, s.sampleId || '—'),
        el('span', { class: 'coc-col' }, s._locCode || '—'),
        el('span', { class: 'coc-col' }, s.dateTime || '—'),
        el('span', { class: 'coc-col' }, s._matrix),
        el('span', { class: 'coc-col coc-col--containers' }, containers)
      ]));
    }
  }
  content.appendChild(sampList);

  // QC Samples section
  content.appendChild(el('div', { class: 'settings-section', style: 'margin-top:20px' }, [
    el('h3', {}, 'Field QC Samples')
  ]));

  if (!readOnly) {
    const qcBtnRow = el('div', { style: 'display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px' }, [
      el('button', { class: 'btn btn-small', onclick: () => createAndEditCocQcSample(batchId, 'RINSE') }, '+ Equipment Rinse'),
      el('button', { class: 'btn btn-small', onclick: () => createAndEditCocQcSample(batchId, 'TB')    }, '+ Trip Blank'),
      el('button', { class: 'btn btn-small', onclick: () => createAndEditCocQcSample(batchId, 'TS')    }, '+ Trip Spike')
    ]);
    content.appendChild(qcBtnRow);
  }

  const qcSamples = await dbGetAllByIndex('cocQcSamples', 'cocBatchId', batchId);
  const qcList = el('div', { class: 'coc-sample-list' });
  if (qcSamples.length === 0) {
    qcList.appendChild(el('p', { class: 'hub-empty' }, 'No QC samples yet.'));
  } else {
    for (const q of qcSamples) {
      qcList.appendChild(el('div', { class: 'hub-list-item', onclick: () => navigate(screenCocQcSample, q.id) }, [
        el('div', { class: 'hub-item-main' }, [
          el('span', { class: 'hub-item-id' }, q.sampleId || '—'),
          el('span', { class: 'hub-item-name' }, COC_QC_LABELS[q.sampleType] || q.sampleType)
        ]),
        el('span', { class: 'hub-item-arrow' }, '›')
      ]));
    }
  }
  content.appendChild(qcList);
  $app().appendChild(content);

  async function saveCocBatch(b, proj) {
    b.dispatchDate        = dispDateI.value;
    b.laboratory          = labI.value.trim();
    b.labRole             = roleI.value;
    b.batchName           = makeCocBatchName(proj.projectNumber, b.dispatchDate, b.laboratory);
    b.cocVersion          = verI.value.trim();
    b.dispatchCompanyName    = compI.value.trim();
    b.dispatchCompanyAddress = addrI.value.trim();
    b.dispatchContactName  = getVal('coc-cname');
    b.dispatchContactPhone = getVal('coc-cphone');
    b.dispatchContactEmail = getVal('coc-cemail');
    b.resultsEmail1        = getVal('coc-em1');
    b.resultsEmail2        = getVal('coc-em2');
    b.notes                = getVal('coc-notes');
    b.updatedAt            = new Date().toISOString();
    await dbPut('cocBatches', b);
  }
}

// ----- Screen: COC QC Sample -----
async function screenCocQcSample(qcId) {
  clearApp();
  const q = await dbGet('cocQcSamples', qcId);
  const b = await dbGet('cocBatches', q.cocBatchId);
  const p = await dbGet('projects', b.projectId);

  $app().appendChild(header({
    title: COC_QC_LABELS[q.sampleType] || q.sampleType,
    breadcrumb: b.batchName,
    subtitle: q.sampleId || ''
  }));
  const content = el('div', { class: 'content' });

  content.appendChild(el('div', { class: 'row', style: 'justify-content:flex-end' }, [
    el('button', { class: 'btn btn-danger btn-small', onclick: async () => {
      if (await confirmDialog(`Delete ${q.sampleId || 'this QC sample'}?`, 'Delete')) {
        await dbDelete('cocQcSamples', qcId);
        setDirty(false); toast('QC sample deleted'); navBack();
      }
    }}, 'Delete')
  ]));

  const idI = textInput('qc-id', q.sampleId || '');
  content.appendChild(el('div', { class: 'form-field' }, [
    el('label', {}, 'Sample ID:'),
    idI
  ]));

  content.appendChild(formRow('Sample Type:', el('span', { style: 'padding:8px 4px; font-weight:600' }, COC_QC_LABELS[q.sampleType] + ' (' + q.sampleType + ')')));

  content.appendChild(formRow('Sample Matrix:', selectInput('qc-matrix', ['', ...SAMPLE_MATRIX], qcMatrix(q))));

  const dtI = textInput('qc-dt', q.dateTime || '');
  content.appendChild(el('div', { class: 'form-field' }, [
    el('label', {}, 'Date / Time:'),
    el('div', { class: 'field-group' }, [
      dtI, el('button', { class: 'btn btn-small', onclick: () => { dtI.value = nowStr(); setDirty(); }}, 'Now')
    ])
  ]));

  const containerBg = containerQtyGroup('qc-containers', q.containers, q.containerQty);
  content.appendChild(el('div', { class: 'form-field vertical' }, [
    el('label', {}, 'Containers:'),
    containerBg
  ]));

  content.appendChild(el('div', { class: 'form-field vertical' }, [
    el('label', {}, 'Notes:'),
    textArea('qc-notes', q.notes || '')
  ]));

  content.appendChild(saveBar(async () => {
    q.sampleId  = idI.value.trim() || q.sampleId;
    q.dateTime  = dtI.value;
    q.containers = containerBg.values;
    q.containerQty = containerBg.quantities;
    q.sampleMatrix = getVal('qc-matrix');
    q.notes     = getVal('qc-notes');
    q.updatedAt = new Date().toISOString();
    await dbPut('cocQcSamples', q);
  }));

  $app().appendChild(content);
}

// ----- Create helpers -----
async function createAndEditCocBatch(projectId) {
  const batch = await quickCreateCocBatch(projectId);
  if (batch) navigate(screenCocBatch, batch.id);
}

async function createAndEditCocQcSample(batchId, sampleType) {
  const b = await dbGet('cocBatches', batchId);
  const p = await dbGet('projects', b.projectId);
  // Auto-generate QC sample ID: e.g. RINSE-01
  const existing = await dbGetAllByIndex('cocQcSamples', 'cocBatchId', batchId);
  const prefix   = sampleType;
  const allIds   = existing.filter(s => s.sampleType === sampleType).map(s => s.sampleId);
  const sampleId = nextAutoId(prefix + '-', allIds);
  const obj = {
    cocBatchId: batchId,
    sampleId,
    sampleType,
    sampleMatrix: qcMatrix({ sampleType }),
    dateTime: nowStr(),
    containers: [],
    notes: '',
    createdAt: new Date().toISOString()
  };
  obj.id = await dbAdd('cocQcSamples', obj);
  navigate(screenCocQcSample, obj.id);
}

// ===== Screen: Surface Water Parameters List =====
// Groundwater readings are listed on their purge event instead (purge.js).
async function screenWaterParams(locationId, day) {
  clearApp();
  const loc  = await dbGet('locations', locationId);
  const proj = await dbGet('projects', loc.projectId);
  $app().appendChild(header({ title: 'Surface water parameters', breadcrumb: loc.locationId || 'Location' }));
  const content = el('div', { class: 'content' });

  // Load readings sorted oldest → newest
  const all = (await dbGetAllByIndex('waterParams', 'locationId', locationId)).filter(w => !isGwReading(w));
  sortByDateTime(all);

  // Weather and sampler for one sampling day (records.js). Opens on today unless a day is given.
  const panel = await swConditionsPanel(locationId, all, day || todayIso(), (d) => {
    const top = state.screenStack[state.screenStack.length - 1];
    if (top?.fn === screenWaterParams) top.args = [locationId, d];   // so Back returns to the same day
    screenWaterParams(locationId, d);
  });
  const saveThen = panel.saveThen;
  content.appendChild(panel.node);

  // Add New button
  content.appendChild(el('div', { style: 'text-align:right; margin-bottom:12px' }, [
    el('button', { class: 'btn btn-primary', onclick: () => saveThen(() => createAndEditWaterParam(locationId)) }, '+ Add Reading')
  ]));

  if (all.length === 0) {
    content.appendChild(el('p', { class: 'hub-empty' }, 'No readings yet. Tap + Add Reading to start.'));
  } else {
    content.appendChild(buildWaterTable(all, { onOpen: (id) => saveThen(() => navigate(screenWaterParamEdit, id)) }));
    content.appendChild(waterLimitsNote());
    content.appendChild(el('button', { class: 'btn btn-small', onclick: () => saveThen(async () => {
      if (await chooseReadingsToMove(all, WATER_GW, locationId)) screenWaterParams(locationId, day);
    }) }, 'Not surface water? Move readings…'));
  }

  content.appendChild(collectSampleBlock(() => saveThen(() => createAndEditGwSample(locationId))));
  content.appendChild(saveBar(panel.save));
  $app().appendChild(content);
}

// Scrollable table of readings, sorted oldest to newest. totals (from purgeTotals) adds the
// running total column used for groundwater.
function buildWaterTable(all, { onOpen, totals = null }) {
  const wrap = el('div', { class: 'wp-table-wrap' });
  const tbl  = el('table', { class: 'wp-table' + (totals ? ' wp-table-gw' : '') });
  const thead = el('thead', {}, [
    el('tr', {}, [
      el('th', {}, 'Date / Time'),
      el('th', {}, 'Vol (L)'),
      totals ? el('th', {}, 'Total (L)') : null,
      el('th', {}, 'Depth (m)'),
      el('th', {}, 'mBTOC'),
      el('th', {}, 'Abstraction'),
      el('th', {}, 'pH'),
      el('th', {}, 'EC'),
      el('th', {}, 'Redox (mV)'),
      el('th', {}, 'Temp (°C)'),
      el('th', {}, 'DO'),
      el('th', {}, 'Odour'),
      el('th', {}, 'Sheen'),
      el('th', {}, 'Colour'),
      el('th', {}, 'Turbidity'),
      el('th', {}, '')
    ])
  ]);
  tbl.appendChild(thead);
  const tbody = el('tbody', {});
  for (const wp of all) {
    const ecStr = wp.ec != null ? `${wp.ec} ${wp.ecUnits || 'μS/cm'}` : '—';
    const doStr = wp.dissolvedOxygen != null ? `${wp.dissolvedOxygen} ${wp.doUnits || 'ppm'}` : '—';
    const tr = el('tr', { class: 'wp-row', onclick: () => onOpen(wp.id) }, [
      el('td', {}, wp.dateTime || '—'),
      el('td', {}, wp.volumeRemoved ?? '—'),
      totals ? el('td', { class: 'wp-total', 'data-total': totals.byId.get(wp.id) }, String(totals.byId.get(wp.id))) : null,
      el('td', {}, wp.waterDepth ?? '—'),
      el('td', {}, wp.waterDepthMBTOC ?? '—'),
      el('td', {}, wp.abstractionMethod || '—'),
      el('td', {}, wp.pH ?? '—'),
      el('td', {}, ecStr),
      el('td', {}, wp.redox ?? '—'),
      el('td', {}, wp.temperature ?? '—'),
      el('td', {}, doStr),
      el('td', {}, wp.odour || '—'),
      el('td', {}, wp.sheen || '—'),
      el('td', {}, wp.colour || '—'),
      el('td', {}, wp.turbidity || '—'),
      el('td', {}, el('span', { class: 'hub-item-arrow' }, '›'))
    ]);
    tbody.appendChild(tr);
  }
  tbl.appendChild(tbody);

  // Variance between the last two readings of each parameter
  const v = (key) => {
    const r = waterVariance(all, key);
    return el('td', { class: 'wp-var ' + (r ? (r.ok ? 'wp-var-ok' : 'wp-var-bad') : 'wp-var-na') }, r ? r.text : '—');
  };
  tbl.appendChild(el('tfoot', {}, [el('tr', {}, [
    el('th', { colspan: totals ? '6' : '5' }, 'Variance (last two readings)'),
    v('pH'), v('ec'), v('redox'), v('temperature'), v('dissolvedOxygen'),
    el('td', { colspan: '5' }, '')
  ])]));
  wrap.appendChild(tbl);
  return wrap;
}
function waterLimitsNote() {
  return el('p', { class: 'text-small' },
    'Limits: ' + Object.values(WP_VARIANCE_LIMITS).map(l => l.label).join(', ') + '. Green = within limit, red = outside. Only readings from the same day are compared.');
}
function collectSampleBlock(onCollect) {
  return el('div', { style: 'margin-top:24px; border-top:1px solid #ddd; padding-top:16px' }, [
    el('p', { style: 'font-size:13px; color:#666; margin:0 0 10px' }, 'Ready to collect a water sample from this location?'),
    el('button', { class: 'btn btn-primary', onclick: onCollect }, '💧 Collect Sample')
  ]);
}

// Variance between the last two readings that recorded this parameter. readings must be sorted
// oldest to newest. Returns null (shown as a dash) if there are not two comparable readings:
// only one value, the two were taken on different days, or DO is in ppm for one and % for the other.
function waterVariance(readings, key) {
  const rule = WP_VARIANCE_LIMITS[key];
  const [prev, last] = readings.filter(r => r[key] != null).slice(-2);
  if (!prev || !last) return null;
  if (new Date(recordTime(prev)).toDateString() !== new Date(recordTime(last)).toDateString()) return null;
  if (key === 'dissolvedOxygen' && (prev.doUnits || 'ppm') !== (last.doUnits || 'ppm')) return null;
  const value = (r) => key === 'ec' && r.ecUnits === 'mS/cm' ? r.ec * 1000 : r[key];
  const a = value(prev), b = value(last);
  let diff = b - a;
  if (rule.mode === 'pct') {
    if (a === 0) { if (b !== 0) return null; }
    else diff = diff / Math.abs(a) * 100;
  }
  const ok = Math.abs(diff) <= rule.limit + 1e-9;   // tolerance for floating point only
  // Show enough decimals that a value just over the limit does not read as equal to it
  let dp = rule.dp ?? 2;
  while (!ok && dp < 6 && +Math.abs(diff).toFixed(dp) <= rule.limit) dp++;
  const size = Math.abs(diff).toFixed(dp);
  const sign = +size === 0 ? '' : (diff > 0 ? '+' : '−');
  return { ok, diff, text: sign + size + rule.unit };
}

// ----- Screen: Water Parameter Edit -----
async function screenWaterParamEdit(wpId) {
  clearApp();
  const wp  = await dbGet('waterParams', wpId);
  const loc = await dbGet('locations', wp.locationId);
  const isGw = isGwReading(wp);
  const purge = isGw ? await dbGet('gwPurges', wp.purgeId) : null;
  $app().appendChild(header({ title: isGw ? 'Groundwater Purging' : 'Surface water parameters', breadcrumb: loc.locationId || 'Location',
    subtitle: purge ? `Purge event ${purgeLabel(purge)} · water parameters` : '' }));
  const content = el('div', { class: 'content' });

  // Delete button
  content.appendChild(el('div', { class: 'row', style: 'justify-content:flex-end; margin-bottom:4px' }, [
    el('button', { class: 'btn btn-danger btn-small', onclick: async () => {
      if (await confirmDialog('Delete this water parameter reading?', 'Delete')) {
        await dbDelete('waterParams', wpId);
        setDirty(false); toast('Reading deleted'); navBack();
      }
    }}, 'Delete')
  ]));

  // Date / Time — with Now + H±/M± buttons
  const dtCtrl = buildDateTimeControl('wp-dt', wp.dateTime || '');
  content.appendChild(el('div', { class: 'form-field' }, [
    el('label', {}, 'Date / Time:'),
    dtCtrl
  ]));

  // Volume removed
  content.appendChild(formRow(isGw ? 'Volume Since Last Reading (L):' : 'Volume Removed (L):', depthInputWithButtons('wp-vol', wp.volumeRemoved ?? '', { metres: false })));

  // Water depth (m)
  content.appendChild(formRow('Water Depth (m):', depthInputWithButtons('wp-wd', wp.waterDepth ?? '')));

  // Water depth mBTOC
  content.appendChild(formRow('Water Depth (mBTOC):', depthInputWithButtons('wp-wdmbtoc', wp.waterDepthMBTOC ?? '')));

  // Abstraction method. Groundwater offers the purge methods; a value saved before v0.6.4 stays listed.
  const abstrOptions = isGw ? [...new Set(['', ...PURGE_METHODS, 'Surge block', wp.abstractionMethod || ''])] : WP_ABSTRACTION;
  const abstrBg = buttonGroup('wp-abstraction', abstrOptions, wp.abstractionMethod || '');
  content.appendChild(el('div', { class: 'form-field vertical lith-bg-row' }, [
    el('label', {}, 'Abstraction Method:'), abstrBg
  ]));

  // pH
  content.appendChild(formRow('pH:', el('input', { id: 'wp-ph', type: 'number', step: '0.01', inputmode: 'decimal', value: wp.pH ?? '', oninput: () => setDirty() })));

  // EC with units
  const ecI = el('input', { id: 'wp-ec', type: 'number', step: '0.1', inputmode: 'decimal', value: wp.ec ?? '', style: 'flex:1', oninput: () => setDirty() });
  const ecUnitsI = buildInlineSelect('wp-ec-units', WP_EC_UNITS, wp.ecUnits || 'μS/cm');
  content.appendChild(el('div', { class: 'form-field' }, [
    el('label', {}, 'Electrical Conductivity:'),
    el('div', { class: 'field-group' }, [ecI, ecUnitsI])
  ]));

  // Redox — negatives allowed. Android number keypads may have no minus key, so ± flips the sign.
  const redoxI = el('input', { id: 'wp-redox', type: 'number', step: 'any', value: wp.redox ?? '', oninput: () => setDirty() });
  content.appendChild(el('div', { class: 'form-field' }, [
    el('label', {}, 'Redox (mV):'),
    el('div', { class: 'field-group' }, [redoxI, el('button', { class: 'btn btn-small sign-btn', type: 'button', title: 'Change sign', onclick: () => {
      const v = parseFloat(redoxI.value);
      if (!Number.isFinite(v)) { toast('Enter the number first, then tap ±'); return; }
      redoxI.value = v === 0 ? '0' : String(-v);
      setDirty();
    }}, '±')])
  ]));

  // Temperature
  content.appendChild(formRow('Temperature (°C):', el('input', { id: 'wp-temp', type: 'number', step: '0.1', inputmode: 'decimal', value: wp.temperature ?? '', oninput: () => setDirty() })));

  // Dissolved Oxygen with units
  const doI = el('input', { id: 'wp-do', type: 'number', step: '0.01', inputmode: 'decimal', value: wp.dissolvedOxygen ?? '', style: 'flex:1', oninput: () => setDirty() });
  const doUnitsI = buildInlineSelect('wp-do-units', WP_DO_UNITS, wp.doUnits || 'ppm');
  content.appendChild(el('div', { class: 'form-field' }, [
    el('label', {}, 'Dissolved Oxygen:'),
    el('div', { class: 'field-group' }, [doI, doUnitsI])
  ]));

  // Odour — button group
  const odourBg = buttonGroup('wp-odour', WP_ODOUR, wp.odour || '');
  content.appendChild(el('div', { class: 'form-field vertical lith-bg-row' }, [
    el('label', {}, 'Odour:'), odourBg
  ]));

  // Sheen
  const sheenBg = buttonGroup('wp-sheen', WP_SHEEN, wp.sheen || 'No');
  content.appendChild(el('div', { class: 'form-field vertical lith-bg-row' }, [
    el('label', {}, 'Sheen:'), sheenBg
  ]));

  // Colour description
  const colourBg = buttonGroup('wp-colour', WP_COLOUR, wp.colour || '');
  content.appendChild(el('div', { class: 'form-field vertical lith-bg-row' }, [
    el('label', {}, 'Colour:'), colourBg
  ]));

  // Turbidity
  const turbBg = buttonGroup('wp-turb', WP_TURBIDITY, wp.turbidity || '');
  content.appendChild(el('div', { class: 'form-field vertical lith-bg-row' }, [
    el('label', {}, 'Turbidity:'), turbBg
  ]));

  // Notes
  content.appendChild(el('div', { class: 'form-field vertical' }, [
    el('label', {}, 'Notes:'),
    textArea('wp-notes', wp.notes || '')
  ]));

  content.appendChild(saveBar(async () => {
    wp.dateTime          = dtCtrl.value;
    wp.volumeRemoved     = numVal('wp-vol');
    wp.waterDepth        = numVal('wp-wd');
    wp.waterDepthMBTOC   = numVal('wp-wdmbtoc');
    wp.abstractionMethod = abstrBg.dataset.value || '';
    wp.pH                = numVal('wp-ph');
    wp.ec                = numVal('wp-ec');
    wp.ecUnits           = getVal('wp-ec-units') || 'μS/cm';
    wp.redox             = numVal('wp-redox');
    wp.temperature       = numVal('wp-temp');
    wp.dissolvedOxygen   = numVal('wp-do');
    wp.doUnits           = getVal('wp-do-units') || 'ppm';
    wp.odour             = odourBg.dataset.value  || '';
    wp.sheen             = sheenBg.dataset.value  || 'No';
    wp.colour            = colourBg.dataset.value || '';
    wp.turbidity         = turbBg.dataset.value   || '';
    wp.notes             = getVal('wp-notes');
    wp.updatedAt         = new Date().toISOString();
    await dbPut('waterParams', wp);
  }));

  $app().appendChild(content);
}

// Inline unit selector (compact select styled inline with an input)
function buildInlineSelect(id, options, value) {
  const sel = document.createElement('select');
  sel.id = id;
  sel.style.cssText = 'border:none; border-bottom:1px solid #ccc; padding:8px 2px; font-size:14px; background:transparent; color:#444; margin-left:6px;';
  sel.addEventListener('change', () => setDirty());
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o; opt.textContent = o;
    if (o === value) opt.selected = true;
    sel.appendChild(opt);
  }
  return sel;
}

// Create a new water parameter reading and open it
// extra sets the water type and purge event for groundwater
async function createAndEditWaterParam(locationId, extra = {}) {
  const wp = {
    locationId,
    waterType: WATER_SW,
    dateTime: nowStr(),
    volumeRemoved: null,
    waterDepth: null,
    waterDepthMBTOC: null,
    abstractionMethod: '',
    pH: null,
    ec: null,     ecUnits: 'μS/cm',
    redox: null,
    temperature: null,
    dissolvedOxygen: null, doUnits: 'ppm',
    odour: '',
    sheen: 'No',
    colour: '',
    turbidity: '',
    notes: '',
    createdAt: new Date().toISOString(),
    ...extra
  };
  wp.id = await dbAdd('waterParams', wp);
  navigate(screenWaterParamEdit, wp.id);
}

// ===== Screen: Daily Field Note Day =====
async function screenFieldNoteDay(dayId) {
  clearApp();
  const nd   = await dbGet('fieldNoteDays', dayId);
  const proj = await dbGet('projects', nd.projectId);

  $app().appendChild(header({ title: 'Daily Field Notes', breadcrumb: proj.projectName || proj.projectNumber }));
  const content = el('div', { class: 'content' });

  // Delete button
  content.appendChild(el('div', { class: 'row', style: 'justify-content:flex-end; margin-bottom:4px' }, [
    el('button', { class: 'btn btn-danger btn-small', onclick: async () => {
      if (await confirmDialog('Delete this Daily Field Note and all its entries?', 'Delete')) {
        const entries = await dbGetAllByIndex('fieldNoteEntries', 'fieldNoteDayId', dayId);
        for (const e of entries) await dbDelete('fieldNoteEntries', e.id);
        await dbDelete('fieldNoteDays', dayId);
        setDirty(false); toast('Deleted'); navBack();
      }
    }}, 'Delete')
  ]));

  // Date field
  const dateI = el('input', { type: 'date', id: 'fnd-date', value: nd.date || '', oninput: () => setDirty() });
  content.appendChild(formRow('Date:', dateI));

  // Person field
  content.appendChild(await personRow('Person:', 'fnd-person', nd.person));

  content.appendChild(saveBar(async () => {
    nd.date   = dateI.value;
    nd.person = getVal('fnd-person');
    nd.updatedAt = new Date().toISOString();
    await dbPut('fieldNoteDays', nd);
  }));

  // ---- Entries table ----
  content.appendChild(el('div', { class: 'settings-section', style: 'margin-top:20px' }, [
    el('h3', {}, 'Notes')
  ]));

  const tableWrap = el('div', { class: 'fnd-table-wrap' });
  content.appendChild(tableWrap);

  async function rebuildTable() {
    tableWrap.innerHTML = '';
    const entries = await dbGetAllByIndex('fieldNoteEntries', 'fieldNoteDayId', dayId);
    entries.sort((a, b) => (a.time || '').localeCompare(b.time || ''));

    const tbl   = el('table', { class: 'fnd-table' });
    const thead = el('thead', {}, [
      el('tr', {}, [
        el('th', { style: 'width:100px' }, 'Time'),
        el('th', {}, 'Notes'),
        el('th', { style: 'width:36px' }, '')
      ])
    ]);
    tbl.appendChild(thead);
    const tbody = el('tbody', {});

    for (const entry of entries) {
      tbody.appendChild(makeEntryRow(entry, rebuildTable));
    }

    // Blank add-row at bottom
    const addRow = el('tr', { class: 'fnd-add-row' });
    const addTd = el('td', { colspan: '3', style: 'text-align:center; padding:10px' }, [
      el('button', { class: 'btn btn-small', onclick: async () => {
        await createFieldNoteEntry(dayId);
        await rebuildTable();
      }}, '+ Add Entry')
    ]);
    addRow.appendChild(addTd);
    tbody.appendChild(addRow);
    tbl.appendChild(tbody);
    tableWrap.appendChild(tbl);
  }

  await rebuildTable();
  $app().appendChild(content);
}

function makeEntryRow(entry, rebuildFn) {
  const tr = el('tr', { class: 'fnd-row' });

  // Time cell — editable, auto-saves on blur
  const timeInput = el('input', {
    type: 'text',
    class: 'fnd-time-input',
    value: entry.time || '',
    placeholder: 'HH:MM'
  });
  timeInput.addEventListener('blur', async () => {
    entry.time = timeInput.value.trim();
    entry.updatedAt = new Date().toISOString();
    await dbPut('fieldNoteEntries', entry);
  });

  // Notes cell — textarea, auto-saves on blur
  const notesInput = el('textarea', { class: 'fnd-notes-input', rows: '2', placeholder: 'Enter notes...' });
  notesInput.value = entry.notes || '';
  notesInput.addEventListener('blur', async () => {
    entry.notes = notesInput.value;
    entry.updatedAt = new Date().toISOString();
    await dbPut('fieldNoteEntries', entry);
  });
  // Grow on input
  notesInput.addEventListener('input', () => {
    notesInput.style.height = 'auto';
    notesInput.style.height = notesInput.scrollHeight + 'px';
  });

  // Delete button
  const delBtn = el('button', { class: 'btn-icon', style: 'color:#E0594E', onclick: async () => {
    await dbDelete('fieldNoteEntries', entry.id);
    await rebuildFn();
  }}, '×');

  const timeTd  = el('td', {}, [timeInput]);
  const notesTd = el('td', {}, [notesInput]);
  const delTd   = el('td', { style: 'text-align:center; vertical-align:top; padding-top:8px' }, [delBtn]);

  tr.appendChild(timeTd);
  tr.appendChild(notesTd);
  tr.appendChild(delTd);
  return tr;
}

// Create a new entry with current time
async function createFieldNoteEntry(dayId) {
  const now  = new Date();
  const time = now.getHours().toString().padStart(2, '0') + ':' + now.getMinutes().toString().padStart(2, '0');
  const entry = {
    fieldNoteDayId: dayId,
    time,
    notes: '',
    createdAt: now.toISOString()
  };
  entry.id = await dbAdd('fieldNoteEntries', entry);
  return entry;
}

// Create a new day record and navigate to it
async function createAndEditFieldNoteDay(projectId) {
  const settings = await getSettings();
  const today = todayIso();
  const nd = {
    projectId,
    date: today,
    person: settings.userName || '',
    createdAt: new Date().toISOString()
  };
  nd.id = await dbAdd('fieldNoteDays', nd);
  // Pre-create one entry so the user lands on a ready-to-use table
  await createFieldNoteEntry(nd.id);
  navigate(screenFieldNoteDay, nd.id);
}
