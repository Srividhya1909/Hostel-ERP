/* ============================================================
   adminGatekeeperController.js
   Admin Portal -> Gate Staff page: Gatekeeper account management.

   Every operation reads and updates the EXISTING
   database/gatekeeper.csv (no second file, no dummy rows):

     Add Staff        -> append a new record
     Edit Staff       -> update the selected record only
     Change Password  -> store a fresh bcrypt hash on that record
     Activate / Deactivate -> set status Active / Inactive
     Delete           -> remove that one record

   Safety:
   - Each operation runs inside withLock('gatekeeper.csv'), so two
     admin requests cannot interleave their read-modify-write.
   - The file is written to a temp file and renamed over the
     original, so a crash mid-write cannot leave a half-written CSV.
   - Every other record is read and written back unchanged.
   - Passwords are never returned to the browser.

   Login itself is enforced by the existing loginUnified() in
   authController.js, which already rejects status = Inactive.
   ============================================================ */

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const { createObjectCsvStringifier } = require('csv-writer');
const { readCSV } = require('../services/csvService');
const { withLock } = require('../services/asyncLock');
const { logAudit } = require('./adminManagementController');

const GATEKEEPER_CSV = path.join(__dirname, '../database/gatekeeper.csv');
const LOCK_KEY = 'gatekeeper.csv';
const BCRYPT_ROUNDS = 10; // same cost as the hashes already in gatekeeper.csv

/* Used only if the file somehow has no header row. */
const DEFAULT_COLUMNS = ['gatekeeper_id', 'full_name', 'role', 'shift', 'phone_no', 'gate', 'password', 'status', 'created_at'];

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,19}$/;
const PHONE_RE = /^\d{10}$/;
const ROLES = ['Security Staff', 'Supervisor'];
const STATUSES = ['Active', 'Inactive'];
const MIN_PASSWORD = 8;
const MAX_PASSWORD_BYTES = 72; // bcrypt ignores anything past 72 bytes

class HttpError extends Error {
  constructor(status, message) { super(message); this.statusCode = status; }
}

/* ---------- small helpers ---------- */
const clean = v => (v === undefined || v === null ? '' : String(v).trim());
const lower = v => clean(v).toLowerCase();
const safe = row => { const { password, ...rest } = row || {}; return rest; };

function hasControlChars(v) { return /[\u0000-\u001F\u007F]/.test(v); }
/* Stops spreadsheet formula injection if the CSV is opened in Excel. */
function startsLikeFormula(v) { return /^[=+\-@]/.test(v); }

function textField(label, value, { min = 1, max = 80 } = {}) {
  const v = clean(value);
  if (v.length < min) throw new HttpError(400, `${label} is required.`);
  if (v.length > max) throw new HttpError(400, `${label} must be ${max} characters or fewer.`);
  if (hasControlChars(v)) throw new HttpError(400, `${label} contains invalid characters.`);
  if (startsLikeFormula(v)) throw new HttpError(400, `${label} cannot start with = + - or @.`);
  return v;
}

function validatePassword(password, confirm, label = 'Password') {
  const pw = password === undefined || password === null ? '' : String(password);
  const cf = confirm === undefined || confirm === null ? '' : String(confirm);
  if (!pw) throw new HttpError(400, `${label} is required.`);
  if (pw.length < MIN_PASSWORD) throw new HttpError(400, `${label} must be at least ${MIN_PASSWORD} characters.`);
  if (Buffer.byteLength(pw, 'utf8') > MAX_PASSWORD_BYTES) throw new HttpError(400, `${label} is too long (maximum ${MAX_PASSWORD_BYTES} bytes).`);
  if (pw !== cf) throw new HttpError(400, 'Password and confirmation do not match.');
  return pw;
}

