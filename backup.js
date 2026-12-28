// ===== LocDat backup, restore, guarded delete, storage persistence, recovery =====
// Added v0.5.6.
//
// - A backup is one .zip: manifest.json + data.json (+ photos/ when included).
// - Saving uses the File System Access "save as" picker where the browser has it
//   (Chrome for Android 132+), so the user can choose a folder. Otherwise, and as the
//   second option, it is a normal download. The Web Share API is deliberately NOT used:
//   .zip is not on the list of file types browsers accept for sharing.
// - Restore is atomic: everything is read and checked first, then written in a single
//   database transaction. If anything fails, the existing data is left untouched.
'use strict';

const BACKUP_FORMAT = 1;   // bump if the backup file structure changes

// ---------------------------------------------------------------------------
// Persistent storage
// ---------------------------------------------------------------------------

const storageState = { checked: false, persisted: null, usage: null, quota: null, allowBanner: false };

async function initStoragePersistence() {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      storageState.persisted = (await navigator.storage.persisted()) || (await navigator.storage.persist());
    }
  } catch (err) {
    console.warn('storage.persist failed', err);
    storageState.persisted = null;
  }
  storageState.checked = true;
  renderStorageBanner();
}

async function refreshStorageEstimate() {
  try {
    if (navigator.storage && typeof navigator.storage.estimate === 'function') {
      const est = await navigator.storage.estimate();
      storageState.usage = est.usage ?? null;
      storageState.quota = est.quota ?? null;
    }
  } catch (err) { /* non-fatal */ }
}

function bytesText(n) {
  if (n == null || isNaN(n)) return '—';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0, v = Number(n);
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}

// The banner sits outside #app so clearApp() cannot remove it. It is only allowed once
// the user is past the login screen, because its button opens the backup screen.
function setBannerAllowed(allowed) {
  storageState.allowBanner = allowed;
  renderStorageBanner();
}

function renderStorageBanner() {
  const existing = document.getElementById('storage-banner');
  if (existing) existing.remove();
  if (storageState.allowBanner && storageState.checked && storageState.persisted !== true) {
    document.body.appendChild(el('div', { id: 'storage-banner', class: 'storage-banner' }, [
      el('span', { style: 'flex:1' }, '⚠ This device may delete your data — export at the end of every day.'),
      el('button', { class: 'storage-banner-btn', onclick: () => navigate(screenBackup) }, 'Back up')
    ]));
  }
  sizeStorageBanner();
}

// Pushes page content and the sticky header down by the banner's actual height.
function sizeStorageBanner() {
  const bar = document.getElementById('storage-banner');
  document.documentElement.style.setProperty('--banner-h', (bar ? bar.offsetHeight : 0) + 'px');
}
window.addEventListener('resize', sizeStorageBanner);

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

// Confirmation that requires an exact string to be typed (not case-sensitive).
function typedConfirmDialog(message, requiredText, title = 'Confirm', confirmLabel = 'Delete') {
  return new Promise((resolve) => {
    const norm = (v) => String(v).trim().toLowerCase();
    const input = el('input', {
      type: 'text', id: 'typed-confirm', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
      style: 'width:100%;padding:10px;font-size:16px;margin-top:6px;box-sizing:border-box'
    });
    const okBtn = el('button', { class: 'btn btn-danger', onclick: () => {
      if (norm(input.value) !== norm(requiredText)) return;
      m.close(); resolve(true);
    }}, confirmLabel);
    const refresh = () => {
      const match = norm(input.value) === norm(requiredText);
      okBtn.disabled = !match;
      okBtn.style.opacity = match ? '1' : '0.45';
    };
    input.addEventListener('input', refresh);
    refresh();
    const m = modal([
      el('h3', {}, title),
      el('p', {}, message),
      el('p', { style: 'margin:10px 0 0 0;font-size:14px' }, ['Type ', el('strong', {}, String(requiredText)), ' to confirm:']),
      input,
      el('div', { class: 'modal-actions' }, [
        el('button', { class: 'btn', onclick: () => { m.close(); resolve(false); } }, 'Cancel'),
        okBtn
      ])
    ], () => resolve(false));
    setTimeout(() => input.focus(), 50);
  });
}

// Progress box that cannot be dismissed by tapping outside it.
function progressDialog(title) {
  const status = el('p', {}, 'Starting…');
  const overlay = el('div', { class: 'modal-overlay' }, [el('div', { class: 'modal' }, [el('h3', {}, title), status])]);
  $modals().appendChild(overlay);
  return { set: (t) => { status.textContent = t; }, close: () => overlay.remove() };
}

