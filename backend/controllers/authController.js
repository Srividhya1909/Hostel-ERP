const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const { readCSV, writeCSV } = require("../services/csvService");
const { sendPasswordResetEmail } = require("../services/emailService");
const fs = require("fs");
const { withLock } = require("../services/asyncLock");

const studentsCsv = path.join(__dirname, "../database/students.csv");
const registrationsCsv = path.join(__dirname, "../database/registrations.csv");
const wardenCsv = path.join(__dirname, "../database/warden.csv");
const adminCsv = path.join(__dirname, "../database/admin.csv");
const {
    STATIC_ADMIN,
    staticAdminRecord,
    isStaticAdminId,
    verifyStaticAdminPassword,
    saveStaticAdminPasswordHash
} = require("../config/adminCredentials");
const gatekeeperCsv = path.join(__dirname, "../database/gatekeeper.csv");
const auditCsv = path.join(__dirname, "../database/audit_logs.csv");
const passwordResetsJson = path.join(__dirname, "../database/password_resets.json");

const studentHeaders = [
    { id: "admission_no", title: "admission_no" },
    { id: "roll_no", title: "roll_no" },
    { id: "full_name", title: "full_name" },
    { id: "email", title: "email" },
    { id: "phone_no", title: "phone_no" },
    { id: "department", title: "department" },
    { id: "year", title: "year" },
    { id: "parents_phone", title: "parents_phone" },
    { id: "password", title: "password" },
    { id: "address", title: "address" },
    { id: "id_proof", title: "id_proof" },
    { id: "passport_photo", title: "passport_photo" },
    { id: "room_no", title: "room_no" },
    { id: "status", title: "status" },
    { id: "approved_by", title: "approved_by" },
    { id: "approved_date", title: "approved_date" },
    { id: "created_at", title: "created_at" },
    { id: "rejection_reason", title: "rejection_reason" }
];

