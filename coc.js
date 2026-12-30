// ===== LocDat Field COC export (v0.6.3, dispatch company added v0.6.6) =====
// A printable A4 chain of custody listing every sample in one COC batch. It goes in the esky with
// the samples. It does not list the laboratory analysis, which is requested separately by email.
// Built on the device with jsPDF, so it works offline. Text and logo helpers are in borelog.js.
//
// Rules this file must keep:
//  - Every sample in the batch is printed, in full. Long text wraps; nothing is cut off.
//  - Nothing is guessed. Details not recorded are left blank to be handwritten, and the user is
//    told about them before the PDF is made.

const FC = {
  left: 12, width: 186, bandTop: 8, bandH: 19, bottom: 277,
  font: 8.5, line: 3.6, rowMin: 6.4, footH: 34
};
const FC_COMMENT = 'Analysis request to be emailed.';

// ----- Data -----
async function loadCocData(batchId) {
  const batch = await dbGet('cocBatches', batchId);
  const byId = (a, b) => (a.id || '').localeCompare(b.id || '', undefined, { numeric: true });
  const row = (r, matrix) => ({ id: (r.sampleId || '').trim(), dateTime: r.dateTime || '', matrix, containers: r.containers || [], qty: r.containerQty, type: r.sampleType });
  const field = (await getAllSamplesForBatch(batchId)).map(s => row(s, s._matrix)).sort(byId);
  const qc = (await dbGetAllByIndex('cocQcSamples', 'cocBatchId', batchId)).map(q => row(q, qcMatrix(q))).sort(byId);
  return { batch, proj: await dbGet('projects', batch.projectId), samples: [...field, ...qc] };
}

// Date only. Anything that is not a normal LocDat date/time prints exactly as it was typed.
function cocSampleDate(text) {
  const d = parseDateTimeText(text);
  return d ? todayStr(d) : text;
}

// Things to fix, or to write on the printed form. Shown before the PDF is made.
function cocChecks({ batch, proj, samples }) {
  const out = [];
  const list = (label, rows) => { if (rows.length) out.push(`${label}: ${rows.map(s => s.id || '(no ID)').join(', ')}`); };
  const seen = new Map();
  for (const s of samples) if (s.id) seen.set(s.id.toLowerCase(), (seen.get(s.id.toLowerCase()) || 0) + 1);
  const repeated = [...new Set(samples.filter(s => seen.get(s.id.toLowerCase()) > 1).map(s => s.id))];
  const marks = (t) => (t.match(/\?/g) || []).length;

  const missing = [['project number', proj.projectNumber], ['dispatch date', batch.dispatchDate], ['laboratory', batch.laboratory],
    ['dispatch company name', batch.dispatchCompanyName], ['dispatch company address', batch.dispatchCompanyAddress],
    ['contact name', batch.dispatchContactName], ['contact phone', batch.dispatchContactPhone], ['contact email', batch.dispatchContactEmail],
    ['results email', batch.resultsEmail1 || batch.resultsEmail2]].filter(([, v]) => !String(v || '').trim()).map(([k]) => k);
  if (missing.length) out.push(`Batch details not entered: ${missing.join(', ')}`);
  const noId = samples.filter(s => !s.id).length;
  if (noId) out.push(`Samples with no ID: ${noId}`);
  if (repeated.length) out.push(`Same ID used more than once: ${repeated.join(', ')}`);
  list('ID has characters that print as "?"', samples.filter(s => marks(pdfText(s.id)) > marks(s.id)));
  // A duplicate starts in its parent's batch, which for an inter-lab duplicate is the wrong lab.
  if (batch.labRole === 'Primary') list('Inter-lab duplicate in a Primary lab batch', samples.filter(s => s.type === 'Interlab_D'));
  list('No sample date', samples.filter(s => !s.dateTime.trim()));
  list('No matrix', samples.filter(s => !s.matrix));
  list('No containers (total left blank)', samples.filter(s => !s.containers.length));
  list('Saved before container quantities were added, counted as 1 of each', samples.filter(s => s.containers.length && !s.qty));
  return out;
}