/* ---------- CSV access (always inside withLock) ---------- */
function readColumns() {
  try {
    const first = fs.readFileSync(GATEKEEPER_CSV, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)[0];
    const cols = first.split(',').map(c => c.trim()).filter(Boolean);
    return cols.length ? cols : DEFAULT_COLUMNS;
  } catch { return DEFAULT_COLUMNS; }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/* Write to a temp file, flush, then rename over the original.
   Rename can briefly fail on Windows if another request is reading
   the file, so it is retried a few times. */
async function writeRowsAtomic(rows, columns) {
  const stringifier = createObjectCsvStringifier({ header: columns.map(c => ({ id: c, title: c })) });
  const content = stringifier.getHeaderString() + stringifier.stringifyRecords(rows);
  const tmp = `${GATEKEEPER_CSV}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, content, 0, 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  let lastError;
  for (let attempt = 0; attempt < 6; attempt++) {
    try { fs.renameSync(tmp, GATEKEEPER_CSV); return; }
    catch (e) { lastError = e; await sleep(40 * (attempt + 1)); }
  }
  try { fs.unlinkSync(tmp); } catch {}
  throw lastError;
}

/* Run fn(rows, columns) under the file lock. fn returns
   { rows, result }; rows is written back only if it is returned. */
function mutate(fn) {
  return withLock(LOCK_KEY, async () => {
    const columns = readColumns();
    const rows = await readCSV(GATEKEEPER_CSV);
    const outcome = await fn(rows, columns);
    if (outcome && outcome.rows) await writeRowsAtomic(outcome.rows, columns);
    return outcome ? outcome.result : undefined;
  });
}

function findIndexById(rows, id) {
  const target = lower(id);
  return rows.findIndex(r => lower(r.gatekeeper_id) === target);
}

/* A gatekeeper can log in with either gatekeeper_id or phone_no,
   so neither may collide with any other account's id or phone. */
function assertLoginIdentifiersFree(rows, { id, phone, ignoreIndex = -1 }) {
  rows.forEach((r, i) => {
    if (i === ignoreIndex) return;
    const ids = [lower(r.gatekeeper_id), lower(r.phone_no)].filter(Boolean);
    if (id && ids.includes(lower(id))) {
      throw new HttpError(409, `The username "${id}" is already in use by another gatekeeper.`);
    }
    if (phone && ids.includes(lower(phone))) {
      throw new HttpError(409, 'This phone number is already used by another gatekeeper.');
    }
  });
}

async function audit(req, action, id, details) {
  try { await logAudit(req.admin.admin_id, action, 'security', id, details); }
  catch (e) { console.error('Gatekeeper audit log failed:', e.message); }
}

function handleError(res, error, fallback) {
  if (error && error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
  console.error(fallback, error);
  return res.status(500).json({ success: false, message: fallback });
}

/* ============================================================
   POST /api/admin-management/gatekeepers
   ============================================================ */
async function createGatekeeper(req, res) {
  try {
    const b = req.body || {};
    const id = clean(b.gatekeeper_id);
    if (!id) throw new HttpError(400, 'Username (Gatekeeper ID) is required.');
    if (!ID_RE.test(id)) throw new HttpError(400, 'Username must be 3-20 characters: letters, numbers, hyphen or underscore, starting with a letter or number.');
    const fullName = textField('Gatekeeper name', b.full_name, { min: 2, max: 80 });
    const role = clean(b.role) || 'Security Staff';
    if (!ROLES.includes(role)) throw new HttpError(400, `Role must be one of: ${ROLES.join(', ')}.`);
    const shift = textField('Shift', b.shift, { max: 60 });
    const gate = textField('Gate', b.gate, { max: 40 });
    const phone = clean(b.phone_no);
    if (!PHONE_RE.test(phone)) throw new HttpError(400, 'Phone number must be exactly 10 digits.');
    const status = clean(b.status) || 'Active';
    if (!STATUSES.includes(status)) throw new HttpError(400, 'Account status must be Active or Inactive.');
    const password = validatePassword(b.password, b.confirm_password);
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    const created = await mutate(async (rows, columns) => {
      assertLoginIdentifiersFree(rows, { id, phone });
      const record = {};
      columns.forEach(c => { record[c] = ''; });
      Object.assign(record, {
        gatekeeper_id: id, full_name: fullName, role, shift, phone_no: phone, gate,
        password: hash, status, created_at: new Date().toLocaleDateString('en-IN')
      });
      return { rows: [...rows, record], result: record };
    });

    await audit(req, 'CREATE', id, `Gatekeeper ${id} (${fullName}) created with status ${status}`);
    res.status(201).json({ success: true, message: 'Gatekeeper account created.', gatekeeper: safe(created) });
  } catch (e) { handleError(res, e, 'Unable to create the gatekeeper account.'); }
}

/* ============================================================
   PUT /api/admin-management/gatekeepers/:id
   gatekeeper_id is the stable key (referenced by gate movement
   records) and is the login username, so it cannot be changed.
   ============================================================ */
async function updateGatekeeper(req, res) {
  try {
    const b = req.body || {};
    const paramId = clean(req.params.id);
    if (b.gatekeeper_id !== undefined && lower(b.gatekeeper_id) !== lower(paramId)) {
      throw new HttpError(400, 'The Gatekeeper ID / username cannot be changed. Delete and re-create the account if a different ID is needed.');
    }
    const fullName = textField('Gatekeeper name', b.full_name, { min: 2, max: 80 });
    const role = clean(b.role);
    if (!ROLES.includes(role)) throw new HttpError(400, `Role must be one of: ${ROLES.join(', ')}.`);
    const shift = textField('Shift', b.shift, { max: 60 });
    const gate = textField('Gate', b.gate, { max: 40 });
    const phone = clean(b.phone_no);
    if (!PHONE_RE.test(phone)) throw new HttpError(400, 'Phone number must be exactly 10 digits.');

    const outcome = await mutate(async rows => {
      const idx = findIndexById(rows, paramId);
      if (idx === -1) throw new HttpError(404, 'Gatekeeper not found.');
      assertLoginIdentifiersFree(rows, { phone, ignoreIndex: idx });
      const before = rows[idx];
      const next = { ...before, full_name: fullName, role, shift, gate, phone_no: phone };
      const changed = ['full_name', 'role', 'shift', 'gate', 'phone_no'].filter(k => clean(before[k]) !== clean(next[k]));
      const updated = rows.map((r, i) => (i === idx ? next : r));
      return { rows: updated, result: { record: next, changed } };
    });

    await audit(req, 'UPDATE', outcome.record.gatekeeper_id,
      outcome.changed.length ? `Updated fields: ${outcome.changed.join(', ')}` : 'No field changes');
    res.json({ success: true, message: 'Gatekeeper details updated.', gatekeeper: safe(outcome.record) });
  } catch (e) { handleError(res, e, 'Unable to update the gatekeeper.'); }
}

/* ============================================================
   PATCH /api/admin-management/gatekeepers/:id/password
   ============================================================ */
async function changeGatekeeperPassword(req, res) {
  try {
    const b = req.body || {};
    const password = validatePassword(b.new_password, b.confirm_password, 'New password');
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    const record = await mutate(async rows => {
      const idx = findIndexById(rows, req.params.id);
      if (idx === -1) throw new HttpError(404, 'Gatekeeper not found.');
      const next = { ...rows[idx], password: hash };
      return { rows: rows.map((r, i) => (i === idx ? next : r)), result: next };
    });

    await audit(req, 'PASSWORD_CHANGE', record.gatekeeper_id, 'Password changed by admin');
    res.json({ success: true, message: 'Password changed. The old password no longer works.', gatekeeper: safe(record) });
  } catch (e) { handleError(res, e, 'Unable to change the password.'); }
}

/* ============================================================
   PATCH /api/admin-management/gatekeepers/:id/status
   Body: { status: "Active" | "Inactive" }  (explicit, not a toggle,
   so a double click cannot flip the account back by accident)
   ============================================================ */
async function setGatekeeperStatus(req, res) {
  try {
    const status = clean((req.body || {}).status);
    if (!STATUSES.includes(status)) throw new HttpError(400, 'Status must be Active or Inactive.');

    const record = await mutate(async rows => {
      const idx = findIndexById(rows, req.params.id);
      if (idx === -1) throw new HttpError(404, 'Gatekeeper not found.');
      const next = { ...rows[idx], status };
      return { rows: rows.map((r, i) => (i === idx ? next : r)), result: next };
    });

    await audit(req, status === 'Active' ? 'ACTIVATE' : 'DEACTIVATE', record.gatekeeper_id, `Account changed to ${status}`);
    res.json({
      success: true,
      message: status === 'Inactive' ? 'Account deactivated. This gatekeeper can no longer log in.' : 'Account activated.',
      status, gatekeeper: safe(record)
    });
  } catch (e) { handleError(res, e, 'Unable to change the account status.'); }
}

/* ============================================================
   DELETE /api/admin-management/gatekeepers/:id
   Removes only that record. movements.csv / qr_tokens.csv keep the
   gatekeeper id and name as plain text, so gate history is preserved.
   ============================================================ */
async function deleteGatekeeper(req, res) {
  try {
    const removed = await mutate(async rows => {
      const idx = findIndexById(rows, req.params.id);
      if (idx === -1) throw new HttpError(404, 'Gatekeeper not found.');
      return { rows: rows.filter((_, i) => i !== idx), result: rows[idx] };
    });

    await audit(req, 'DELETE', removed.gatekeeper_id, `Gatekeeper ${removed.gatekeeper_id} (${removed.full_name}) permanently deleted`);
    res.json({ success: true, message: 'Gatekeeper account deleted. Past gate activity records were kept.' });
  } catch (e) { handleError(res, e, 'Unable to delete the gatekeeper.'); }
}

module.exports = { createGatekeeper, updateGatekeeper, changeGatekeeperPassword, setGatekeeperStatus, deleteGatekeeper };
