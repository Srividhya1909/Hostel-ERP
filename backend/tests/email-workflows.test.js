const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const Module = require("module");

const databaseDirectory = path.resolve(__dirname, "../database");

test("Admin CSV contains one hashed default account", async () => {
    const lines = fs.readFileSync(path.join(databaseDirectory, "admin.csv"), "utf8")
        .trim()
        .split(/\r?\n/);
    assert.equal(lines.length, 2);

    const columns = lines[1].split(",");
    assert.equal(columns[0], "admin");
    assert.equal(columns[4], "patmapriyaadhiraj@gmail.com");
    assert.match(columns[6], /^\$2[aby]\$\d{2}\$/);
    assert.equal(await require("bcrypt").compare("admin123", columns[6]), true);
});

function mockModule(relativePath, exports) {
    const resolved = require.resolve(relativePath);
    const previous = require.cache[resolved];
    const mocked = new Module(resolved);
    mocked.filename = resolved;
    mocked.loaded = true;
    mocked.exports = exports;
    require.cache[resolved] = mocked;
    return () => {
        if (previous) require.cache[resolved] = previous;
        else delete require.cache[resolved];
    };
}

function freshModule(relativePath) {
    const resolved = require.resolve(relativePath);
    const previous = require.cache[resolved];
    delete require.cache[resolved];
    return {
        loaded: require(resolved),
        restore() {
            if (previous) require.cache[resolved] = previous;
            else delete require.cache[resolved];
        }
    };
}

function mockDatabaseJsonFiles(relativePaths) {
    const files = new Map();
    const targetPaths = relativePaths.map(file => path.resolve(databaseDirectory, file));
    const originalMethods = {
        existsSync: fs.existsSync,
        readFileSync: fs.readFileSync,
        writeFileSync: fs.writeFileSync,
        renameSync: fs.renameSync,
        unlinkSync: fs.unlinkSync
    };
    const isTarget = value => {
        const candidate = path.resolve(String(value));
        return targetPaths.some(target =>
            candidate === target || candidate.startsWith(`${target}.`)
        );
    };

    fs.existsSync = value => isTarget(value)
        ? files.has(path.resolve(String(value)))
        : originalMethods.existsSync(value);
    fs.readFileSync = (value, ...args) => {
        if (!isTarget(value)) return originalMethods.readFileSync(value, ...args);
        const contents = files.get(path.resolve(String(value)));
        if (contents === undefined) {
            const error = new Error("ENOENT");
            error.code = "ENOENT";
            throw error;
        }
        return contents;
    };
    fs.writeFileSync = (value, contents, ...args) => {
        if (!isTarget(value)) return originalMethods.writeFileSync(value, contents, ...args);
        files.set(path.resolve(String(value)), String(contents));
    };
    fs.renameSync = (source, destination) => {
        if (!isTarget(source) && !isTarget(destination)) {
            return originalMethods.renameSync(source, destination);
        }
        const sourcePath = path.resolve(String(source));
        const destinationPath = path.resolve(String(destination));
        if (!files.has(sourcePath)) throw new Error("Mock temporary file was not written.");
        files.set(destinationPath, files.get(sourcePath));
        files.delete(sourcePath);
    };
    fs.unlinkSync = value => {
        if (!isTarget(value)) return originalMethods.unlinkSync(value);
        files.delete(path.resolve(String(value)));
    };

    return {
        files,
        restore() {
            Object.assign(fs, originalMethods);
        }
    };
}

function createCsvMock(initialRows) {
    const state = new Map();
    const clone = rows => JSON.parse(JSON.stringify(rows));
    return {
        state,
        service: {
            readCSV: async file => clone(state.get(path.basename(file)) || initialRows[path.basename(file)] || []),
            writeCSV: async (file, _headers, rows) => state.set(path.basename(file), clone(rows))
        }
    };
}

function response() {
    return {
        statusCode: 0,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };
}