// ----- PDF -----
function buildCocPdf({ batch, proj, samples }, logo, exportedAt) {
  const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const L = FC.left, W = FC.width, R = L + W, PAD = 1.8;
  const BLACK = [25, 25, 25], GREY = [90, 90, 90];
  const font = (bold, size = FC.font) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); };
  const colour = (c) => doc.setTextColor(...c);
  const wrap = (text, w, bold = false) => { font(bold); const t = pdfText(text); return t ? doc.splitTextToSize(t, w) : []; };
  const lines = (arr, x, y, bold = false) => { font(bold); colour(BLACK); arr.forEach((t, i) => doc.text(t, x, y + i * FC.line)); };
  const frame = (w = 0.2) => { doc.setDrawColor(90, 90, 90); doc.setLineWidth(w); };
  const heightOf = (n, min) => Math.max(min, n * FC.line + 2.8);

  const [y4, m4, d4] = (batch.dispatchDate || '').split('-');
  const sent = d4 ? `${d4}/${m4}/${y4}` : (batch.dispatchDate || '');

  function band() {
    doc.setFillColor(242, 242, 242); doc.rect(L, FC.bandTop, W, FC.bandH, 'F');   // the logo's own background colour
    font(true, 17); colour(BLACK); doc.text('Chain of Custody Form', L + 4, FC.bandTop + 9);
    let size = 10;   // the batch name must fit beside the logo
    const name = `Field COC: ${pdfText(batch.batchName)}`;
    for (font(true, size); size > 5 && doc.getTextWidth(name) > 134; size -= 0.5) font(true, size - 0.5);
    doc.text(name, L + 4, FC.bandTop + 15.5);
    const w = 40, h = w * logo.height / logo.width;
    doc.addImage(logo.data, 'PNG', R - w - 1, FC.bandTop + (FC.bandH - h) / 2, w, h, 'logo', 'FAST');
    doc.setDrawColor(139, 195, 74); doc.setLineWidth(0.7);
    doc.line(L, FC.bandTop + FC.bandH, R, FC.bandTop + FC.bandH);
  }

  // Rows of [label, value, label, value, minimum height]. Returns the y below the block.
  function details(rows, y) {
    const half = W / 2, labelW = 35, valueW = half - labelW - PAD;
    const top = y;
    for (const [l1, v1, l2, v2, min] of rows) {
      const a = wrap(v1, valueW), b = wrap(v2, valueW, true);
      const h = heightOf(Math.max(a.length, b.length), min);
      font(false, 7.5); colour(GREY);
      doc.text(l1, L + PAD, y + 4.4); doc.text(l2, L + half + PAD, y + 4.4);
      lines(a, L + labelW, y + 4.4); lines(b, L + half + labelW, y + 4.4, true);
      frame(); doc.line(L, y + h, R, y + h);
      y += h;
    }
    frame(0.35); doc.rect(L, top, W, y - top); doc.line(L + half, top, L + half, y);
    return y;
  }

  const cols = [['Sample Field ID', 62], ['Sample Date', 28], ['Matrix', 26], ['Containers', 70]];
  let cx = L;
  const colX = cols.map(([, w]) => { const x = cx; cx += w; return x; });

  // Starts a page and returns the y of the first sample row.
  function startPage(first) {
    if (!first) doc.addPage();
    band();
    const top = FC.bandTop + FC.bandH + 3;
    let y = details(first ? [
      ['COC version', batch.cocVersion ?? '1', 'Project No.', proj.projectNumber, 6.6],
      ['Laboratory', batch.laboratory, 'Date samples sent', sent, 6.6],
      ['Dispatch company', batch.dispatchCompanyName, 'Dispatch address', batch.dispatchCompanyAddress, 10],
      ['Contact name', batch.dispatchContactName, 'COC completed by', '', 9],
      ['Contact email', batch.dispatchContactEmail, 'Dispatch signature', '', 13],
      ['Contact phone', batch.dispatchContactPhone, 'Dispatch signed date', '', 9]
    ] : [
      ['COC version', batch.cocVersion ?? '1', 'Project No.', proj.projectNumber, 6.6],
      ['Laboratory', batch.laboratory, 'Date samples sent', sent, 6.6]
    ], top) + 3;
    doc.setFillColor(224, 224, 224); frame(0.35); doc.rect(L, y, W, 6.4, 'FD');
    font(true); colour(BLACK);
    cols.forEach(([t, w], i) => {
      doc.text(t, colX[i] + w / 2, y + 4.3, { align: 'center' });
      if (i) doc.line(colX[i], y, colX[i], y + 6.4);
    });
    return y + 6.4;
  }

  const rows = samples.map(s => {
    const cells = [s.id, cocSampleDate(s.dateTime), s.matrix, containerText(s.containers, s.qty)]
      .map((t, i) => wrap(t, cols[i][1] - 2 * PAD, i === 0));
    return { cells, h: heightOf(Math.max(...cells.map(c => c.length)), FC.rowMin) };
  });

  // ----- Results to, comments and lab receipt: last page only -----
  const emails = [];
  for (const e of [batch.resultsEmail1, batch.resultsEmail2, batch.dispatchContactEmail]) {
    const t = pdfText(e);
    if (t && !emails.some(x => x.toLowerCase() === t.toLowerCase())) emails.push(t);
  }
  const footCols = [82, 46, 58];
  const emailLines = emails.flatMap(e => wrap(e, footCols[0] - 2 * PAD));
  const footH = Math.max(FC.footH, 9.5 + emailLines.length * FC.line);
  const totalH = 7.5;
  const lastBottom = FC.bottom - footH - 3 - totalH;   // rows must end above this on the last page

  let y = startPage(true);
  rows.forEach((r, i) => {
    // New page when this row does not fit, or when it is the last row and the footer would not.
    const isLast = i === rows.length - 1;
    if (y + r.h > (isLast ? lastBottom : FC.bottom)) y = startPage(false);
    frame();
    doc.rect(L, y, W, r.h);
    r.cells.forEach((c, k) => { if (k) doc.line(colX[k], y, colX[k], y + r.h); lines(c, colX[k] + PAD, y + 4.3, k === 0); });
    y += r.h;
  });

  const complete = samples.every(s => s.containers.length);
  const count = samples.reduce((n, s) => n + containerCount(s.containers, s.qty), 0);
  frame(0.35); doc.rect(L, y, W, totalH);
  font(true, 9); colour(BLACK);
  doc.text(`TOTAL SAMPLES: ${samples.length}`, L + PAD, y + 5);
  doc.text(`TOTAL CONTAINERS: ${complete ? count : ''}`, colX[3] + PAD, y + 5);

  const fy = FC.bottom - footH;
  const f1 = L + footCols[0], f2 = f1 + footCols[1];
  frame(0.35); doc.rect(L, fy, W, footH); doc.line(f1, fy, f1, FC.bottom); doc.line(f2, fy, f2, FC.bottom);
  font(true); colour(BLACK);
  doc.text('Results to', L + PAD, fy + 4.6);
  doc.text('Comments', f1 + PAD, fy + 4.6);
  doc.text('Lab Sample Receipt', f2 + PAD, fy + 4.6);
  lines(emailLines, L + PAD, fy + 10);
  lines(wrap(FC_COMMENT, footCols[1] - 2 * PAD, true), f1 + PAD, fy + 10, true);
  frame();
  const ry = fy + 6.8, rh = (FC.bottom - ry) * 0.6;
  doc.line(f2, ry, R, ry); doc.line(f2, ry + rh, R, ry + rh);
  font(false, 7.5); colour(GREY);
  doc.text('Signature:', f2 + PAD, ry + 4); doc.text('Signed date:', f2 + PAD, ry + rh + 4);

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    font(false, 7); colour([110, 110, 110]);
    doc.text(`Exported ${exportedAt} from LocDat v${APP_VERSION}`, L, 283);
    font(true, 8); colour(BLACK);
    doc.text(`Page ${i} of ${pages}`, R, 283, { align: 'right' });
  }
  doc.setProperties({ title: `Field COC ${pdfText(batch.batchName)}`, subject: pdfText(proj.projectNumber), creator: `LocDat v${APP_VERSION}` });
  return doc.output('blob');
}

// ----- Export (from the COC Batch screen) -----
async function exportFieldCoc(batchId) {
  try {
    if (!window.jspdf?.jsPDF) throw new Error('PDF library not loaded. Connect to the internet once and reload the app.');
    const data = await loadCocData(batchId);
    if (data.samples.length === 0) {
      await alertDialog('There are no samples in this batch, so there is nothing to export.', 'Export Field COC');
      return;
    }
    const checks = cocChecks(data);
    if (checks.length && !await confirmDialog(
      `Check these before printing. Blank details can be handwritten on the form.\n\n${checks.map(c => '• ' + c).join('\n\n')}`,
      'Export Field COC', 'Export anyway', 'Go back')) return;
    const blob = buildCocPdf(data, await loadPdfLogo(), nowStr());
    const filename = `${safeFileName(data.batch.batchName) || 'LocDat'}_Field_COC.pdf`;
    triggerDownload(blob, filename);
    toast(`Exported ${filename}`, 3000);
  } catch (err) {
    console.error(err);
    await alertDialog('No file was created. ' + (err.message || err), 'Export error');
  }
}