// ---------------------------------------------------------------------------
// Building a backup
// ---------------------------------------------------------------------------

// Reads every store in one transaction so the backup is a consistent snapshot.
// Any read failure rejects: a backup must never silently omit data.
function readAllStores() {
  return new Promise((resolve, reject) => {
    const stores = Array.from(_db.objectStoreNames);
    const out = {};
    if (stores.length === 0) { resolve(out); return; }
    const t = _db.transaction(stores, 'readonly');
    for (const s of stores) {
      const r = t.objectStore(s).getAll();
      r.onsuccess = () => { out[s] = r.result || []; };
    }
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Database read was aborted'));
  });
}

async function buildBackupZip(includePhotos, onProgress = () => {}) {
  if (typeof JSZip === 'undefined') {
    throw new Error('Zip library not loaded. Connect to the internet once and reload the app.');
  }
  onProgress('Reading data…');
  const data = await readAllStores();
  const photos = data.photos || [];
  delete data.photos;

  const counts = {};
  for (const [store, rows] of Object.entries(data)) counts[store] = rows.length;

  const zip = new JSZip();
  let unreadablePhotos = 0;
  if (includePhotos) {
    data.photos = [];
    for (const p of photos) {
      const { blob, ...meta } = p;
      if (!blob || !blob.size) { unreadablePhotos++; continue; }
      const path = `photos/${p.id}__${String(p.filename || 'photo.jpeg').replace(/[\\/]/g, '-')}`;
      zip.file(path, blob, { compression: 'STORE' });   // JPEG does not compress further
      data.photos.push({ ...meta, mime: blob.type || 'image/jpeg', size: blob.size, path });
    }
  }

  const manifest = {
    app: 'LocDat',
    backupFormat: BACKUP_FORMAT,
    appVersion: APP_VERSION,
    dbVersion: _db.version,
    createdAt: new Date().toISOString(),
    includesPhotos: !!includePhotos,
    photoCount: includePhotos ? data.photos.length : 0,
    photosOmitted: includePhotos ? 0 : photos.length,
    unreadablePhotos,
    counts,
    projects: (data.projects || []).map(p => ({ id: p.id, projectNumber: p.projectNumber, projectName: p.projectName }))
  };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file('data.json', JSON.stringify(data));

  const blob = await zip.generateAsync(
    { type: 'blob', mimeType: 'application/zip', compression: 'DEFLATE', compressionOptions: { level: 6 } },
    (meta) => onProgress(`Packaging… ${Math.round(meta.percent)}%`)
  );
  return { blob, manifest, filename: `LocDat_Backup_${dateStamp()}${includePhotos ? '_full' : '_data'}.zip` };
}

// ---------------------------------------------------------------------------
// Saving the file
// ---------------------------------------------------------------------------

function canPickFolder() { return typeof window.showSaveFilePicker === 'function'; }

// Must be called directly from a tap. Returns 'saved' or 'cancelled'; throws on failure.
async function saveWithPicker(blob, filename) {
  let handle;
  try {
    handle = await window.showSaveFilePicker({
      suggestedName: filename,
      types: [{ description: 'LocDat backup', accept: { 'application/zip': ['.zip'] } }]
    });
  } catch (err) {
    if (err && err.name === 'AbortError') return 'cancelled';
    throw err;
  }
  const w = await handle.createWritable();
  await w.write(blob);
  await w.close();
  const written = await handle.getFile();
  if (written.size !== blob.size) {
    throw new Error(`The saved file is incomplete (${bytesText(written.size)} of ${bytesText(blob.size)}).`);
  }
  return 'saved';
}

let _backupSavedThisSession = false;