function setEnvironment(values) {
    const previous = {};
    for (const [key, value] of Object.entries(values)) {
        previous[key] = process.env[key];
        process.env[key] = value;
    }
    return () => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    };
}

test("mail service never simulates reset delivery and requires QR data for approval mail", async t => {
    const restoreEnvironment = setEnvironment({
        EMAIL_USER: "",
        EMAIL_PASS: "",
        APP_BASE_URL: "http://localhost:3000"
    });
    const service = freshModule("../services/emailService");
    t.after(() => {
        service.restore();
        restoreEnvironment();
    });

    await assert.rejects(
        service.loaded.sendPasswordResetEmail({
            email: "student@example.test",
            resetLink: "http://localhost:3000/reset"
        }),
        /Gmail email service is not configured/
    );

    process.env.EMAIL_USER = "fixture@example.test";
    process.env.EMAIL_PASS = "fixture-password";
    await assert.rejects(
        service.loaded.sendOutpassApprovalEmail(
            { email: "student@example.test" },
            { id: "OUT-TEST" }
        ),
        /requires a valid PNG QR code/
    );
    await assert.rejects(
        service.loaded.sendLeaveApprovalEmail(
            { email: "student@example.test" },
            { id: "LEV-TEST" },
            "not-a-qr-data-url"
        ),
        /requires a valid PNG QR code/
    );
});

test("return QR email uses the existing mail transport and includes the QR attachment", async t => {
    const restoreEnvironment = setEnvironment({
        EMAIL_USER: "fixture@example.test",
        EMAIL_PASS: "fixture-password"
    });
    let sentMail;
    const restoreMailer = mockModule("nodemailer", {
        createTransport: () => ({
            sendMail: async options => {
                sentMail = options;
                return { messageId: "return-qr-message" };
            }
        })
    });
    const service = freshModule("../services/emailService");
    t.after(() => {
        service.restore();
        restoreMailer();
        restoreEnvironment();
    });

    await service.loaded.sendReturnQrEmail(
        { email: "student@example.test", full_name: "Test Student" },
        { id: "LEV-1" },
        { movement_id: "MOV-1", request_type: "leave" },
        "data:image/png;base64,YWJj"
    );

    assert.equal(sentMail.to, "student@example.test");
    assert.equal(sentMail.subject, "Hostel Leave Return QR Code");
    assert.match(sentMail.html, /valid until it is successfully scanned/);
    assert.equal(sentMail.attachments[0].filename, "return-qr.png");
    assert.equal(sentMail.attachments[0].content.toString(), "abc");
});

test("reset email failure returns an error and removes the unusable Student token", async t => {
    const restoreEnvironment = setEnvironment({
        EMAIL_USER: "fixture@example.test",
        EMAIL_PASS: "fixture-password",
        APP_BASE_URL: "http://localhost:3000",
        NODE_ENV: "test"
    });
    const store = mockDatabaseJsonFiles(["student_password_resets.json"]);
    const csv = createCsvMock({
        "students.csv": [{ email: "student@example.test", full_name: "Test Student" }]
    });
    const restoreCsv = mockModule("../services/csvService", csv.service);
    const restoreEmail = mockModule("../services/emailService", {
        sendPasswordResetEmail: async () => {
            const error = new Error("SMTP authentication failed");
            error.code = "EAUTH";
            error.responseCode = 535;
            throw error;
        }
    });
    const restoreAuth = mockModule("../controllers/authController", {
        updateStudentsAtomically: async () => {}
    });
    const controller = freshModule("../controllers/studentPasswordResetController");
    t.after(() => {
        controller.restore();
        restoreAuth();
        restoreEmail();
        restoreCsv();
        store.restore();
        restoreEnvironment();
    });

    const res = response();
    await controller.loaded.requestStudentPasswordReset({
        body: { email: "student@example.test" }
    }, res);

    assert.equal(res.statusCode, 503);
    assert.equal(res.body.success, false);
    const recordsFile = path.resolve(databaseDirectory, "student_password_resets.json");
    assert.deepEqual(JSON.parse(store.files.get(recordsFile)), []);
});

