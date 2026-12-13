const crypto = require("crypto");
const path = require("path");
const { readCSV } = require("./csvService");

const wardenCsv = path.join(__dirname, "../database/warden.csv");
const SESSION_TTL_SECONDS = 8 * 60 * 60;

function getSessionSecret() {
    const secret = String(process.env.WARDEN_SESSION_SECRET || "").trim();
    if (Buffer.byteLength(secret) < 32) {
        const error = new Error("WARDEN_SESSION_SECRET must contain at least 32 bytes.");
        error.code = "WARDEN_SESSION_SECRET_MISSING";
        throw error;
    }
    return secret;
}

function base64UrlEncode(value) {
    return Buffer.from(value)
        .toString("base64")
        .replace(/=/g, "")
        .replace(/\+/g, "-")
        .replace(/\//g, "_");
}

function base64UrlDecode(value) {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    return Buffer.from(base64 + "=".repeat((4 - base64.length % 4) % 4), "base64");
}

function signPayload(encodedPayload, secret) {
    return base64UrlEncode(
        crypto.createHmac("sha256", secret).update(encodedPayload).digest()
    );
}

function createWardenSessionToken(employeeId) {
    const subject = String(employeeId || "").trim();
    if (!subject) {
        throw new Error("An employee ID is required to create a Warden session.");
    }

    const now = Math.floor(Date.now() / 1000);
    const payload = base64UrlEncode(JSON.stringify({
        sub: subject,
        iat: now,
        exp: now + SESSION_TTL_SECONDS
    }));

    return `${payload}.${signPayload(payload, getSessionSecret())}`;
}

function verifyWardenSessionToken(token) {
    if (typeof token !== "string" || token.length > 4096) return null;
    const parts = token.split(".");
    if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) {
        return null;
    }

    const expectedSignature = signPayload(parts[0], getSessionSecret());
    const suppliedBuffer = Buffer.from(parts[1]);
    const expectedBuffer = Buffer.from(expectedSignature);
    if (
        suppliedBuffer.length !== expectedBuffer.length ||
        !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)
    ) {
        return null;
    }

    try {
        const payload = JSON.parse(base64UrlDecode(parts[0]).toString("utf8"));
        const now = Math.floor(Date.now() / 1000);
        if (
            !payload ||
            typeof payload.sub !== "string" ||
            !payload.sub.trim() ||
            !Number.isInteger(payload.exp) ||
            payload.exp <= now
        ) {
            return null;
        }
        return payload;
    } catch (error) {
        return null;
    }
}

async function requireWarden(req, res, next) {
    const authorization = String(req.headers.authorization || "");
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (!match) {
        return res.status(401).json({ success: false, message: "Warden authentication required." });
    }

    let claims;
    try {
        claims = verifyWardenSessionToken(match[1]);
    } catch (error) {
        console.error("Warden session configuration error:", error.message);
        return res.status(500).json({ success: false, message: "Warden session authentication is not configured." });
    }
    if (!claims) {
        return res.status(401).json({ success: false, message: "Warden session is invalid or expired. Sign in again." });
    }

    let wardens;
    try {
        wardens = await readCSV(wardenCsv);
    } catch (error) {
        console.error("Warden session lookup failed:", error);
        return res.status(500).json({ success: false, message: "Unable to verify Warden account." });
    }

    const warden = wardens.find(record =>
        String(record.employee_id || "").trim().toLowerCase() === claims.sub.trim().toLowerCase()
    );
    const status = String(warden?.status || "active").trim().toLowerCase();
    if (!warden || ["inactive", "pending", "awaiting approval", "rejected", "declined"].includes(status)) {
        return res.status(403).json({ success: false, message: "Active Warden access is required." });
    }

    req.warden = warden;
    return next();
}

module.exports = {
    SESSION_TTL_SECONDS,
    createWardenSessionToken,
    verifyWardenSessionToken,
    requireWarden
};
