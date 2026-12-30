const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcrypt");
const { readCSV } = require("../services/csvService");
const { sendPasswordResetEmail } = require("../services/emailService");
const { updateStudentsAtomically } = require("./authController");
const { withLock } = require("../services/asyncLock");
const { getPasswordValidationMessage } = require("../services/passwordValidation");

const studentsCsv = path.join(__dirname, "../database/students.csv");
const resetStore = path.join(__dirname, "../database/student_password_resets.json");
const RESET_EXPIRY_MS = 15 * 60 * 1000;
const RESET_COOLDOWN_MS = 60 * 1000;
const GENERIC_REQUEST_MESSAGE =
    "If an account is registered with that email address, a password reset link will be sent shortly. Check your inbox and spam folder.";

function readResetRecords() {
    if (!fs.existsSync(resetStore)) {
        return [];
    }

    const records = JSON.parse(fs.readFileSync(resetStore, "utf8"));
    if (!Array.isArray(records)) {
        throw new Error("Student password reset store must contain an array.");
    }
    return records;
}

function saveResetRecords(records) {
    fs.mkdirSync(path.dirname(resetStore), { recursive: true });
    const temporaryFile = `${resetStore}.${process.pid}.tmp`;
    fs.writeFileSync(temporaryFile, JSON.stringify(records, null, 2), "utf8");
    fs.renameSync(temporaryFile, resetStore);
}

function isPrivateIpv4(hostname) {
    const octets = hostname.split(".").map(Number);
    if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
        return false;
    }

    return octets[0] === 10 ||
        (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
        (octets[0] === 192 && octets[1] === 168);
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
    const localDevelopmentHost = appUrl.hostname === "localhost" ||
        appUrl.hostname === "127.0.0.1" ||
        isPrivateIpv4(appUrl.hostname);
    if (appUrl.protocol !== "https:" &&
        (process.env.NODE_ENV === "production" || !localDevelopmentHost)) {
        throw new Error("APP_BASE_URL must use HTTPS except for localhost or a private LAN address in development.");
    }
    return appUrl;
}

const requestStudentPasswordReset = async (req, res) => {
    try {
        const email = String(req.body.email || "").trim().toLowerCase();
        if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(200).json({ success: true, message: GENERIC_REQUEST_MESSAGE });
        }

        const appUrl = getResetLinkBase();
        const students = await readCSV(studentsCsv);
        const student = students.find(
            record => String(record.email || "").trim().toLowerCase() === email
        );

        if (student) {
            const rawToken = crypto.randomBytes(32).toString("hex");
            const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
            const now = Date.now();
            const expiresAt = new Date(now + RESET_EXPIRY_MS).toISOString();
            const resetLinkUrl = new URL("/student-forget-password.html", appUrl);
            resetLinkUrl.searchParams.set("token", rawToken);

            let shouldSendEmail = false;
            await withLock("student-password-reset-store", async () => {
                const records = readResetRecords();
                const lastRequest = records.find(record =>
                    record.email === email &&
                    Number.isFinite(Date.parse(record.created_at)) &&
                    now - Date.parse(record.created_at) < RESET_COOLDOWN_MS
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
                    await sendPasswordResetEmail({
                        name: student.full_name || "Student",
                        email,
                        resetLink: resetLinkUrl.toString(),
                        role: "student",
                        expiresInMinutes: 15
                    });
                } catch (emailError) {
                    await withLock("student-password-reset-store", async () => {
                        const records = readResetRecords();
                        saveResetRecords(records.filter(item => item.token_hash !== tokenHash));
                    });
                    console.error("Could not send Student password reset email:", {
                        code: emailError.code || null,
                        command: emailError.command || null,
                        responseCode: emailError.responseCode || null
                    });
                    return res.status(503).json({
                        success: false,
                        message: "Unable to send the password reset email. Please try again later or contact the Hostel Administration Office."
                    });
                }
                await withLock("student-password-reset-store", async () => {
                    const records = readResetRecords();
                    saveResetRecords(records.filter(item =>
                        item.email !== email || item.token_hash === tokenHash
                    ));
                });
            }
        }

        return res.status(200).json({ success: true, message: GENERIC_REQUEST_MESSAGE });
    } catch (error) {
        console.error("Student password reset request error:", error);
        return res.status(503).json({
            success: false,
            message: "Password recovery is temporarily unavailable. Please try again later."
        });
    }
};

const verifyStudentPasswordReset = async (req, res) => {
    try {
        const token = String(req.body.token || "").trim();
        if (!token) {
            return res.status(400).json({
                success: false,
                message: "This reset link is invalid or has expired. Request a new link."
            });
        }

        const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
        const records = readResetRecords();
        const record = records.find(item => item.token_hash === tokenHash);
        if (!record || record.used || record.delivery_status === "pending" ||
            Date.parse(record.expires_at) <= Date.now()) {
            return res.status(400).json({
                success: false,
                message: "This reset link is invalid or has expired. Request a new link."
            });
        }

        return res.status(200).json({ success: true });
    } catch (error) {
        console.error("Student reset token verification error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to verify this reset link. Please try again later."
        });
    }
};

const completeStudentPasswordReset = async (req, res) => {
    try {
        const token = String(req.body.token || "").trim();
        const newPassword = String(req.body.newPassword || "");
        const confirmPassword = String(req.body.confirmPassword || "");

        if (!token) {
            return res.status(400).json({
                success: false,
                message: "This reset link is invalid or has expired. Request a new link."
            });
        }
        const passwordError = getPasswordValidationMessage(newPassword);
        if (passwordError) {
            return res.status(400).json({
                success: false,
                message: passwordError
            });
        }
        if (newPassword !== confirmPassword) {
            return res.status(400).json({
                success: false,
                message: "Passwords do not match."
            });
        }

        const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
        await withLock("student-password-reset-store", async () => {
            const records = readResetRecords();
            const recordIndex = records.findIndex(item => item.token_hash === tokenHash);
            const record = records[recordIndex];
            if (!record || record.used || record.delivery_status === "pending" ||
                Date.parse(record.expires_at) <= Date.now()) {
                const error = new Error("This reset link is invalid or has expired. Request a new link.");
                error.statusCode = 400;
                throw error;
            }

            const students = await readCSV(studentsCsv);
            const studentIndex = students.findIndex(student =>
                String(student.email || "").trim().toLowerCase() === record.email
            );
            if (studentIndex === -1) {
                const error = new Error("This reset link is invalid or has expired. Request a new link.");
                error.statusCode = 400;
                throw error;
            }

            records[recordIndex].used = true;
            records[recordIndex].used_at = new Date().toISOString();
            saveResetRecords(records);

            students[studentIndex].password = await bcrypt.hash(newPassword, 10);
            await updateStudentsAtomically(students);
        });

        return res.status(200).json({
            success: true,
            message: "Your password has been updated. You can now log in."
        });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        console.error("Student password reset error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to update your password. Please try again later."
        });
    }
};

module.exports = {
    requestStudentPasswordReset,
    verifyStudentPasswordReset,
    completeStudentPasswordReset
};