async function runBackup(includePhotos) {
  const prog = progressDialog(includePhotos ? 'Full Backup' : 'Backup Data');
  let result;
  try {
    result = await buildBackupZip(includePhotos, prog.set);
  } catch (err) {
    prog.close();
    console.error(err);
    await alertDialog('Backup failed. No file was created.\n\n' + (err.message || err), 'Backup error');
    return false;
  }
  prog.close();

  const { blob, filename, manifest } = result;
  const c = manifest.counts;
  const nSamples = ['soilBoreSamples', 'soilSamples', 'gwSamples', 'svSamples', 'otherSamples']
    .reduce((n, k) => n + (c[k] || 0), 0);
  const lines = [
    `${manifest.projects.length} project(s), ${c.locations || 0} location(s)`,
    `${c.soilBoreholes || 0} bore(s), ${nSamples} sample(s)`,
    manifest.includesPhotos ? `${manifest.photoCount} photo(s)` : `Photos NOT included (${manifest.photosOmitted} on this device)`
  ];
  if (manifest.unreadablePhotos) lines.push(`WARNING: ${manifest.unreadablePhotos} photo(s) could not be read and are not in this backup`);

  return new Promise((resolve) => {
    const finish = (ok, msg) => {
      if (ok) _backupSavedThisSession = true;
      m.close();
      if (msg) toast(msg, 3000);
      resolve(ok);
    };
    const m = modal([
      el('h3', {}, 'Backup ready — not saved yet'),
      el('p', { style: 'font-size:13px' }, `${filename} (${bytesText(blob.size)})`),
      el('ul', { style: 'font-size:14px;margin:8px 0 0 18px;padding:0' }, lines.map(t => el('li', {}, t))),
      el('div', { class: 'modal-actions', style: 'flex-wrap:wrap' }, [
        el('button', { class: 'btn', onclick: () => finish(false) }, 'Cancel'),
        el('button', { class: canPickFolder() ? 'btn' : 'btn btn-primary', onclick: () => {
          triggerDownload(blob, filename);
          finish(true, 'Sent to Downloads — check it has arrived');
        }}, 'Save to Downloads'),
        canPickFolder() ? el('button', { class: 'btn btn-primary', onclick: async () => {
          try {
            if (await saveWithPicker(blob, filename) === 'saved') finish(true, 'Backup saved');
          } catch (err) {
            console.error(err);
            await alertDialog('Could not save there: ' + (err.message || err) + '\n\nUse "Save to Downloads" instead.', 'Not saved');
          }
        }}, 'Choose folder…') : null
      ])
    ], () => resolve(false));
  });
}

// ---------------------------------------------------------------------------
// Guarded delete
// ---------------------------------------------------------------------------

// typed ID (optional) -> full backup to Downloads -> final confirm -> delete.
// Photos are included because the delete removes them too. If the backup cannot be
// built, the delete does not happen. Resolves true only if the delete ran.
async function guardedDelete({ title, message, requiredText, run }) {
  const ok = requiredText
    ? await typedConfirmDialog(message, requiredText, title, 'Continue')
    : await confirmDialog(message, title, 'Continue', 'Cancel');
  if (!ok) return false;

  const prog = progressDialog('Backing up before delete');
  let name;
  try {
    const b = await buildBackupZip(true, prog.set);
    name = b.filename.replace('_full.zip', '_predelete.zip');
    triggerDownload(b.blob, name);
  } catch (err) {
    prog.close();
    console.error('Pre-delete backup failed', err);
    await alertDialog('A safety backup could not be created, so nothing has been deleted.\n\n' + (err.message || err), 'Delete cancelled');
    return false;
  }
  prog.close();

  // The browser does not report whether a download finished, so ask.
  const sure = await confirmDialog(
    `A backup has been sent to Downloads:\n${name}\n\nCheck that the download finished before you delete.`,
    title, 'Delete now', 'Cancel');
  if (!sure) return false;
  await run();
  return true;
}

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------

function pickBackupFile() {
  return new Promise((resolve) => {
    const input = el('input', { type: 'file', id: 'restore-file', accept: '.zip,application/zip', style: 'display:none' });
    const done = (f) => { input.remove(); resolve(f); };
    input.addEventListener('change', () => done((input.files && input.files[0]) || null));
    input.addEventListener('cancel', () => done(null));
    document.body.appendChild(input);
    input.click();
  });
}

// Reads and checks the whole backup. Throws if anything is missing or inconsistent.
async function readBackupFile(file, onProgress = () => {}) {
  if (typeof JSZip === 'undefined') throw new Error('Zip library not loaded. Connect to the internet once and reload the app.');
  const zip = await JSZip.loadAsync(file);
  const mf = zip.file('manifest.json'), df = zip.file('data.json');
  if (!mf || !df) throw new Error('This is not a LocDat backup file.');
  const manifest = JSON.parse(await mf.async('string'));
  if (manifest.app !== 'LocDat') throw new Error('This is not a LocDat backup file.');
  if (manifest.backupFormat > BACKUP_FORMAT || manifest.dbVersion > _db.version) {
    throw new Error('This backup was made by a newer version of LocDat. Update the app before restoring.');
  }
  const data = JSON.parse(await df.async('string'));
  const known = Array.from(_db.objectStoreNames);
  for (const [store, n] of Object.entries(manifest.counts)) {
    if (!known.includes(store)) throw new Error(`Unknown data type in backup: ${store}`);
    if (!Array.isArray(data[store]) || data[store].length !== n) throw new Error(`The backup is incomplete (${store}).`);
  }
  const photos = [];
  if (manifest.includesPhotos) {
    if (!Array.isArray(data.photos) || data.photos.length !== manifest.photoCount) throw new Error('The backup is incomplete (photos).');
    for (const row of data.photos) {
      const { path, mime, size, ...meta } = row;
      const entry = zip.file(path);
      if (!entry) throw new Error(`Photo missing from backup: ${meta.filename}`);
      const buf = await entry.async('arraybuffer');
      if (buf.byteLength !== size) throw new Error(`Photo damaged in backup: ${meta.filename}`);
      photos.push({ ...meta, blob: new Blob([buf], { type: mime }) });
      onProgress(`Checking photos… (${photos.length}/${data.photos.length})`);
    }
  }
  data.photos = photos;
  return { manifest, data };
}

