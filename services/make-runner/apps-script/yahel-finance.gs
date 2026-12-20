/**
 * Yahel Finance – Drive + Master sheet hook for the make-runner invoice collector.
 *
 * Runs as ygo.direct@gmail.com (the owner of the "Yahel Finance" Drive archive). make-runner calls it with a
 * shared secret; the script saves the original invoice file into the existing folder tree and appends rows to
 * the "Yahel Finance – Master" sheet. It also lets the collector READ ygo.direct's own mailbox (search + attachments),
 * so that box needs no app password. It never sends, labels or deletes mail, and never shares, overwrites or deletes
 * files. The only files it moves/renames are ones it saved itself, when a document waiting for review is decided
 * later by the owner's rules (refile).
 *
 * Setup (once): script.google.com → New project → paste this file → run makeKey once (approve the permissions) →
 *   copy the key from the execution log into Railway as INVOICES_HOOK_KEY.
 * Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone → copy the /exec URL into Railway
 * as INVOICES_HOOK_URL. ("Anyone" is needed because a server calls it; every request without the key is refused.)
 */
var ROOT_ID = '1Thv87jGjqpkJbi7Sv0zw8vFrvweKkEiX';
var SHEET_NAME = 'Yahel Finance – Master';
var T = { ALL: 'כלל המסמכים', REVIEW: 'מסמכים לבירור', LOG: 'לוג הרצות', PROGRESS: 'התקדמות איסוף היסטורי' };
var REVIEW_COLS = ['מזהה', 'סטטוס', 'סיבה', 'תיבת מקור', 'נושא המייל', 'שולח', 'תאריך המייל', 'קישור למייל', 'קובץ', 'קישור Drive', 'ספק', 'מספר מסמך', 'סה"כ', 'מטבע', 'תאריך איסוף'];
var LOG_COLS = ['זמן', 'סוג', 'מצב', 'מיילים שנבדקו', 'מסמכים חדשים', 'כפולים', 'לבירור', 'דולגו', 'שגיאות', 'קריאות AI', 'עלות משוערת $', 'משך (שניות)', 'הערות'];
var PROGRESS_COLS = ['תיבה', 'סטטוס', 'מיילים שנבדקו', 'מסמכים שנמצאו', 'נקודת המשך', 'עודכן'];

function doPost(e) {
  var out;
  try {
    var req = JSON.parse(e.postData.contents);
    var key = PropertiesService.getScriptProperties().getProperty('HOOK_KEY');
    if (!key || req.key !== key) return json({ ok: false, error: 'unauthorized' });
    var lock = LockService.getScriptLock(); lock.waitLock(30000);
    try {
      if (req.action === 'ping') out = { ok: true, user: Session.getEffectiveUser().getEmail(), sheet: sheetId() };
      else if (req.action === 'setup') out = setup(req.columns);
      else if (req.action === 'save') out = save(req);
      else if (req.action === 'append') out = append(req.tab, req.rows);
      else if (req.action === 'replace') out = replace(req.tab, req.rows, req.header);
      else if (req.action === 'refile') out = refile(req);
      else if (req.action === 'gmailList') out = gmailList(req.query, req.start || 0, req.max || 50);
      else if (req.action === 'gmailGet') out = gmailGet(req.id);
      else out = { ok: false, error: 'unknown action' };
    } finally { lock.releaseLock(); }
  } catch (err) { out = { ok: false, error: String(err && err.message || err) }; }
  return json(out);
}
// Run once from the editor: creates the shared secret and prints it (Execution log) for Railway's INVOICES_HOOK_KEY.
function makeKey() {
  var k = props().getProperty('HOOK_KEY');
  if (!k) { k = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''); props().setProperty('HOOK_KEY', k); }
  DriveApp.getFolderById(ROOT_ID).getName(); SpreadsheetApp.getActive(); // touch the services so the permissions are asked now
  Logger.log('INVOICES_HOOK_KEY = ' + k);
}
function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function props() { return PropertiesService.getScriptProperties(); }
function sheetId() { return props().getProperty('SHEET_ID') || ''; }
function book() { var id = sheetId(); if (!id) throw new Error('run setup first'); return SpreadsheetApp.openById(id); }