test("Warden reset email failure does not leave a throttling token behind", async t => {
    const restoreEnvironment = setEnvironment({
        EMAIL_USER: "fixture@example.test",
        EMAIL_PASS: "fixture-password",
        APP_BASE_URL: "http://localhost:3000",
        NODE_ENV: "test"
    });
    const store = mockDatabaseJsonFiles(["warden_password_resets.json"]);
    const csv = createCsvMock({
        "warden.csv": [{
            employee_id: "WARDEN-TEST",
            email: "warden@example.test",
            status: "Active"
        }]
    });
    const restoreCsv = mockModule("../services/csvService", csv.service);
    const restoreEmail = mockModule("../services/emailService", {
        sendWardenPasswordResetEmail: async () => {
            const error = new Error("SMTP authentication failed");
            error.code = "EAUTH";
            error.responseCode = 535;
            throw error;
        }
    });
    const controller = freshModule("../controllers/wardenPasswordResetController");
    t.after(() => {
        controller.restore();
        restoreEmail();
        restoreCsv();
        store.restore();
        restoreEnvironment();
    });

    const res = response();
    await controller.loaded.requestWardenPasswordReset({
        body: { email: "warden@example.test" },
        ip: "email-workflow-test"
    }, res);

    assert.equal(res.statusCode, 503);
    assert.equal(res.body.success, false);
    const recordsFile = path.resolve(databaseDirectory, "warden_password_resets.json");
    assert.deepEqual(JSON.parse(store.files.get(recordsFile)), []);
});