const wardenHeaders = [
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

// Helper to atomically update students.csv and registrations.csv together
async function updateStudentsAtomically(studentsList) {
    await writeCSV(studentsCsv, studentHeaders, studentsList);
    try {
        await writeCSV(registrationsCsv, studentHeaders, studentsList);
    } catch (e) {
        console.warn("Could not sync registrations.csv:", e.message);
    }
}

// Helper to read and write password resets JSON
function getPasswordResets() {
    if (!fs.existsSync(passwordResetsJson)) {
        return [];
    }
    const data = fs.readFileSync(passwordResetsJson, "utf8");
    const resets = JSON.parse(data || "[]");
    if (!Array.isArray(resets)) {
        throw new Error("Password reset store must contain an array.");
    }
    return resets;
}

function savePasswordResets(resets) {
    const dir = path.dirname(passwordResetsJson);
    fs.mkdirSync(dir, { recursive: true });
    const temporaryFile = `${passwordResetsJson}.${process.pid}.tmp`;
    try {
        fs.writeFileSync(temporaryFile, JSON.stringify(resets, null, 2), "utf8");
        fs.renameSync(temporaryFile, passwordResetsJson);
    } finally {
        if (fs.existsSync(temporaryFile)) {
            fs.unlinkSync(temporaryFile);
        }
    }
}

async function writeAdminAudit(adminId, action) {
    try {
        let rows = fs.existsSync(auditCsv) ? await readCSV(auditCsv) : [];
        rows.unshift({ id: `AUD-${Date.now()}`, admin_id: adminId, action, entity: 'admin', entity_id: adminId, details: `Admin ${action.toLowerCase()}`, created_at: new Date().toISOString() });
        const headers = Object.keys(rows[0] || {}).map(k => ({ id: k, title: k }));
        await writeCSV(auditCsv, headers, rows.slice(0, 2000));
    } catch (e) { console.error('Admin audit error:', e.message); }
}

const loginUnified = async (req, res) => {
    try {
        const identifier = (req.body.username || req.body.login_id || req.body.employee_id || req.body.admin_id || req.body.gatekeeper_id || req.body.email || "").trim().toLowerCase();
        const password = req.body.password || "";
        const role = (req.body.role || "").trim().toLowerCase();

        if (!identifier || !password) {
            return res.status(400).json({
                success: false,
                message: "Username / ID and password are required."
            });
        }

        // 1. Check Student
        if (!role || role === "student") {
            const students = await readCSV(studentsCsv);
            const student = students.find(s =>
                String(s.admission_no || "").trim().toLowerCase() === identifier ||
                String(s.roll_no || "").trim().toLowerCase() === identifier ||
                String(s.email || "").trim().toLowerCase() === identifier
            );

            if (student) {
                let match = false;
                if (student.password.startsWith("$2b$") || student.password.startsWith("$2a$")) {
                    match = await bcrypt.compare(password, student.password);
                } else {
                    match = student.password === password;
                }

                if (match) {
                    const status = (student.status || "").trim().toLowerCase();
                    if (status === "inactive") {
                        return res.status(403).json({ success: false, message: "This student account is inactive." });
                    }
                    if (status === "pending") {
                        return res.status(403).json({
                            success: false,
                            status: "Pending",
                            message: "Your registration is awaiting warden approval."
                        });
                    }
                    if (status === "rejected") {
                        return res.status(403).json({
                            success: false,
                            status: "Rejected",
                            message: "Your registration was rejected. Please contact the hostel office."
                        });
                    }
                    if (status !== "approved") {
                        return res.status(403).json({
                            success: false,
                            message: "Account not approved."
                        });
                    }

                    const { password: _, ...safeStudent } = student;
                    return res.status(200).json({
                        success: true,
                        role: "student",
                        message: "Student login successful",
                        student: safeStudent,
                        user: safeStudent
                    });
                }
            }
        }

        // 2. Check Warden
        if (!role || role === "warden") {
            const wardens = await readCSV(wardenCsv);
            const warden = wardens.find(w =>
                String(w.employee_id || "").trim().toLowerCase() === identifier ||
                String(w.email || "").trim().toLowerCase() === identifier
            );

            if (warden) {
                let match = false;
                if (warden.password.startsWith("$2b$") || warden.password.startsWith("$2a$")) {
                    match = await bcrypt.compare(password, warden.password);
                } else {
                    match = warden.password === password;
                }

                if (match) {
                    const wardenStatus = String(warden.status || "Active").trim().toLowerCase();
                    if (wardenStatus === "pending" || wardenStatus === "awaiting approval") {
                        return res.status(403).json({ success: false, message: "Your warden registration is still awaiting Admin approval." });
                    }
                    if (wardenStatus === "rejected" || wardenStatus === "declined") {
                        return res.status(403).json({
                            success: false,
                            message: warden.rejection_reason
                                ? `Your warden registration was rejected: ${warden.rejection_reason}`
                                : "Your warden registration was rejected by the Admin."
                        });
                    }
                    if (wardenStatus === "inactive") {
                        return res.status(403).json({ success: false, message: "This warden account is inactive." });
                    }
                    const { password: _, ...safeWarden } = warden;
                    return res.status(200).json({
                        success: true,
                        role: "warden",
                        message: "Warden login successful",
                        warden: safeWarden,
                        user: safeWarden
                    });
                }
            }
        }

        // 3. Check Admin
        if (!role || role === "admin") {

            // 3a. The one shared, static admin login for the portal.
            if (await verifyStaticAdminPassword(identifier, password)) {
                const safeAdmin = staticAdminRecord();
                await writeAdminAudit(safeAdmin.admin_id, "LOGIN");
                return res.status(200).json({
                    success: true,
                    role: "admin",
                    message: "Admin login successful",
                    admin: safeAdmin,
                    user: safeAdmin
                });
            }

            if (isStaticAdminId(identifier)) {
                return res.status(401).json({
                    success: false,
                    message: "Invalid ID or password."
                });
            }
        }

        // 4. Check Gatekeeper
        if (!role || role === "gatekeeper" || role === "security") {
            const gatekeepers = await readCSV(gatekeeperCsv);
            const gatekeeper = gatekeepers.find(g =>
                String(g.gatekeeper_id || "").trim().toLowerCase() === identifier ||
                String(g.phone_no || "").trim().toLowerCase() === identifier
            );

            if (gatekeeper) {
                let match = false;
                if (gatekeeper.password.startsWith("$2b$") || gatekeeper.password.startsWith("$2a$")) {
                    match = await bcrypt.compare(password, gatekeeper.password);
                } else {
                    match = gatekeeper.password === password;
                }

                if (match) {
                    if (String(gatekeeper.status || "Active").toLowerCase() === "inactive") {
                        return res.status(403).json({ success: false, message: "This security account is inactive." });
                    }
                    const { password: _, ...safeGatekeeper } = gatekeeper;
                    return res.status(200).json({
                        success: true,
                        role: "gatekeeper",
                        message: "Gatekeeper login successful",
                        gatekeeper: safeGatekeeper,
                        user: safeGatekeeper
                    });
                }
            }
        }

        return res.status(401).json({
            success: false,
            message: "Invalid ID or password."
        });

    } catch (error) {
        console.error("Auth login error:", error);
        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

function getPasswordResetBaseUrl() {
    const developmentUrl = process.env.NODE_ENV === "production" ? "" : "http://localhost:3000";
    const configuredUrl = String(process.env.APP_BASE_URL || developmentUrl).trim();
    if (!configuredUrl) {
        throw new Error("APP_BASE_URL is not configured.");
    }

    const appUrl = new URL(configuredUrl);
    if (!["http:", "https:"].includes(appUrl.protocol) ||
        (process.env.NODE_ENV === "production" && appUrl.protocol !== "https:") ||
        appUrl.username || appUrl.password) {
        throw new Error("APP_BASE_URL must be a credential-free HTTPS URL in production.");
    }
    return appUrl;
}

// ============================================================
// FORGOT PASSWORD
// ============================================================

const forgotPassword = async (req, res) => {
    try {
        const email = String(req.body.email || "").trim().toLowerCase();
        const identifier = String(req.body.identifier || req.body.username || "").trim().toLowerCase();
        const role = String(req.body.role || "student").trim().toLowerCase();

        if (!email && !identifier) {
            return res.status(400).json({
                success: false,
                message: "Account ID and registered email address are required."
            });
        }

        let user = null;
        if (role === "admin") {
            const admins = await readCSV(adminCsv);
            const admin = admins.length === 1 ? admins[0] : null;
            if (identifier === String(STATIC_ADMIN.admin_id).trim().toLowerCase() &&
                admin &&
                String(admin.admin_id || "").trim().toLowerCase() === identifier &&
                String(admin.email || "").trim().toLowerCase() === email) {
                user = admin;
            }
        } else if (role === "warden") {
            const wardens = await readCSV(wardenCsv);
            user = wardens.find(w =>
                (String(w.email || "").trim().toLowerCase() === (email || identifier) ||
                    String(w.employee_id || "").trim().toLowerCase() === (identifier || email)) &&
                (!email || String(w.email || "").trim().toLowerCase() === email)
            );
        } else if (role === "student") {
            const students = await readCSV(studentsCsv);
            user = students.find(s =>
                (String(s.email || "").trim().toLowerCase() === (email || identifier) ||
                    String(s.admission_no || "").trim().toLowerCase() === (identifier || email) ||
                    String(s.roll_no || "").trim().toLowerCase() === (identifier || email)) &&
                (!email || String(s.email || "").trim().toLowerCase() === email)
            );
        } else {
            return res.status(400).json({
                success: false,
                message: "Password recovery is not available for this account type."
            });
        }

        if (user && user.email) {
            const userEmail = String(user.email).trim().toLowerCase();
            const rawToken = crypto.randomBytes(32).toString("hex");
            const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
            const expiresInMinutes = 30;
            const now = Date.now();
            const appUrl = getPasswordResetBaseUrl();
            const expiresAt = new Date(now + expiresInMinutes * 60 * 1000).toISOString();
            const resetUrl = new URL("/forget_password.html", appUrl);
            resetUrl.searchParams.set("token", rawToken);
            resetUrl.searchParams.set("role", role);
            let shouldSendEmail = false;

            await withLock("generic-password-reset-store", () => {
                const resets = getPasswordResets();
                const recentRequest = resets.find(record =>
                    record.email === userEmail &&
                    record.role === role &&
                    Number.isFinite(Date.parse(record.created_at)) &&
                    now - Date.parse(record.created_at) < 60 * 1000
                );
                if (!recentRequest) {
                    const retainedRecords = resets.filter(record =>
                        Number.isFinite(Date.parse(record.expires_at)) &&
                        Date.parse(record.expires_at) > now
                    );
                    retainedRecords.push({
                        token_hash: tokenHash,
                        email: userEmail,
                        role,
                        expires_at: expiresAt,
                        used: false,
                        created_at: new Date(now).toISOString(),
                        delivery_status: "sent",
                        sent_at: new Date(now).toISOString()
                    });
                    savePasswordResets(retainedRecords);
                    shouldSendEmail = true;
                }
            });

            if (shouldSendEmail) {
                try {
                    await sendPasswordResetEmail({
                        name: user.full_name || user.name ||
                            (role === "warden" ? "Warden" : role === "admin" ? "Administrator" : "Student"),
                        email: userEmail,
                        resetLink: resetUrl.toString(),
                        role,
                        expiresInMinutes
                    });
                } catch (emailErr) {
                    await withLock("generic-password-reset-store", () => {
                        const resets = getPasswordResets();
                        savePasswordResets(resets.filter(record => record.token_hash !== tokenHash));
                    });
                    console.error("Could not send password reset email:", {
                        code: emailErr.code || null,
                        command: emailErr.command || null,
                        responseCode: emailErr.responseCode || null
                    });
                    return res.status(503).json({
                        success: false,
                        message: "Unable to send the password reset email. Please check the email service configuration and try again."
                    });
                }
                await withLock("generic-password-reset-store", () => {
                    const resets = getPasswordResets();
                    savePasswordResets(resets.filter(record =>
                        record.email !== userEmail ||
                        record.role !== role ||
                        record.token_hash === tokenHash
                    ));
                });
            }
        }

        return res.status(200).json({
            success: true,
            message: "If your registered email address is found in our database, a password reset email has been sent."
        });

    } catch (error) {
        console.error("Forgot password error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error processing password reset request."
        });
    }
};

// ============================================================
// VERIFY RESET TOKEN
// ============================================================

const verifyResetToken = async (req, res) => {
    try {
        const token = String((req.query && req.query.token) || (req.body && req.body.token) || "").trim();
        const role = String((req.query && req.query.role) || (req.body && req.body.role) || "").trim().toLowerCase();

        if (!token) {
            return res.status(400).json({
                success: false,
                message: "Password reset token is required."
            });
        }

        const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
        const resets = getPasswordResets();

        const match = resets.find(r => r.token_hash === tokenHash);

        if (!match) {
            return res.status(400).json({
                success: false,
                message: "Invalid or expired password reset link."
            });
        }

        if (match.used || match.delivery_status === "pending") {
            return res.status(400).json({
                success: false,
                message: "This password reset link has already been used. Please request a new one."
            });
        }

        if (!Number.isFinite(Date.parse(match.expires_at)) ||
            Date.parse(match.expires_at) <= Date.now()) {
            return res.status(400).json({
                success: false,
                message: "This password reset link has expired. Please request a new one."
            });
        }

        if (role && match.role && match.role.toLowerCase() !== role) {
            return res.status(400).json({
                success: false,
                message: "Invalid token for the requested role."
            });
        }

        return res.status(200).json({
            success: true,
            message: "Token is valid.",
            email: match.email,
            role: match.role
        });

    } catch (error) {
        console.error("Verify reset token error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error verifying token."
        });
    }
};

// ============================================================
// RESET PASSWORD
// ============================================================

const resetPassword = async (req, res) => {
    try {
        const { token, newPassword, confirmPassword, password } = req.body;
        const pass = newPassword || password;
        const role = String(req.body.role || "").trim().toLowerCase();

        if (!token) {
            return res.status(400).json({
                success: false,
                message: "Password reset token is required."
            });
        }

        if (!pass || pass.length < 6) {
            return res.status(400).json({
                success: false,
                message: "Password must be at least 6 characters long."
            });
        }

        if (confirmPassword && pass !== confirmPassword) {
            return res.status(400).json({
                success: false,
                message: "Passwords do not match."
            });
        }

        const tokenHash = crypto.createHash("sha256").update(String(token).trim()).digest("hex");
        await withLock("generic-password-reset-store", async () => {
            const resets = getPasswordResets();
            const matchIndex = resets.findIndex(record => record.token_hash === tokenHash);
            const resetRecord = resets[matchIndex];
            if (!resetRecord || resetRecord.used ||
                resetRecord.delivery_status === "pending" ||
                !Number.isFinite(Date.parse(resetRecord.expires_at)) ||
                Date.parse(resetRecord.expires_at) <= Date.now()) {
                const error = new Error("Invalid or expired password reset link.");
                error.statusCode = 400;
                throw error;
            }

            const targetRole = String(resetRecord.role || "").toLowerCase();
            if (!["student", "warden", "admin"].includes(targetRole) ||
                (role && role !== targetRole)) {
                const error = new Error("Invalid token for the requested role.");
                error.statusCode = 400;
                throw error;
            }
            if (targetRole === "admin" && (!confirmPassword || pass !== confirmPassword)) {
                const error = new Error("Passwords do not match.");
                error.statusCode = 400;
                throw error;
            }
            if (targetRole === "admin" &&
                (Buffer.byteLength(pass, "utf8") > 72 ||
                    pass.length < 8 ||
                    !/[a-z]/.test(pass) ||
                    !/[A-Z]/.test(pass) ||
                    !/\d/.test(pass) ||
                    !/[^A-Za-z0-9]/.test(pass))) {
                const error = new Error("Use 8-72 bytes with uppercase and lowercase letters, a number, and a symbol.");
                error.statusCode = 400;
                throw error;
            }

            const userEmail = String(resetRecord.email || "").trim().toLowerCase();
            const hashedPassword = await bcrypt.hash(pass, 10);
            if (targetRole === "admin") {
                const admins = await readCSV(adminCsv);
                const admin = admins.length === 1 ? admins[0] : null;
                if (!admin ||
                    String(admin.admin_id || "").trim().toLowerCase() !== STATIC_ADMIN.admin_id ||
                    String(admin.email || "").trim().toLowerCase() !== userEmail) {
                    const error = new Error("Admin account not found.");
                    error.statusCode = 404;
                    throw error;
                }
                saveStaticAdminPasswordHash(hashedPassword);
            } else if (targetRole === "warden") {
                const wardens = await readCSV(wardenCsv);
                const wardenIndex = wardens.findIndex(warden =>
                    String(warden.email || "").trim().toLowerCase() === userEmail
                );
                if (wardenIndex === -1) {
                    const error = new Error("Warden account not found in database.");
                    error.statusCode = 404;
                    throw error;
                }
                wardens[wardenIndex].password = hashedPassword;
                await writeCSV(wardenCsv, wardenHeaders, wardens);
            } else {
                const students = await readCSV(studentsCsv);
                const studentIndex = students.findIndex(student =>
                    String(student.email || "").trim().toLowerCase() === userEmail
                );
                if (studentIndex === -1) {
                    const error = new Error("Student account not found in database.");
                    error.statusCode = 404;
                    throw error;
                }
                students[studentIndex].password = hashedPassword;
                await updateStudentsAtomically(students);
            }

            resets[matchIndex].used = true;
            resets[matchIndex].used_at = new Date().toISOString();
            savePasswordResets(resets);
        });

        return res.status(200).json({
            success: true,
            message: "Your password has been reset successfully. You can now login with your new password."
        });

    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        console.error("Reset password error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error resetting password."
        });
    }
};

module.exports = {
    loginUnified,
    forgotPassword,
    verifyResetToken,
    resetPassword,
    updateStudentsAtomically
};