// Create (once) the Master sheet inside the archive root, with all tabs. Views are formulas over "כלל המסמכים",
// so the collector only ever appends there.
function setup(columns) {
  var ss;
  if (sheetId()) ss = SpreadsheetApp.openById(sheetId());
  else {
    ss = SpreadsheetApp.create(SHEET_NAME);
    DriveApp.getFileById(ss.getId()).moveTo(DriveApp.getFolderById(ROOT_ID));
    props().setProperty('SHEET_ID', ss.getId());
  }
  ss.setSpreadsheetLocale('iw_IL');
  var all = "'" + T.ALL + "'!";
  var last = colLetter(columns.length);
  var c = function (name) { return colLetter(columns.indexOf(name) + 1); };
  var tabs = [
    [T.ALL, columns, null],
    ['הוצאות יהל גלובל', columns, '=IFERROR(FILTER(' + all + 'A2:' + last + ', ' + all + c('ח.פ/ע.מ') + '2:' + c('ח.פ/ע.מ') + '&""="517359451", ' + all + c('כיוון') + '2:' + c('כיוון') + '="הוצאה"), "")'],
    ['הוצאות יהל תקשורת', columns, '=IFERROR(FILTER(' + all + 'A2:' + last + ', ' + all + c('ח.פ/ע.מ') + '2:' + c('ח.פ/ע.מ') + '&""="206984015", ' + all + c('כיוון') + '2:' + c('כיוון') + '="הוצאה"), "")'],
    ['הכנסות', columns, '=IFERROR(FILTER(' + all + 'A2:' + last + ', ' + all + c('כיוון') + '2:' + c('כיוון') + '="הכנסה"), "")'],
    ['זיכויים', columns, '=IFERROR(FILTER(' + all + 'A2:' + last + ', ' + all + c('כיוון') + '2:' + c('כיוון') + '="זיכוי"), "")'],
    [T.REVIEW, REVIEW_COLS, null],
    // Per business, month, direction and currency: never adds up different currencies.
    ['סיכום חודשי', null, '=QUERY(' + all + 'A1:' + last + ', "select ' + c('עסק') + ', ' + c('חודש') + ', ' + c('כיוון') + ', ' + c('מטבע') + ', sum(' + c('סה"כ') + '), count(' + c('מזהה') + ') where ' + c('נספר בסיכום') + ' = \'כן\' and ' + c('עסק') + ' <> \'\' group by ' + c('עסק') + ', ' + c('חודש') + ', ' + c('כיוון') + ', ' + c('מטבע') + ' order by ' + c('חודש') + ' desc label sum(' + c('סה"כ') + ') \'סכום\', count(' + c('מזהה') + ') \'מסמכים\'", 1)'],
    ['ספקים', null, '=QUERY(' + all + 'A1:' + last + ', "select ' + c('ספק') + ', ' + c('ח.פ ספק') + ', count(' + c('מזהה') + ') where ' + c('ספק') + ' <> \'\' group by ' + c('ספק') + ', ' + c('ח.פ ספק') + ' order by count(' + c('מזהה') + ') desc label count(' + c('מזהה') + ') \'מסמכים\'", 1)'],
    [T.LOG, LOG_COLS, null],
    [T.PROGRESS, PROGRESS_COLS, null],
  ];
  tabs.forEach(function (t, i) {
    var sh = ss.getSheetByName(t[0]) || (i === 0 && ss.getSheets().length === 1 && ss.getSheets()[0].getLastRow() === 0 ? ss.getSheets()[0].setName(t[0]) : ss.insertSheet(t[0]));
    sh.setRightToLeft(true);
    if (t[1]) { sh.getRange(1, 1, 1, t[1].length).setValues([t[1]]).setFontWeight('bold'); sh.setFrozenRows(1); }
    if (t[2]) sh.getRange(t[1] ? 2 : 1, 1).setFormula(t[2]);
  });
  return { ok: true, sheetId: ss.getId(), url: ss.getUrl() };
}
function colLetter(n) { var s = ''; while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

function folderAt(rootId, path) {
  var f = DriveApp.getFolderById(rootId);
  (path || []).forEach(function (name) { var it = f.getFoldersByName(name); f = it.hasNext() ? it.next() : f.createFolder(name); });
  return f;
}
function hex(bytes) { return bytes.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join(''); }

// Save a file once per sha256. Same hash already saved → return that file. Same name with other content →
// keep both (" (2)"). Then append the ledger row with the Drive link/id filled in.
function save(req) {
  var p = props(); var idxKey = 'sha_' + req.sha256; var file = null; var existed = false;
  var known = p.getProperty(idxKey);
  if (known) { try { file = DriveApp.getFileById(known); if (file.isTrashed()) file = null; else existed = true; } catch (e) { file = null; } }
  if (!file) {
    var folder = folderAt(req.root, req.path);
    var blob = Utilities.newBlob(Utilities.base64Decode(req.dataB64), req.mimeType || 'application/pdf', req.name);
    var digest = hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, blob.getBytes()));
    if (digest !== req.sha256) throw new Error('sha256 mismatch');
    var name = req.name, n = 1, same = folder.getFilesByName(name);
    while (same.hasNext()) {
      var f = same.next();
      if (hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, f.getBlob().getBytes())) === digest) { file = f; existed = true; break; }
      n++; name = req.name.replace(/(\.[^.]+)?$/, ' (' + n + ')$1'); same = folder.getFilesByName(name);
    }
    if (!file) { file = folder.createFile(blob.setName(name)); file.setDescription('sha256:' + digest); }
    p.setProperty(idxKey, file.getId());
  }
  var res = { ok: true, fileId: file.getId(), url: file.getUrl(), name: file.getName(), existed: existed };
  if (req.row && req.tab) {
    var row = req.row.slice();
    if (req.linkCols) { if (req.linkCols.url != null) row[req.linkCols.url] = file.getUrl(); if (req.linkCols.id != null) row[req.linkCols.id] = file.getId(); }
    append(req.tab, [row]);
  }
  return res;
}
function append(tab, rows) {
  if (!rows || !rows.length) return { ok: true, appended: 0 };
  var sh = book().getSheetByName(tab); if (!sh) throw new Error('no tab ' + tab);
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
  return { ok: true, appended: rows.length };
}
function replace(tab, rows, header) {
  var sh = book().getSheetByName(tab);
  if (!sh && header) { sh = book().insertSheet(tab); sh.setRightToLeft(true); sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold'); sh.setFrozenRows(1); }
  if (!sh) throw new Error('no tab ' + tab);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
  return append(tab, rows);
}

// A document that waited for review was decided later: move its file (one this script saved) to the target
// folder under its new name, rewrite its ledger row (found by מזהה in column A) and drop its review-tab lines.
function refile(req) {
  var file = DriveApp.getFileById(req.fileId);
  if (String(file.getDescription() || '').indexOf('sha256:') !== 0) throw new Error('not a collector file');
  var folder = folderAt(req.root, req.path);
  var ext = (/(\.[^.]+)$/.exec(file.getName()) || [''])[0];
  var base = String(req.name || file.getName()).replace(/\.[^.]+$/, ''), name = base + ext, n = 1;
  while (folder.getFilesByName(name).hasNext()) { n++; name = base + ' (' + n + ')' + ext; }
  file.moveTo(folder); file.setName(name);
  var row = req.row.slice();
  if (req.linkCols) { if (req.linkCols.url != null) row[req.linkCols.url] = file.getUrl(); if (req.linkCols.id != null) row[req.linkCols.id] = file.getId(); }
  var sh = book().getSheetByName(req.tab), last = sh.getLastRow(), found = false;
  if (last > 1) {
    var ids = sh.getRange(2, 1, last - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === req.id) { sh.getRange(i + 2, 1, 1, row.length).setValues([row]); found = true; }
  }
  if (!found) append(req.tab, [row]);
  var rv = book().getSheetByName(req.reviewTab);
  if (rv && rv.getLastRow() > 1) {
    var rids = rv.getRange(2, 1, rv.getLastRow() - 1, 1).getValues();
    for (var j = rids.length - 1; j >= 0; j--) if (String(rids[j][0]) === req.id) rv.deleteRow(j + 2);
  }
  return { ok: true, fileId: file.getId(), url: file.getUrl(), name: name, rowFound: found };
}

// ---- ygo.direct mailbox, read-only ----
// One page of threads matching a Gmail query -> their messages (headers + attachment names only).
function gmailList(query, start, max) {
  var threads = GmailApp.search(query, start, max); var items = [];
  threads.forEach(function (t) {
    t.getMessages().forEach(function (m) {
      var atts = m.getAttachments({ includeInlineImages: false });
      items.push({ id: m.getId(), subject: m.getSubject(), from: m.getFrom(), date: m.getDate().toISOString(),
        fileNames: atts.map(function (a) { return a.getName(); }) });
    });
  });
  return { ok: true, items: items, more: threads.length === max };
}
// One message's attachments (base64) and the start of its text.
function gmailGet(id) {
  var m = GmailApp.getMessageById(id); if (!m) return { ok: false, error: 'message not found' };
  var atts = m.getAttachments({ includeInlineImages: false }).map(function (a) {
    return { fileName: a.getName(), contentType: a.getContentType(), size: a.getSize(), dataB64: Utilities.base64Encode(a.getBytes()) };
  });
  return { ok: true, text: m.getPlainBody().slice(0, 20000), html: m.getBody().slice(0, 400000), attachments: atts };
}