test("Admin recovery validates the single CSV account and rotates its hashed credential", async t => {
    const restoreEnvironment = setEnvironment({
        EMAIL_USER: "fixture@example.test",
        EMAIL_PASS: "fixture-password",
        APP_BASE_URL: "http://localhost:3000",
        NODE_ENV: "test"
    });
    const store = mockDatabaseJsonFiles([
        "password_resets.json",
        "admin_password_override.json"
    ]);
    const csv = createCsvMock({
        "admin.csv": [{
            admin_id: "admin",
            full_name: "Hostel Administrator",
            email: "patmapriyaadhiraj@gmail.com",
            password: "$2b$10$VqsTOCGY0WArnbxudTmASO713PRfPO1HxAAAcnYFg8vwYPOrFZPJS",
            status: "Active"
        }]
    });
    const restoreCsv = mockModule("../services/csvService", csv.service);
    let deliveredLink = "";
    let deliveredEmail = "";
    const restoreEmail = mockModule("../services/emailService", {
        sendPasswordResetEmail: async options => {
            deliveredLink = options.resetLink;
            deliveredEmail = options.email;
        }
    });
    const controller = freshModule("../controllers/authController");
    t.after(() => {
        controller.restore();
        restoreEmail();
        restoreCsv();
        store.restore();
        restoreEnvironment();
    });

    const initialLoginResponse = response();
    await controller.loaded.loginUnified({
        body: { username: "admin", password: "admin123", role: "admin" }
    }, initialLoginResponse);
    assert.equal(initialLoginResponse.statusCode, 200);

    for (const body of [
        { role: "admin", identifier: "wrong-admin", email: "patmapriyaadhiraj@gmail.com" },
        { role: "admin", identifier: "admin", email: "wrong@example.test" }
    ]) {
        const invalidResponse = response();
        await controller.loaded.forgotPassword({ body }, invalidResponse);
        assert.equal(invalidResponse.statusCode, 200);
        assert.equal(invalidResponse.body.success, true);
    }
    assert.equal(deliveredLink, "");

    const requestResponse = response();
    await controller.loaded.forgotPassword({
        body: {
            role: "admin",
            identifier: "admin",
            email: "patmapriyaadhiraj@gmail.com"
        }
    }, requestResponse);
    assert.equal(requestResponse.statusCode, 200);
    assert.equal(deliveredEmail, "patmapriyaadhiraj@gmail.com");

    const token = new URL(deliveredLink).searchParams.get("token");
    assert.ok(token);
    const verifyResponse = response();
    await controller.loaded.verifyResetToken({
        body: { token, role: "admin" },
        query: {}
    }, verifyResponse);
    assert.equal(verifyResponse.statusCode, 200);

    const missingConfirmationResponse = response();
    await controller.loaded.resetPassword({
        body: { token, role: "admin", newPassword: "NewAdmin!Pass123" }
    }, missingConfirmationResponse);
    assert.equal(missingConfirmationResponse.statusCode, 400);

    const resetResponse = response();
    await controller.loaded.resetPassword({
        body: {
            token,
            role: "admin",
            newPassword: "NewAdmin!Pass123",
            confirmPassword: "NewAdmin!Pass123"
        }
    }, resetResponse);
    assert.equal(resetResponse.statusCode, 200);

    const loginResponse = response();
    await controller.loaded.loginUnified({
        body: { username: "admin", password: "NewAdmin!Pass123", role: "admin" }
    }, loginResponse);
    assert.equal(loginResponse.statusCode, 200);
    assert.equal(loginResponse.body.success, true);

    const oldPasswordResponse = response();
    await controller.loaded.loginUnified({
        body: { username: "admin", password: "admin123", role: "admin" }
    }, oldPasswordResponse);
    assert.equal(oldPasswordResponse.statusCode, 401);

    const reusedVerifyResponse = response();
    await controller.loaded.verifyResetToken({
        body: { token, role: "admin" },
        query: {}
    }, reusedVerifyResponse);
    assert.equal(reusedVerifyResponse.statusCode, 400);

    const reusedTokenResponse = response();
    await controller.loaded.resetPassword({
        body: { token, role: "admin", newPassword: "OtherAdmin!Pass123" }
    }, reusedTokenResponse);
    assert.equal(reusedTokenResponse.statusCode, 400);

    const expiredToken = "expired-admin-reset-token";
    const recordsPath = path.resolve(databaseDirectory, "password_resets.json");
    const records = JSON.parse(store.files.get(recordsPath));
    records.push({
        token_hash: crypto.createHash("sha256").update(expiredToken).digest("hex"),
        email: "patmapriyaadhiraj@gmail.com",
        role: "admin",
        expires_at: new Date(Date.now() - 1000).toISOString(),
        used: false
    });
    store.files.set(recordsPath, JSON.stringify(records));

    const expiredVerifyResponse = response();
    await controller.loaded.verifyResetToken({
        body: { token: expiredToken, role: "admin" },
        query: {}
    }, expiredVerifyResponse);
    assert.equal(expiredVerifyResponse.statusCode, 400);

    const expiredResetResponse = response();
    await controller.loaded.resetPassword({
        body: {
            token: expiredToken,
            role: "admin",
            newPassword: "OtherAdmin!Pass123",
            confirmPassword: "OtherAdmin!Pass123"
        }
    }, expiredResetResponse);
    assert.equal(expiredResetResponse.statusCode, 400);
});

