
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const fs = require("fs");

const { readCSV, writeCSV } = require("../services/csvService");
const { sendPasswordResetEmail } = require("../services/emailService");
const { withLock } = require("../services/asyncLock");

const studentsCsv = path.join(__dirname, "../database/students.csv");
const registrationsCsv = path.join(__dirname, "../database/registrations.csv");
const wardenCsv = path.join(__dirname, "../database/warden.csv");
const adminCsv = path.join(__dirname, "../database/admin.csv");
const gatekeeperCsv = path.join(__dirname, "../database/gatekeeper.csv");
const auditCsv = path.join(__dirname, "../database/audit_logs.csv");
const passwordResetsJson = path.join(__dirname, "../database/password_resets.json");

const {
    STATIC_ADMIN,
    staticAdminRecord,
    isStaticAdminId,
    verifyStaticAdminPassword,
    saveStaticAdminPasswordHash
} = require("../config/adminCredentials");

// MAIN student fields preserved. No admission_no.
const studentHeaders = [
    { id: "roll_no", title: "roll_no" },
    { id: "full_name", title: "full_name" },
    { id: "gender", title: "gender" },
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

// Keep MAIN student and registrations synchronisation logic.
async function updateStudentsAtomically(studentsList) {
    await writeCSV(studentsCsv, studentHeaders, studentsList);

    try {
        const registrations = fs.existsSync(registrationsCsv)
            ? await readCSV(registrationsCsv)
            : [];
        const studentsByRoll = new Map(studentsList
            .map(student => [String(student.roll_no || "").trim().toLowerCase(), student])
            .filter(([roll]) => Boolean(roll)));
        const mergedRegistrations = registrations.map(registration => {
            const student = studentsByRoll.get(
                String(registration.roll_no || "").trim().toLowerCase()
            );
            return student ? { ...registration, ...student } : registration;
        });
        await writeCSV(registrationsCsv, studentHeaders, mergedRegistrations);
    } catch (e) {
        console.warn("Could not sync registrations.csv:", e.message);
    }
}

// Read password reset records.
// Invalid JSON is reported instead of silently treating it as an empty store.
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

// Save reset records through a temporary file.
function savePasswordResets(resets) {
    const dir = path.dirname(passwordResetsJson);
    fs.mkdirSync(dir, { recursive: true });

    const temporaryFile = `${passwordResetsJson}.${process.pid}.tmp`;

    try {
        fs.writeFileSync(
            temporaryFile,
            JSON.stringify(resets, null, 2),
            "utf8"
        );

        fs.renameSync(temporaryFile, passwordResetsJson);
    } finally {
        if (fs.existsSync(temporaryFile)) {
            fs.unlinkSync(temporaryFile);
        }
    }
}

async function writeAdminAudit(adminId, action) {
    try {
        let rows = fs.existsSync(auditCsv)
            ? await readCSV(auditCsv)
            : [];

        rows.unshift({
            id: `AUD-${Date.now()}`,
            admin_id: adminId,
            action,
            entity: "admin",
            entity_id: adminId,
            details: `Admin ${action.toLowerCase()}`,
            created_at: new Date().toISOString()
        });

        const headers = Object.keys(rows[0] || {}).map(key => ({
            id: key,
            title: key
        }));

        await writeCSV(auditCsv, headers, rows.slice(0, 2000));
    } catch (e) {
        console.error("Admin audit error:", e.message);
    }
}

// Supports legacy plaintext passwords and bcrypt hashes.
async function verifyPassword(plainPassword, storedPassword) {
    const stored = String(storedPassword || "");

    if (stored.startsWith("$2a$") || stored.startsWith("$2b$") ||
        stored.startsWith("$2y$")) {
        return bcrypt.compare(String(plainPassword), stored);
    }

    return stored === String(plainPassword);
}

// ============================================================
// UNIFIED LOGIN
// ============================================================

const loginUnified = async (req, res) => {
    try {
        const body = req.body || {};

        const identifier = String(
            body.username ||
            body.login_id ||
            body.employee_id ||
            body.admin_id ||
            body.gatekeeper_id ||
            body.email ||
            ""
        ).trim().toLowerCase();

        const password = String(body.password || "");
        const role = String(body.role || "").trim().toLowerCase();

        if (!identifier || !password) {
            return res.status(400).json({
                success: false,
                message: "Username / ID and password are required."
            });
        }

        // 1. STUDENT LOGIN
        // MAIN functionality: roll number or email only.
        if (!role || role === "student") {
            const students = await readCSV(studentsCsv);

            const student = students.find(s =>
                String(s.roll_no || "").trim().toLowerCase() === identifier ||
                String(s.email || "").trim().toLowerCase() === identifier
            );

            if (student && await verifyPassword(password, student.password)) {
                const status = String(student.status || "")
                    .trim()
                    .toLowerCase();

                if (status === "inactive") {
                    return res.status(403).json({
                        success: false,
                        message: "This student account is inactive."
                    });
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

        // 2. WARDEN LOGIN
        if (!role || role === "warden") {
            const wardens = await readCSV(wardenCsv);

            const warden = wardens.find(w =>
                String(w.employee_id || "").trim().toLowerCase() === identifier ||
                String(w.email || "").trim().toLowerCase() === identifier
            );

            if (warden && await verifyPassword(password, warden.password)) {
                const status = String(warden.status || "Active")
                    .trim()
                    .toLowerCase();

                if (status === "pending" || status === "awaiting approval") {
                    return res.status(403).json({
                        success: false,
                        message: "Your warden registration is still awaiting Admin approval."
                    });
                }

                if (status === "rejected" || status === "declined") {
                    return res.status(403).json({
                        success: false,
                        message: warden.rejection_reason
                            ? `Your warden registration was rejected: ${warden.rejection_reason}`
                            : "Your warden registration was rejected by the Admin."
                    });
                }

                if (status === "inactive") {
                    return res.status(403).json({
                        success: false,
                        message: "This warden account is inactive."
                    });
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

        // 3. ADMIN LOGIN
        if (!role || role === "admin") {

            // 3A. Shared static admin.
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

            // Prevent a failed static-admin login from falling through
            // to a possible duplicate static ID in admin.csv.
            if (isStaticAdminId(identifier)) {
                return res.status(401).json({
                    success: false,
                    message: "Invalid ID or password."
                });
            }

            // 3B. MAIN individual admin login.
            const admins = await readCSV(adminCsv);

            const admin = admins.find(a =>
                String(a.admin_id || "").trim().toLowerCase() === identifier ||
                String(a.email || "").trim().toLowerCase() === identifier
            );

            if (admin && await verifyPassword(password, admin.password)) {
                if (String(admin.status || "").trim().toLowerCase() === "inactive") {
                    return res.status(403).json({
                        success: false,
                        message: "This admin account is inactive."
                    });
                }

                const { password: _, ...safeAdmin } = admin;

                await writeAdminAudit(admin.admin_id || identifier, "LOGIN");

                return res.status(200).json({
                    success: true,
                    role: "admin",
                    message: "Admin login successful",
                    admin: safeAdmin,
                    user: safeAdmin
                });
            }
        }

        // 4. GATEKEEPER LOGIN
        if (!role || role === "gatekeeper" || role === "security") {
            const gatekeepers = await readCSV(gatekeeperCsv);

            const gatekeeper = gatekeepers.find(g =>
                String(g.gatekeeper_id || "").trim().toLowerCase() === identifier ||
                String(g.phone_no || "").trim().toLowerCase() === identifier
            );

            if (gatekeeper &&
                await verifyPassword(password, gatekeeper.password)) {

                if (String(gatekeeper.status || "Active")
                    .trim().toLowerCase() === "inactive") {
                    return res.status(403).json({
                        success: false,
                        message: "This security account is inactive."
                    });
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

// ============================================================
// PASSWORD RESET BASE URL
// ============================================================

function getPasswordResetBaseUrl() {
    const developmentUrl =
        process.env.NODE_ENV === "production"
            ? ""
            : "http://localhost:3000";

    const configuredUrl = String(
        process.env.APP_BASE_URL || developmentUrl
    ).trim();

    if (!configuredUrl) {
        throw new Error("APP_BASE_URL is not configured.");
    }

    const appUrl = new URL(configuredUrl);

    if (
        !["http:", "https:"].includes(appUrl.protocol) ||
        (process.env.NODE_ENV === "production" &&
            appUrl.protocol !== "https:") ||
        appUrl.username ||
        appUrl.password
    ) {
        throw new Error(
            "APP_BASE_URL must be a credential-free HTTPS URL in production."
        );
    }

    return appUrl;
}

// ============================================================
// FORGOT PASSWORD
// Student, Warden and Static Admin
// ============================================================

const forgotPassword = async (req, res) => {
    try {
        const body = req.body || {};

        const email = String(body.email || "").trim().toLowerCase();
        const identifier = String(
            body.identifier || body.username || ""
        ).trim().toLowerCase();

        const role = String(body.role || "student")
            .trim()
            .toLowerCase();

        if (!email && !identifier) {
            return res.status(400).json({
                success: false,
                message: "Account ID and registered email address are required."
            });
        }

        let user = null;

        // Static admin recovery only.
        // Individual admin accounts continue to use MAIN login.
        if (role === "admin") {
            const admins = await readCSV(adminCsv);
            const admin = admins.length === 1 ? admins[0] : null;

            if (
                identifier === String(STATIC_ADMIN.admin_id)
                    .trim()
                    .toLowerCase() &&
                admin &&
                String(admin.admin_id || "").trim().toLowerCase() ===
                    identifier &&
                String(admin.email || "").trim().toLowerCase() === email
            ) {
                user = admin;
            }

        } else if (role === "warden") {
            const wardens = await readCSV(wardenCsv);

            user = wardens.find(w => {
                const registeredEmail =
                    String(w.email || "").trim().toLowerCase();

                const employeeId =
                    String(w.employee_id || "").trim().toLowerCase();

                return (
                    (registeredEmail === (email || identifier) ||
                        employeeId === (identifier || email)) &&
                    (!email || registeredEmail === email)
                );
            });

        } else if (role === "student") {
            const students = await readCSV(studentsCsv);

            // MAIN student identifiers: email or roll number.
            // No admission-number recovery.
            user = students.find(s => {
                const registeredEmail =
                    String(s.email || "").trim().toLowerCase();

                const rollNo =
                    String(s.roll_no || "").trim().toLowerCase();

                return (
                    (registeredEmail === (email || identifier) ||
                        rollNo === (identifier || email)) &&
                    (!email || registeredEmail === email)
                );
            });

        } else {
            return res.status(400).json({
                success: false,
                message: "Password recovery is not available for this account type."
            });
        }

        if (user && user.email) {
            const userEmail = String(user.email).trim().toLowerCase();

            const rawToken = crypto.randomBytes(32).toString("hex");
            const tokenHash = crypto
                .createHash("sha256")
                .update(rawToken)
                .digest("hex");

            const expiresInMinutes = 30;
            const now = Date.now();

            const expiresAt = new Date(
                now + expiresInMinutes * 60 * 1000
            ).toISOString();

            const appUrl = getPasswordResetBaseUrl();
            const resetUrl = new URL("/forget_password.html", appUrl);

            resetUrl.searchParams.set("token", rawToken);
            resetUrl.searchParams.set("role", role);

            let shouldSendEmail = false;

            // Protect reset records and enforce a 60-second cooldown.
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
                        delivery_status: "pending"
                    });

                    savePasswordResets(retainedRecords);
                    shouldSendEmail = true;
                }
            });

            if (shouldSendEmail) {
                try {
                    await sendPasswordResetEmail({
                        name: user.full_name ||
                            user.name ||
                            (role === "warden"
                                ? "Warden"
                                : role === "admin"
                                    ? "Administrator"
                                    : "Student"),
                        email: userEmail,
                        resetLink: resetUrl.toString(),
                        role,
                        expiresInMinutes
                    });

                } catch (emailErr) {
                    // Invalidate the token if delivery fails.
                    await withLock(
                        "generic-password-reset-store",
                        () => {
                            const resets = getPasswordResets();

                            savePasswordResets(
                                resets.filter(record =>
                                    record.token_hash !== tokenHash
                                )
                            );
                        }
                    );

                    console.error(
                        "Could not send password reset email:",
                        {
                            code: emailErr.code || null,
                            command: emailErr.command || null,
                            responseCode: emailErr.responseCode || null
                        }
                    );

                    return res.status(503).json({
                        success: false,
                        message: "Unable to send the password reset email. Please check the email service configuration and try again."
                    });
                }

                // Mark as sent only after successful email delivery.
                await withLock(
                    "generic-password-reset-store",
                    () => {
                        const resets = getPasswordResets();

                        const updatedRecords = resets.filter(record =>
                            record.email !== userEmail ||
                            record.role !== role ||
                            record.token_hash === tokenHash
                        );

                        const tokenRecord = updatedRecords.find(
                            record => record.token_hash === tokenHash
                        );

                        if (tokenRecord) {
                            tokenRecord.delivery_status = "sent";
                            tokenRecord.sent_at = new Date().toISOString();
                        }

                        savePasswordResets(updatedRecords);
                    }
                );
            }
        }

        // Generic response prevents account/email enumeration.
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
        const token = String(
            (req.query && req.query.token) ||
            (req.body && req.body.token) ||
            ""
        ).trim();

        const role = String(
            (req.query && req.query.role) ||
            (req.body && req.body.role) ||
            ""
        ).trim().toLowerCase();

        if (!token) {
            return res.status(400).json({
                success: false,
                message: "Password reset token is required."
            });
        }

        const tokenHash = crypto
            .createHash("sha256")
            .update(token)
            .digest("hex");

        const resets = getPasswordResets();

        const match = resets.find(
            record => record.token_hash === tokenHash
        );

        if (!match) {
            return res.status(400).json({
                success: false,
                message: "Invalid or expired password reset link."
            });
        }

        if (match.used || match.delivery_status === "pending") {
            return res.status(400).json({
                success: false,
                message: "This password reset link is not available. Please request a new one."
            });
        }

        if (
            !Number.isFinite(Date.parse(match.expires_at)) ||
            Date.parse(match.expires_at) <= Date.now()
        ) {
            return res.status(400).json({
                success: false,
                message: "This password reset link has expired. Please request a new one."
            });
        }

        if (
            role &&
            match.role &&
            String(match.role).toLowerCase() !== role
        ) {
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
        const body = req.body || {};

        const token = String(body.token || "").trim();
        const newPassword = body.newPassword || body.password || "";
        const confirmPassword = body.confirmPassword || "";

        const requestedRole = String(body.role || "")
            .trim()
            .toLowerCase();

        if (!token) {
            return res.status(400).json({
                success: false,
                message: "Password reset token is required."
            });
        }

        if (
            typeof newPassword !== "string" ||
            newPassword.length < 6
        ) {
            return res.status(400).json({
                success: false,
                message: "Password must be at least 6 characters long."
            });
        }

        if (confirmPassword && newPassword !== confirmPassword) {
            return res.status(400).json({
                success: false,
                message: "Passwords do not match."
            });
        }

        const tokenHash = crypto
            .createHash("sha256")
            .update(token)
            .digest("hex");

        // The lock prevents simultaneous use of the same reset token
        // within this Node.js process.
        await withLock(
            "generic-password-reset-store",
            async () => {
                const resets = getPasswordResets();

                const matchIndex = resets.findIndex(
                    record => record.token_hash === tokenHash
                );

                const resetRecord = resets[matchIndex];

                if (
                    !resetRecord ||
                    resetRecord.used ||
                    resetRecord.delivery_status === "pending" ||
                    !Number.isFinite(Date.parse(resetRecord.expires_at)) ||
                    Date.parse(resetRecord.expires_at) <= Date.now()
                ) {
                    const error = new Error(
                        "Invalid or expired password reset link."
                    );
                    error.statusCode = 400;
                    throw error;
                }

                const targetRole = String(resetRecord.role || "")
                    .trim()
                    .toLowerCase();

                if (
                    !["student", "warden", "admin"].includes(targetRole) ||
                    (requestedRole && requestedRole !== targetRole)
                ) {
                    const error = new Error(
                        "Invalid token for the requested role."
                    );
                    error.statusCode = 400;
                    throw error;
                }

                // Static admin requires confirmation and a stronger password.
                if (
                    targetRole === "admin" &&
                    (!confirmPassword || newPassword !== confirmPassword)
                ) {
                    const error = new Error("Passwords do not match.");
                    error.statusCode = 400;
                    throw error;
                }

                if (
                    targetRole === "admin" &&
                    (
                        Buffer.byteLength(newPassword, "utf8") > 72 ||
                        newPassword.length < 8 ||
                        !/[a-z]/.test(newPassword) ||
                        !/[A-Z]/.test(newPassword) ||
                        !/\d/.test(newPassword) ||
                        !/[^A-Za-z0-9]/.test(newPassword)
                    )
                ) {
                    const error = new Error(
                        "Use 8-72 bytes with uppercase and lowercase letters, a number, and a symbol."
                    );
                    error.statusCode = 400;
                    throw error;
                }

                const userEmail = String(resetRecord.email || "")
                    .trim()
                    .toLowerCase();

                const hashedPassword = await bcrypt.hash(
                    newPassword,
                    10
                );

                // 1. STATIC ADMIN PASSWORD RESET
                if (targetRole === "admin") {
                    const admins = await readCSV(adminCsv);
                    const admin = admins.length === 1 ? admins[0] : null;

                    if (
                        !admin ||
                        String(admin.admin_id || "")
                            .trim()
                            .toLowerCase() !==
                            String(STATIC_ADMIN.admin_id).toLowerCase() ||
                        String(admin.email || "")
                            .trim()
                            .toLowerCase() !== userEmail
                    ) {
                        const error = new Error(
                            "Admin account not found."
                        );
                        error.statusCode = 404;
                        throw error;
                    }

                    saveStaticAdminPasswordHash(hashedPassword);

                // 2. WARDEN PASSWORD RESET
                } else if (targetRole === "warden") {
                    const wardens = await readCSV(wardenCsv);

                    const wardenIndex = wardens.findIndex(warden =>
                        String(warden.email || "")
                            .trim()
                            .toLowerCase() === userEmail
                    );

                    if (wardenIndex === -1) {
                        const error = new Error(
                            "Warden account not found in database."
                        );
                        error.statusCode = 404;
                        throw error;
                    }

                    wardens[wardenIndex].password = hashedPassword;

                    await writeCSV(
                        wardenCsv,
                        wardenHeaders,
                        wardens
                    );

                // 3. STUDENT PASSWORD RESET
                } else {
                    const students = await readCSV(studentsCsv);

                    const studentIndex = students.findIndex(student =>
                        String(student.email || "")
                            .trim()
                            .toLowerCase() === userEmail
                    );

                    if (studentIndex === -1) {
                        const error = new Error(
                            "Student account not found in database."
                        );
                        error.statusCode = 404;
                        throw error;
                    }

                    students[studentIndex].password = hashedPassword;

                    await updateStudentsAtomically(students);
                }

                // Mark the reset token as used only after password update.
                resets[matchIndex].used = true;
                resets[matchIndex].used_at = new Date().toISOString();

                savePasswordResets(resets);
            }
        );

        return res.status(200).json({
            success: true,
            message: "Your password has been reset successfully. You can now login with your new password."
        });

    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({
                success: false,
                message: error.message
            });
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