// Replaces every store in ONE transaction: it all commits, or nothing changes.
function replaceAllData(data) {
  return new Promise((resolve, reject) => {
    const stores = Array.from(_db.objectStoreNames);
    const t = _db.transaction(stores, 'readwrite');
    let cause = null;
    t.oncomplete = () => resolve();
    t.onabort = () => reject(cause || t.error || new Error('Restore was aborted'));
    try {
      for (const s of stores) {
        const os = t.objectStore(s);
        os.clear();
        for (const row of (data[s] || [])) os.put(row);
      }
    } catch (err) {
      cause = err;
      t.abort();
    }
  });
}

async function runRestore() {
  const file = await pickBackupFile();
  if (!file) return;

  let prog = progressDialog('Checking backup');
  let manifest, data;
  try {
    ({ manifest, data } = await readBackupFile(file, prog.set));
  } catch (err) {
    prog.close();
    console.error(err);
    await alertDialog('Nothing on this device has been changed.\n\n' + (err.message || err), 'Cannot restore this file');
    return;
  }
  prog.close();

  const projList = manifest.projects.map(p => `• ${p.projectNumber} — ${p.projectName}`).join('\n') || '(none)';
  const proceed = await typedConfirmDialog(
    'This REPLACES everything on this device, including settings, with the backup. It does not merge.\n\n' +
    `Backup taken: ${new Date(manifest.createdAt).toLocaleString('en-AU')} (v${manifest.appVersion})\n${projList}\n\n` +
    (manifest.includesPhotos
      ? `Includes ${manifest.photoCount} photo(s).`
      : 'Contains NO photos. Photos now on this device will be removed.'),
    'RESTORE', 'Restore from backup', 'Continue');
  if (!proceed) return;

  const current = await readAllStores();
  if (current.projects.length || current.photos.length) {
    prog = progressDialog('Backing up current data first');
    let msg, title;
    try {
      const pre = await buildBackupZip(true, prog.set);
      const name = pre.filename.replace('_full.zip', '_prerestore.zip');
      triggerDownload(pre.blob, name);
      title = 'Restore from backup';
      msg = `This device's current data has been sent to Downloads:\n${name}\n\nCheck that the download finished before you continue.`;
    } catch (err) {
      console.error(err);
      title = 'Safety backup failed';
      msg = 'The current data could NOT be backed up. If you restore now it will be lost permanently.\n\n' + (err.message || err);
    }
    prog.close();
    if (!await confirmDialog(msg, title, 'Restore now', 'Cancel')) return;
  }

  prog = progressDialog('Restoring');
  prog.set('Writing data…');
  try {
    await replaceAllData(data);
  } catch (err) {
    prog.close();
    console.error(err);
    await alertDialog('The restore did not complete. Your existing data has not been changed.\n\n' + (err.message || err), 'Restore failed');
    return;
  }
  prog.close();
  state.dirty = false;
  await alertDialog('Restore complete. LocDat will now reload.', 'Restore');
  location.reload();
}

// ---------------------------------------------------------------------------
// Screen: Backup / Restore
// ---------------------------------------------------------------------------