test("Outpass approval persists first, preserves its QR token, and retries only a failed email", async t => {
    const csv = createCsvMock({
        "outpass_requests.csv": [{
            id: "OUT-TEST",
            student_id: "STUDENT-TEST",
            roll_no: "ROLL-TEST",
            status: "Pending"
        }],
        "students.csv": [{
            admission_no: "STUDENT-TEST",
            roll_no: "ROLL-TEST",
            email: "student@example.test"
        }],
        "notifications.csv": []
    });
    let emailCalls = 0;
    let qrCalls = 0;
    const restoreCsv = mockModule("../services/csvService", csv.service);
    const restoreDb = mockModule("../services/dbInit", {
        outpassHeaders: [],
        notificationHeaders: []
    });
    const restoreQr = mockModule("../services/qrTokenStore", {
        issueExitToken: async () => {
            qrCalls += 1;
            return { qrDataUrl: "data:image/png;base64,fixture" };
        }
    });
    const restoreEmail = mockModule("../services/emailService", {
        sendOutpassApprovalEmail: async () => {
            emailCalls += 1;
            assert.equal(csv.state.get("outpass_requests.csv")[0].status, "Approved");
            if (emailCalls === 1) {
                const error = new Error("SMTP authentication failed");
                error.code = "EAUTH";
                throw error;
            }
        }
    });
    const restoreLeave = mockModule("../controllers/leaveController", {
        isStudentOnActiveLeave: async () => false
    });
    const controller = freshModule("../controllers/outpassController");
    t.after(() => {
        controller.restore();
        restoreLeave();
        restoreEmail();
        restoreQr();
        restoreDb();
        restoreCsv();
    });

    const invoke = async () => {
        const res = response();
        await controller.loaded.updateOutpassStatus({
            params: { id: "OUT-TEST" },
            body: { status: "Approved" }
        }, res);
        return res;
    };

    const failed = await invoke();
    assert.equal(failed.statusCode, 200);
    assert.equal(failed.body.emailSent, false);
    const firstToken = failed.body.outpass.token_no;
    assert.ok(firstToken);

    const retried = await invoke();
    assert.equal(retried.body.emailSent, true);
    assert.equal(retried.body.outpass.token_no, firstToken);
    await invoke();
    assert.equal(emailCalls, 2);
    assert.equal(qrCalls, 2);
});

test("Leave approval sends the existing QR only after status persistence and skips duplicate approval emails", async t => {
    const csv = createCsvMock({
        "leave_requests.csv": [{
            id: "LEV-TEST",
            student_id: "STUDENT-TEST",
            roll_no: "ROLL-TEST",
            status: "Pending"
        }],
        "students.csv": [{
            admission_no: "STUDENT-TEST",
            roll_no: "ROLL-TEST",
            email: "student@example.test"
        }],
        "notifications.csv": []
    });
    let emailCalls = 0;
    let qrCalls = 0;
    const restoreCsv = mockModule("../services/csvService", csv.service);
    const restoreDb = mockModule("../services/dbInit", {
        leaveHeaders: [],
        notificationHeaders: []
    });
    const restoreQr = mockModule("../services/qrTokenStore", {
        issueExitToken: async () => {
            qrCalls += 1;
            return { qrDataUrl: "data:image/png;base64,fixture" };
        }
    });
    const restoreEmail = mockModule("../services/emailService", {
        sendLeaveApprovalEmail: async (_student, _leave, qrDataUrl) => {
            emailCalls += 1;
            assert.equal(qrDataUrl, "data:image/png;base64,fixture");
            assert.equal(csv.state.get("leave_requests.csv")[0].status, "Approved");
        },
        sendLeaveRejectionEmail: async () => {}
    });
    const controller = freshModule("../controllers/leaveController");
    t.after(() => {
        controller.restore();
        restoreEmail();
        restoreQr();
        restoreDb();
        restoreCsv();
    });

    const invoke = async () => {
        const res = response();
        await controller.loaded.updateLeaveStatus({
            params: { id: "LEV-TEST" },
            body: { status: "Approved" }
        }, res);
        return res;
    };

    const first = await invoke();
    assert.equal(first.statusCode, 200);
    assert.equal(first.body.emailSent, true);
    const firstToken = first.body.leave.token_no;
    await invoke();
    assert.equal(emailCalls, 1);
    assert.equal(qrCalls, 1);
    assert.equal(csv.state.get("leave_requests.csv")[0].token_no, firstToken);
});
