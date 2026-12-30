/* ============================================================
   qrTokenStore.js
   NEW FILE — added for the Gatekeeper dynamic single-use QR
   workflow (exit -> outside -> return).

   Responsible for:
     - Issuing a fresh, cryptographically random, single-use
       return-QR token the moment a student is marked OUT.
     - Storing it in qr_tokens.csv with generatedAt and status ACTIVE.
     - Validating + atomically redeeming that token when the
       student returns and the same QR is scanned again.

   Does not touch students.csv / leave_requests.csv /
   outpass_requests.csv / movements.csv directly — the controller
   still owns marking a movement IN; this module only owns the
   life-cycle of the return-QR token itself.
   ============================================================ */

const { readCSV, writeCSV } = require("./csvService");
const { withLock } = require("./asyncLock");
const { QR_TOKENS_CSV, qrTokenHeaders } = require("./dbInit");
const { generateSecureToken, buildReturnQrPayload, generateQrDataUrl } = require("./qrService");

function effectiveStatus(row) {
    return String(row.status || "").toUpperCase() || "EXPIRED";
}
// Short code the gatekeeper can type for Student IN
function returnCode(token) {
    const hash = require('crypto').createHash('sha256').update(String(token)).digest('hex');
    return `IN-${hash.slice(0, 8).toUpperCase()}`;
}

async function findReturnTokenByCode(code) {
    const wanted = String(code || '').trim().toUpperCase();
    if (!wanted.startsWith('IN-')) return null;
    const rows = await readCSV(QR_TOKENS_CSV);
    const row = rows.find(r =>
        String(r.token_id || '').startsWith('RTN-') &&
        String(r.status || '').toUpperCase() === 'ACTIVE' &&
        returnCode(r.token) === wanted
    );
    return row ? row.token : null;
}
/**
 * Issue a brand-new single-use return QR for a student who was just
 * marked OUT. Called once per exit, from gatekeeperController.studentOut.
 */
async function issueReturnToken({ requestType, requestId, studentId, rollNo, movementId }) {
    return withLock(QR_TOKENS_CSV, async () => {
        const rows = await readCSV(QR_TOKENS_CSV);

        const token = generateSecureToken(); // cryptographically random, unpredictable
        const now = new Date();

        const row = {
            token_id: `RTN-${now.getTime()}-${token.slice(0, 6)}`,
            token,
            request_type: requestType,
            request_id: String(requestId),
            student_id: String(studentId || ""),
            roll_no: String(rollNo || ""),
            movement_id: String(movementId),
            status: "ACTIVE",
            generated_at: now.toISOString(),
            expires_at: "",
            used_at: "",
            gatekeeper_in_id: "",
            gatekeeper_in_name: ""
        };

        const qrString = buildReturnQrPayload({ token });
        const qrDataUrl = await generateQrDataUrl(qrString);
        inCode: returnCode(token),

        rows.unshift(row);
        await writeCSV(QR_TOKENS_CSV, qrTokenHeaders, rows);

        return {
            qrString,
            qrDataUrl,
            inCode: returnCode(token),
            generatedAt: row.generated_at,
            expiresAt: ""
        };
    });
}


/** Issue the approval QR as a single-use EXIT authorization.
 * The QR uses the request token_no as its signed payload, while this
 * ledger records whether that approval QR has already been consumed.
 */