async function screenBackup() {
  await refreshStorageEstimate();
  clearApp();
  $app().appendChild(header({ title: 'Backup / Restore' }));
  const small = (t) => el('p', { class: 'text-small', style: 'margin:0 0 16px 0' }, t);
  const wide = 'width:100%;margin-bottom:6px';
  const persistText = storageState.persisted === true
    ? '✅ Protected: the browser has agreed not to clear LocDat data automatically.'
    : '⚠ Not protected: this device may delete LocDat data if storage runs low.';

  $app().appendChild(el('div', { class: 'content' }, [
    el('div', { class: 'settings-section' }, [
      el('h3', {}, 'Device storage'),
      el('div', { style: 'font-size:14px;line-height:1.5' }, persistText),
      el('div', { style: 'font-size:14px;line-height:1.5' }, `Used: ${bytesText(storageState.usage)} of ${bytesText(storageState.quota)}`)
    ]),
    el('div', { class: 'settings-section' }, [
      el('h3', {}, 'Create a backup'),
      el('button', { class: 'btn btn-primary', style: wide, onclick: () => runBackup(false) }, 'Backup Data'),
      small('Everything except photos. Quick enough to run several times a day.'),
      el('button', { class: 'btn btn-primary', style: wide, onclick: () => runBackup(true) }, 'Full Backup (data + photos)'),
      small('Run at the end of each field day. Backup files are not encrypted.')
    ]),
    el('div', { class: 'settings-section' }, [
      el('h3', {}, 'Restore'),
      small('Replaces everything on this device with a backup file. Current data is backed up to Downloads first.'),
      el('button', { class: 'btn btn-danger', style: wide, onclick: () => runRestore() }, 'Restore from Backup File')
    ])
  ]));
}

// ---------------------------------------------------------------------------
// Recovery screen (startup failure)
// ---------------------------------------------------------------------------

// Opens whatever database version exists, without upgrading or creating one.
function openDBForRecovery() {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME);
    let isNew = false;
    req.onupgradeneeded = () => { isNew = true; req.transaction.abort(); };
    req.onsuccess = () => { _db = req.result; resolve(_db); };
    req.onerror = () => reject(isNew ? new Error('No LocDat data was found on this device.') : req.error);
  });
}

function showRecoveryScreen(err) {
  setBannerAllowed(false);
  const newer = err && err.name === 'VersionError';
  const backup = async (withPhotos) => {
    try { await openDBForRecovery(); }
    catch (e) { await alertDialog('The data could not be opened: ' + (e.message || e), 'Backup'); return; }
    await runBackup(withPhotos);
  };
  const erase = async () => {
    const ok = await typedConfirmDialog(
      'This permanently deletes ALL LocDat projects, samples and photos on this device. It cannot be undone.\n\n' +
      (_backupSavedThisSession ? 'Check that your backup file is saved and opens before you continue.'
                               : 'NO BACKUP HAS BEEN SAVED from this screen. Cancel and save one first.'),
      'ERASE', 'Erase all data', 'Erase everything');
    if (!ok) return;
    if (_db) { _db.close(); _db = null; }
    const r = indexedDB.deleteDatabase(DB_NAME);
    r.onsuccess = () => location.reload();
    r.onerror = () => alertDialog('The data could not be erased.', 'Erase');
    r.onblocked = () => alertDialog('Close every other LocDat window, then try again.', 'Erase');
  };
  const wide = 'width:100%;margin:6px 0';
  // Same gate as the app itself: no backup button on a device that is logged out.
  const loggedIn = !!getAuthData();

  document.body.innerHTML = '';
  document.body.appendChild(el('div', { id: 'app' }, [el('div', { class: 'content', style: 'max-width:640px' }, [
    el('h2', { style: 'color:#E0594E' }, 'LocDat could not start'),
    el('p', {}, newer
      ? 'The data on this device was saved by a newer version of LocDat. Your data has not been changed. Connect to the internet and tap Try again to load the current version.'
      : 'Your data has not been changed. Try again first. If that does not work, save a backup and contact your administrator.'),
    el('p', { class: 'text-small' }, 'Error: ' + ((err && err.message) || err)),
    el('p', { class: 'text-small' }, 'Do not clear browsing data or uninstall LocDat. Either will delete your field data.'),
    ...(loggedIn ? [
      el('button', { class: 'btn btn-primary', style: wide, onclick: () => backup(true) }, 'Download backup (data + photos)'),
      el('button', { class: 'btn', style: wide, onclick: () => backup(false) }, 'Download backup (data only)')
    ] : []),
    el('button', { class: 'btn', style: wide, onclick: () => location.reload() }, 'Try again'),
    el('details', { style: 'margin-top:32px' }, [
      el('summary', { style: 'color:#666;font-size:14px' }, 'Last resort'),
      el('p', { class: 'text-small' }, 'Only if a backup is safely saved and your administrator has told you to.'),
      el('button', { class: 'btn btn-danger', style: wide, onclick: erase }, 'Erase all LocDat data on this device')
    ])
  ])]));
  document.body.appendChild(el('div', { id: 'modal-root' }));
}
