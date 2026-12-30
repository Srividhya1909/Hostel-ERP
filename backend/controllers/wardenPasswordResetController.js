const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcrypt");
const { readCSV, writeCSV } = require("../services/csvService");
const { sendWardenPasswordResetEmail } = require("../services/emailService");
const { withLock } = require("../services/asyncLock");
const { getPasswordValidationMessage } = require("../services/passwordValidation");

const wardenCsv = path.join(__dirname, "../database/warden.csv");
const resetStore = path.join(__dirname, "../database/warden_password_resets.json");
const RESET_EXPIRY_MS = 15 * 60 * 1000;
const REQUEST_COOLDOWN_MS = 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const GENERIC_REQUEST_MESSAGE =
    "If an account is registered with that email address, a password reset link will be sent shortly. Check your inbox and spam folder.";
const INVALID_TOKEN_MESSAGE =
    "This reset link is invalid or has expired. Request a new link.";

const wardenHeader = [
    { id: "employee_id", title: "employee_id" },
    { id: "full_name", title: "full_name" },
    { id: "department", title: "department" },
    { id: "shift", title: "shift" },
    { id: "email", title: "email" },
    { id: "phone_no", title: "phone_no" },
    { id: "address", title: "address" },
    { id: "password", title: "password" },
    { id: "id_proof", title: "id_proof" },
    { id: "created_at", title: "created_at" },
    { id: "status", title: "status" },
    { id: "approved_by", title: "approved_by" },
    { id: "approved_date", title: "approved_date" },
    { id: "rejection_reason", title: "rejection_reason" }
];

const rateLimitBuckets = new Map();

function readResetRecords() {
    if (!fs.existsSync(resetStore)) {
        return [];
    }

    const records = JSON.parse(fs.readFileSync(resetStore, "utf8"));
    if (!Array.isArray(records)) {
        throw new Error("Warden password reset store must contain an array.");
    }
    return records;
}