async function issueExitToken({ requestType, requestId, studentId, rollNo, tokenNo }) {
    return withLock(QR_TOKENS_CSV, async () => {
        const rows = await readCSV(QR_TOKENS_CSV);
        const existing = rows.find(r =>
            String(r.request_type).toLowerCase() === String(requestType).toLowerCase() &&
            String(r.request_id) === String(requestId) &&
            String(r.token) === String(tokenNo) &&
            !String(r.movement_id || '').trim()
        );
        if (existing) {
            const qrString = require('./qrService').buildQrPayload({ requestType, requestId, tokenNo });
            return { qrString, qrDataUrl: await generateQrDataUrl(qrString) };
        }
        const now = new Date();
        const row = {
            token_id: `EXT-${now.getTime()}-${String(tokenNo).slice(-6)}`,
            token: String(tokenNo),
            request_type: String(requestType),
            request_id: String(requestId),
            student_id: String(studentId || ''),
            roll_no: String(rollNo || ''),
            movement_id: '',
            status: 'ACTIVE',
            generated_at: now.toISOString(),
            expires_at: '',
            used_at: '',
            gatekeeper_in_id: '',
            gatekeeper_in_name: ''
        };
        rows.unshift(row);
        await writeCSV(QR_TOKENS_CSV, qrTokenHeaders, rows);
        const qrString = require('./qrService').buildQrPayload({ requestType, requestId, tokenNo });
        return { qrString, qrDataUrl: await generateQrDataUrl(qrString) };
    });
}


/** Bind and consume the approval QR after a successful OUT movement. */
async function bindExitTokenToMovement({ token, requestType, requestId, movementId, gatekeeperId, gatekeeperName }) {
    return withLock(QR_TOKENS_CSV, async () => {
        const rows = await readCSV(QR_TOKENS_CSV);
        let idx = rows.findIndex(r =>
            String(r.token) === String(token) &&
            String(r.request_type).toLowerCase() === String(requestType).toLowerCase() &&
            String(r.request_id) === String(requestId)
        );
        if (idx === -1) {
            return { ok: false, status: 'UNKNOWN', message: 'QR ledger record not found.' };
        }
        const status = String(rows[idx].status || '').toUpperCase();
        if (status === 'USED') {
            return { ok: false, status: 'USED', message: 'This QR code has already been used.' };
        }
        rows[idx].movement_id = String(movementId);
        rows[idx].status = 'USED';
        rows[idx].used_at = new Date().toISOString();
        rows[idx].gatekeeper_out_id = gatekeeperId || '';
        rows[idx].gatekeeper_out_name = gatekeeperName || '';
        await writeCSV(QR_TOKENS_CSV, qrTokenHeaders, rows);
        return { ok: true, status: 'USED', row: rows[idx] };
    });
}

/** Preserve same-QR return support for legacy movements without a return token. */
async function consumeExitTokenAfterIn({ token, requestType, requestId, movementId, gatekeeperId, gatekeeperName }) {
    return withLock(QR_TOKENS_CSV, async () => {
        const rows = await readCSV(QR_TOKENS_CSV);
        const idx = rows.findIndex(r =>
            String(r.token) === String(token) &&
            String(r.request_type).toLowerCase() === String(requestType).toLowerCase() &&
            String(r.request_id) === String(requestId)
        );
        if (idx === -1) return { ok: false, status: 'UNKNOWN', message: 'This QR code is invalid or expired.' };
        if (String(rows[idx].status || '').toUpperCase() === 'USED') {
            return { ok: false, status: 'USED', message: 'QR Code Expired or Already Used.' };
        }
        if (String(rows[idx].movement_id || '') !== String(movementId)) {
            return { ok: false, status: 'MISMATCH', message: 'This QR code is not linked to the current OUT movement.' };
        }
        rows[idx].status = 'USED';
        rows[idx].used_at = new Date().toISOString();
        rows[idx].gatekeeper_in_id = gatekeeperId || '';
        rows[idx].gatekeeper_in_name = gatekeeperName || '';
        await writeCSV(QR_TOKENS_CSV, qrTokenHeaders, rows);
        return { ok: true, status: 'USED', row: rows[idx] };
    });
}

/** Atomically consume a single-use approval/EXIT QR. */
async function consumeExitToken({ token, requestType, requestId, gatekeeperId, gatekeeperName }) {
    return withLock(QR_TOKENS_CSV, async () => {
        const rows = await readCSV(QR_TOKENS_CSV);
        const idx = rows.findIndex(r =>
            String(r.token) === String(token) &&
            String(r.request_type).toLowerCase() === String(requestType).toLowerCase() &&
            String(r.request_id) === String(requestId) &&
            !String(r.movement_id || '').trim()
        );
        if (idx === -1) return { ok: false, status: 'UNKNOWN', message: 'This QR code is invalid or was issued before the single-use QR update.' };
        if (String(rows[idx].status).toUpperCase() === 'USED') {
            return { ok: false, status: 'USED', message: 'This QR code has already been used.' };
        }
        rows[idx].status = 'USED';
        rows[idx].used_at = new Date().toISOString();
        rows[idx].gatekeeper_in_id = gatekeeperId || '';
        rows[idx].gatekeeper_in_name = gatekeeperName || '';
        await writeCSV(QR_TOKENS_CSV, qrTokenHeaders, rows);
        return { ok: true, status: 'USED', row: rows[idx] };
    });
}

/**
 * Read-only lookup for the "Verify" step (before the gatekeeper taps
 * the action button). Never mutates state — just reports the stored
 * status so the UI can show whether a token is ACTIVE or USED.
 */
async function previewToken(token) {
    const rows = await readCSV(QR_TOKENS_CSV);
    const row = rows.find(r => r.token === token);
    if (!row) {
        return { found: false, status: "UNKNOWN" };
    }
    return { found: true, status: effectiveStatus(row), row };
}

/**
 * Validate AND atomically redeem a return token on a return scan.
 * Guarantees the same token can never be accepted twice, even if two
 * scans arrive at (almost) the same instant, by doing the whole
 * read -> check -> flip -> write sequence inside a single lock for
 * this file (see asyncLock.js).
 */
async function redeemToken({ token, gatekeeperId, gatekeeperName }) {
    return withLock(QR_TOKENS_CSV, async () => {
        const rows = await readCSV(QR_TOKENS_CSV);
        const idx = rows.findIndex(r => r.token === token);

        if (idx === -1) {
            // QR exists as a signed payload but we have no matching
            // record (never issued, or database was reset) — do not
            // reveal which, just reject.
            return { ok: false, status: "UNKNOWN", message: "QR Code Expired or Already Used." };
        }

        const now = new Date();
        const status = effectiveStatus(rows[idx]);

        if (status === "USED") {
            return { ok: false, status, message: "QR Code Expired or Already Used." };
        }

        if (status !== "ACTIVE") {
            return { ok: false, status, message: "QR Code Expired or Already Used." };
        }

        // status === "ACTIVE" -> redeem it now, before
        // releasing the lock, so a second concurrent scan of the same
        // QR (already queued behind this lock) will see USED.
        rows[idx].status = "USED";
        rows[idx].used_at = now.toISOString();
        rows[idx].gatekeeper_in_id = gatekeeperId || "";
        rows[idx].gatekeeper_in_name = gatekeeperName || "";
        await writeCSV(QR_TOKENS_CSV, qrTokenHeaders, rows);

        return { ok: true, status: "USED", row: rows[idx] };
    });
}

/**
 * NEW — used by the legacy exit-QR fallback in studentIn to check
 * whether THIS specific trip already had a dynamic return QR issued
 * for it. If it has, the original exit QR must no longer be able to
 * close out the trip — otherwise the single-use/expiry protection
 * would be pointless (the approval-email QR never expires or gets
 * consumed on its own). Only trips with no return-QR record at all
 * (opened before this feature existed) may fall back to the legacy
 * close-out.
 */
async function hasIssuedTokenForMovement(movementId) {
    const rows = await readCSV(QR_TOKENS_CSV);
    return rows.some(r => String(r.movement_id) === String(movementId));
}

async function hasReturnTokenForMovement(movementId) {
    const rows = await readCSV(QR_TOKENS_CSV);
    return rows.some(r =>
        String(r.movement_id) === String(movementId) &&
        String(r.token_id || "").startsWith("RTN-")
    );
}

module.exports = {
    findReturnTokenByCode,
    issueReturnToken,
    issueExitToken,
    bindExitTokenToMovement,
    consumeExitTokenAfterIn,
    consumeExitToken,
    previewToken,
    redeemToken,
    hasIssuedTokenForMovement,
    hasReturnTokenForMovement
};