function saveResetRecords(records) {
    const temporaryFile = `${resetStore}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    try {
        fs.writeFileSync(temporaryFile, JSON.stringify(records, null, 2), "utf8");
        fs.renameSync(temporaryFile, resetStore);
    } finally {
        if (fs.existsSync(temporaryFile)) {
            fs.unlinkSync(temporaryFile);
        }
    }
}

function getResetLinkBase() {
    if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
        throw new Error("Gmail email service is not configured.");
    }

    const developmentUrl = process.env.NODE_ENV === "production" ? "" : "http://localhost:3000";
    const configuredUrl = String(process.env.APP_BASE_URL || developmentUrl).trim();
    if (!configuredUrl) {
        throw new Error("APP_BASE_URL is not configured.");
    }

    const appUrl = new URL(configuredUrl);
    const hostname = appUrl.hostname;
    const privateIpv4 = hostname.split(".").length === 4 &&
        hostname.split(".").every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255) &&
        (hostname.startsWith("10.") ||
            hostname.startsWith("192.168.") ||
            (/^172\./.test(hostname) && Number(hostname.split(".")[1]) >= 16 && Number(hostname.split(".")[1]) <= 31));
    const localDevelopmentHost = hostname === "localhost" ||
        hostname === "127.0.0.1" ||
        privateIpv4;

    if (!["http:", "https:"].includes(appUrl.protocol)) {
        throw new Error("APP_BASE_URL must use HTTP or HTTPS.");
    }
    if (appUrl.protocol !== "https:" &&
        (process.env.NODE_ENV === "production" || !localDevelopmentHost)) {
        throw new Error("APP_BASE_URL must use HTTPS except for localhost or a private LAN address in development.");
    }
    if (appUrl.username || appUrl.password) {
        throw new Error("APP_BASE_URL must not contain credentials.");
    }
    return appUrl;
}

function isEligibleWarden(warden) {
    const status = String(warden.status || "Active").trim().toLowerCase();
    return !["inactive", "pending", "awaiting approval", "rejected", "declined"].includes(status);
}

function getWardenPasswordValidationMessage(password) {
    const value = typeof password === "string" ? password : "";
    const requirementsError = getPasswordValidationMessage(value);
    if (requirementsError) return requirementsError;
    return Buffer.byteLength(value, "utf8") <= 72
        ? ""
        : "Password must be 72 bytes or fewer.";
}

function isPasswordStrong(password) {
    return !getWardenPasswordValidationMessage(password);
}

function hashResetToken(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

function isRateLimited(req, action, limit) {
    const now = Date.now();
    const key = `${action}:${req.ip || req.socket.remoteAddress || "unknown"}`;
    let bucket = rateLimitBuckets.get(key);

    if (!bucket || now - bucket.startedAt >= RATE_LIMIT_WINDOW_MS) {
        bucket = { startedAt: now, count: 0 };
        rateLimitBuckets.set(key, bucket);
    }

    bucket.count += 1;
    if (rateLimitBuckets.size > 5000) {
        for (const [bucketKey, value] of rateLimitBuckets) {
            if (now - value.startedAt >= RATE_LIMIT_WINDOW_MS) {
                rateLimitBuckets.delete(bucketKey);
            }
        }
        while (rateLimitBuckets.size > 5000) {
            rateLimitBuckets.delete(rateLimitBuckets.keys().next().value);
        }
    }
    return bucket.count > limit;
}

function sendInvalidToken(res) {
    return res.status(400).json({ success: false, message: INVALID_TOKEN_MESSAGE });
}

async function findValidResetRecord(token) {
    const tokenHash = hashResetToken(token);
    const records = await withLock("warden-password-reset-store", readResetRecords);
    const record = records.find(item => item.token_hash === tokenHash);
    if (!record || record.used || record.delivery_status === "pending" ||
        !Number.isFinite(Date.parse(record.expires_at)) ||
        Date.parse(record.expires_at) <= Date.now()) {
        return null;
    }
    return record;
}

async function requestWardenPasswordReset(req, res) {
    try {
        if (isRateLimited(req, "forgot-password", 8)) {
            return res.status(429).json({ success: false, message: "Too many requests. Please try again later." });
        }

        const email = String(req.body.email || "").trim().toLowerCase();
        if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(200).json({ success: true, message: GENERIC_REQUEST_MESSAGE });
        }

        const appUrl = getResetLinkBase();
        const wardens = await readCSV(wardenCsv);
        const warden = wardens.find(record =>
            String(record.email || "").trim().toLowerCase() === email && isEligibleWarden(record)
        );

        if (warden) {
            const rawToken = crypto.randomBytes(32).toString("hex");
            const tokenHash = hashResetToken(rawToken);
            const now = Date.now();
            const expiresAt = new Date(now + RESET_EXPIRY_MS).toISOString();
            const resetLinkUrl = new URL("/warden-reset-password.html", appUrl);
            resetLinkUrl.searchParams.set("token", rawToken);
            let shouldSendEmail = false;

            await withLock("warden-password-reset-store", () => {
                const records = readResetRecords();
                const lastRequest = records.find(record =>
                    record.email === email &&
                    Number.isFinite(Date.parse(record.created_at)) &&
                    now - Date.parse(record.created_at) < REQUEST_COOLDOWN_MS
                );

                if (!lastRequest) {
                    const retainedRecords = records.filter(record =>
                        Number.isFinite(Date.parse(record.expires_at)) &&
                        Date.parse(record.expires_at) > now
                    );
                    retainedRecords.push({
                        token_hash: tokenHash,
                        email,
                        expires_at: expiresAt,
                        used: false,
                        created_at: new Date(now).toISOString(),
                        delivery_status: "sent",
                        sent_at: new Date(now).toISOString()
                    });
                    saveResetRecords(retainedRecords);
                    shouldSendEmail = true;
                }
            });

            if (shouldSendEmail) {
                try {
                    await sendWardenPasswordResetEmail({ email, resetLink: resetLinkUrl.toString() });
                } catch (emailError) {
                    await withLock("warden-password-reset-store", () => {
                        const records = readResetRecords();
                        saveResetRecords(records.filter(item => item.token_hash !== tokenHash));
                    });
                    console.error("Could not send Warden password reset email:", {
                        code: emailError.code || null,
                        command: emailError.command || null,
                        responseCode: emailError.responseCode || null
                    });
                    return res.status(503).json({
                        success: false,
                        message: "Unable to send the password reset email. Please try again later or contact the Hostel Administration Office."
                    });
                }
                await withLock("warden-password-reset-store", () => {
                    const records = readResetRecords();
                    saveResetRecords(records.filter(item =>
                        item.email !== email || item.token_hash === tokenHash
                    ));
                });
            }
        }

        return res.status(200).json({ success: true, message: GENERIC_REQUEST_MESSAGE });
    } catch (error) {
        console.error("Warden password reset request error:", error);
        return res.status(503).json({
            success: false,
            message: "Password recovery is temporarily unavailable. Please try again later."
        });
    }
}

async function verifyWardenPasswordReset(req, res) {
    try {
        if (isRateLimited(req, "verify-reset", 20)) {
            return res.status(429).json({ success: false, message: "Too many requests. Please try again later." });
        }
        const token = String(req.body.token || "").trim();
        if (!token || !await findValidResetRecord(token)) {
            return sendInvalidToken(res);
        }
        return res.status(200).json({ success: true });
    } catch (error) {
        console.error("Warden reset token verification error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to verify this reset link. Please try again later."
        });
    }
}

async function completeWardenPasswordReset(req, res) {
    try {
        if (isRateLimited(req, "complete-reset", 10)) {
            return res.status(429).json({ success: false, message: "Too many attempts. Please try again later." });
        }

        const token = String(req.body.token || "").trim();
        const newPassword = String(req.body.newPassword || "");
        const confirmPassword = String(req.body.confirmPassword || "");
        if (!token) {
            return sendInvalidToken(res);
        }
        const passwordError = getWardenPasswordValidationMessage(newPassword);
        if (passwordError) {
            return res.status(400).json({
                success: false,
                message: passwordError
            });
        }
        if (newPassword !== confirmPassword) {
            return res.status(400).json({ success: false, message: "Passwords do not match." });
        }

        const tokenHash = hashResetToken(token);
        await withLock("warden-password-reset-store", async () => {
            const records = readResetRecords();
            const recordIndex = records.findIndex(item => item.token_hash === tokenHash);
            const record = records[recordIndex];
            if (!record || record.used || record.delivery_status === "pending" ||
                !Number.isFinite(Date.parse(record.expires_at)) ||
                Date.parse(record.expires_at) <= Date.now()) {
                const error = new Error(INVALID_TOKEN_MESSAGE);
                error.statusCode = 400;
                throw error;
            }

            const wardens = await readCSV(wardenCsv);
            const wardenIndex = wardens.findIndex(warden =>
                String(warden.email || "").trim().toLowerCase() === record.email &&
                isEligibleWarden(warden)
            );
            if (wardenIndex === -1) {
                const error = new Error(INVALID_TOKEN_MESSAGE);
                error.statusCode = 400;
                throw error;
            }

            const previousRecords = records.map(item => ({ ...item }));
            records[recordIndex].used = true;
            records[recordIndex].used_at = new Date().toISOString();
            saveResetRecords(records);

            const temporaryCsv = `${wardenCsv}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
            try {
                wardens[wardenIndex].password = await bcrypt.hash(newPassword, 10);
                await writeCSV(temporaryCsv, wardenHeader, wardens);
                await fs.promises.rename(temporaryCsv, wardenCsv);
            } catch (error) {
                saveResetRecords(previousRecords);
                throw error;
            } finally {
                if (fs.existsSync(temporaryCsv)) {
                    fs.unlinkSync(temporaryCsv);
                }
            }
        });

        return res.status(200).json({
            success: true,
            message: "Password Changed Successfully"
        });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        console.error("Warden password reset error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to update your password. Please try again later."
        });
    }
}

module.exports = {
    requestWardenPasswordReset,
    verifyWardenPasswordReset,
    completeWardenPasswordReset,
    isPasswordStrong,
    hashResetToken
};
