const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { test } = require("node:test");
const csvService = require("../services/csvService");

function mockResponse() {
    return {
        statusCode: 200,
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

async function createContext(t, {
    records,
    failRead = false,
    failWrite = false,
    failStaticSave = false
}) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "admin-password-change-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const adminFile = path.join(directory, "admin.csv");
    const headers = Object.keys(records[0] || {}).map(id => ({ id, title: id }));
    await csvService.writeCSV(adminFile, headers, records);

    let shouldFailRead = failRead;
    let shouldFailWrite = failWrite;
    let staticPasswordHash = "";
    const controllerPath = require.resolve("../controllers/adminManagementController");
    delete require.cache[controllerPath];
    const originalLoad = Module._load;
    const nativeFs = require("node:fs");
    const mapAdminPath = filePath =>
        String(filePath).toLowerCase().endsWith("admin.csv")
            ? adminFile
            : String(filePath).toLowerCase().endsWith("admin_password_override.json")
                ? path.join(directory, "admin_password_override.json")
            : filePath;
    const fsMock = {
        ...nativeFs,
        existsSync: filePath => nativeFs.existsSync(mapAdminPath(filePath)),
        createReadStream: (filePath, ...args) =>
            nativeFs.createReadStream(mapAdminPath(filePath), ...args),
        readFileSync: (filePath, ...args) =>
            nativeFs.readFileSync(mapAdminPath(filePath), ...args),
        writeFileSync: (filePath, ...args) =>
            nativeFs.writeFileSync(mapAdminPath(filePath), ...args),
        mkdirSync: (filePath, ...args) =>
            nativeFs.mkdirSync(mapAdminPath(filePath), ...args)
    };

    Module._load = function(request, parent, isMain) {
        if (parent?.filename === controllerPath) {
            if (request === "fs") return fsMock;
            if (request === "../services/csvService") {
                return {
                    readCSV: async filePath => {
                        if (String(filePath).toLowerCase().endsWith("admin.csv")) {
                            if (shouldFailRead) {
                                shouldFailRead = false;
                                throw new Error("Simulated CSV read failure.");
                            }
                            return csvService.readCSV(adminFile);
                        }
                        return csvService.readCSV(filePath);
                    },
                    writeCSV: async (filePath, header, rows) => {
                        if (String(filePath).toLowerCase().endsWith("admin.csv")) {
                            if (shouldFailWrite) {
                                shouldFailWrite = false;
                                throw new Error("Simulated CSV write failure.");
                            }
                            return csvService.writeCSV(adminFile, header, rows);
                        }
                        return csvService.writeCSV(filePath, header, rows);
                    }
                };
            }
            if (request === "../config/adminCredentials") {
                return {
                    isStaticAdminId: value =>
                        ["admin", "patmapriyaadhiraj@gmail.com"]
                            .includes(String(value || "").trim().toLowerCase()),
                    saveStaticAdminPasswordHash: hash => {
                        if (failStaticSave) {
                            throw new Error("Simulated password override failure.");
                        }
                        staticPasswordHash = hash;
                    }
                };
            }
            if (request === "./roomController") {
                return { cancelStudentRoomAllocation: async () => ({}) };
            }
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    let controller;
    try {
        controller = require(controllerPath);
    } finally {
        Module._load = originalLoad;
    }

    return {
        controller,
        adminFile,
        getStaticPasswordHash: () => staticPasswordHash,
        failNextWrite: () => {
            shouldFailWrite = true;
        }
    };
}

function adminRecord(adminId, email) {
    return {
        admin_id: adminId,
        full_name: `Admin ${adminId}`,
        email,
        password: "$2b$10$old-password-hash",
        status: "Active",
        custom_column: `preserve-${adminId}`
    };
}

async function requestChange(controller, req = {}) {
    const response = mockResponse();
    await controller.changeAdminPassword({
        admin: { admin_id: "admin-1", email: "one@example.test" },
        body: {
            newPassword: "Secure!Password123",
            confirmPassword: "Secure!Password123"
        },
        ...req
    }, response);
    return response;
}

async function requestProfile(controller, action, req = {}) {
    const response = mockResponse();
    await controller[action]({
        admin: { admin_id: "admin-1", email: "one@example.test" },
        body: {},
        ...req
    }, response);
    return response;
}

function loadAuthController(adminFile, getStaticPasswordHash) {
    const controllerPath = require.resolve("../controllers/authController");
    delete require.cache[controllerPath];
    const originalLoad = Module._load;
    const auditFile = path.join(path.dirname(adminFile), "audit_logs.csv");
    const staticAdmin = {
        admin_id: "admin",
        full_name: "Hostel Administrator",
        designation: "Administrator",
        shift: "General",
        email: "patmapriyaadhiraj@gmail.com",
        phone_no: "-",
        status: "Active"
    };
    const isStaticAdminId = value =>
        ["admin", staticAdmin.email].includes(
            String(value || "").trim().toLowerCase()
        );

    Module._load = function(request, parent, isMain) {
        if (parent?.filename === controllerPath) {
            if (request === "../services/csvService") {
                return {
                    readCSV: filePath =>
                        csvService.readCSV(
                            String(filePath).toLowerCase().endsWith("admin.csv")
                                ? adminFile
                                : auditFile
                        ),
                    writeCSV: (filePath, headers, rows) =>
                        csvService.writeCSV(
                            String(filePath).toLowerCase().endsWith("admin.csv")
                                ? adminFile
                                : auditFile,
                            headers,
                            rows
                        )
                };
            }
            if (request === "../services/emailService") {
                return { sendPasswordResetEmail: async () => {} };
            }
            if (request === "../config/adminCredentials") {
                return {
                    STATIC_ADMIN: staticAdmin,
                    staticAdminRecord: () => ({ ...staticAdmin }),
                    isStaticAdminId,
                    verifyStaticAdminPassword: async (identifier, password) =>
                        isStaticAdminId(identifier) &&
                        Boolean(getStaticPasswordHash()) &&
                        bcrypt.compare(password, getStaticPasswordHash()),
                    saveStaticAdminPasswordHash: () => {}
                };
            }
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    try {
        return require(controllerPath);
    } finally {
        Module._load = originalLoad;
    }
}

async function loginWithPassword(controller, identifier, password) {
    const response = mockResponse();
    await controller.loginUnified({
        body: {
            admin_id: identifier,
            password,
            role: "admin"
        }
    }, response);
    return response;
}

test("admin password validation rejects empty, mismatched, and weak passwords", async t => {
    const { controller, adminFile } = await createContext(t, {
        records: [adminRecord("admin-1", "one@example.test")]
    });

    const cases = [
        {
            body: { newPassword: "", confirmPassword: "" },
            message: /required/
        },
        {
            body: {
                newPassword: "Secure!Password123",
                confirmPassword: "Different!Password123"
            },
            message: /do not match/
        },
        {
            body: { newPassword: "short", confirmPassword: "short" },
            message: /8-72 bytes/
        }
    ];

    for (const invalid of cases) {
        const response = await requestChange(controller, { body: invalid.body });
        assert.equal(response.statusCode, 400);
        assert.match(response.body.message, invalid.message);
    }

    const saved = await csvService.readCSV(adminFile);
    assert.equal(saved[0].password, "$2b$10$old-password-hash");
});

test("admin password change requires authenticated identity and an existing CSV record", async t => {
    const { controller } = await createContext(t, {
        records: [adminRecord("admin-1", "one@example.test")]
    });

    const unauthenticated = await requestChange(controller, { admin: null });
    assert.equal(unauthenticated.statusCode, 401);

    const missingAdmin = await requestChange(controller, {
        admin: { admin_id: "missing-admin", email: "missing@example.test" }
    });
    assert.equal(missingAdmin.statusCode, 404);
});

test("password changes hash and update only the authenticated admin CSV row", async t => {
    const first = adminRecord("admin-1", "one@example.test");
    const second = adminRecord("admin-2", "two@example.test");
    const { controller, adminFile } = await createContext(t, {
        records: [first, second]
    });

    const response = await requestChange(controller);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, {
        success: true,
        message: "Password updated successfully."
    });

    const [updated, unchanged] = await csvService.readCSV(adminFile);
    assert.equal(await bcrypt.compare("Secure!Password123", updated.password), true);
    assert.equal(updated.custom_column, first.custom_column);
    assert.deepEqual(unchanged, second);
    assert.match(fs.readFileSync(adminFile, "utf8").split(/\r?\n/)[0], /custom_column/);

    const authController = loadAuthController(adminFile, () => "");
    const login = await loginWithPassword(
        authController,
        "admin-1",
        "Secure!Password123"
    );
    assert.equal(login.statusCode, 200);
    assert.equal(login.body.success, true);
});

test("static admin change updates admin.csv and the existing login password override", async t => {
    const staticAdmin = adminRecord("admin", "patmapriyaadhiraj@gmail.com");
    const { controller, adminFile, getStaticPasswordHash } = await createContext(t, {
        records: [staticAdmin]
    });

    const response = await requestChange(controller, {
        admin: { admin_id: "admin", email: staticAdmin.email }
    });
    assert.equal(response.statusCode, 200);
    const [updated] = await csvService.readCSV(adminFile);
    const overrideHash = getStaticPasswordHash();
    assert.equal(updated.password, overrideHash);
    assert.equal(await bcrypt.compare("Secure!Password123", overrideHash), true);

    const authController = loadAuthController(adminFile, getStaticPasswordHash);
    const login = await loginWithPassword(
        authController,
        "admin",
        "Secure!Password123"
    );
    assert.equal(login.statusCode, 200);
    assert.equal(login.body.success, true);
});

test("static login update failure restores the original admin CSV", async t => {
    const staticAdmin = adminRecord("admin", "patmapriyaadhiraj@gmail.com");
    const { controller, adminFile } = await createContext(t, {
        records: [staticAdmin],
        failStaticSave: true
    });

    const response = await requestChange(controller, {
        admin: { admin_id: "admin", email: staticAdmin.email }
    });
    assert.equal(response.statusCode, 500);
    assert.deepEqual(await csvService.readCSV(adminFile), [staticAdmin]);
});

test("admin profile reads and updates its authenticated CSV row without changing its schema", async t => {
    const first = adminRecord("admin-1", "one@example.test");
    const second = adminRecord("admin-2", "two@example.test");
    const { controller, adminFile } = await createContext(t, {
        records: [first, second]
    });
    const originalHeader =
        "admin_id,full_name,designation,shift,email,phone_no,password,status,created_at,phone_no,";
    fs.writeFileSync(adminFile, [
        originalHeader,
        "admin-1,Admin admin-1,Administrator,General,one@example.test,-,hash-one,Active,2026-01-01,111-1111,",
        "admin-2,Admin admin-2,Administrator,Evening,two@example.test,-,hash-two,Active,2026-01-02,222-2222,"
    ].join("\n"));

    const profile = await requestProfile(controller, "getAdminProfile");
    assert.equal(profile.statusCode, 200);
    assert.equal(profile.body.admin.phone_no, "111-1111");
    assert.equal(Object.prototype.hasOwnProperty.call(profile.body.admin, "password"), false);

    const updated = await requestProfile(controller, "updateAdminProfile", {
        body: {
            full_name: "Updated Administrator",
            designation: "Hostel Manager",
            shift: "Morning",
            email: "updated@example.test",
            phone_no: "333-3333",
            admin_id: "admin-2",
            password: "must-not-be-saved"
        }
    });
    assert.equal(updated.statusCode, 200);
    assert.equal(updated.body.admin.admin_id, "admin-1");
    assert.equal(updated.body.admin.full_name, "Updated Administrator");
    assert.equal(updated.body.admin.phone_no, "333-3333");
    assert.equal(Object.prototype.hasOwnProperty.call(updated.body.admin, "password"), false);

    const contents = fs.readFileSync(adminFile, "utf8").split(/\r?\n/);
    assert.equal(contents[0], originalHeader);
    const rows = await csvService.readCSV(adminFile);
    assert.equal(rows[0].password, "hash-one");
    assert.equal(rows[1].email, "two@example.test");
    assert.equal(rows[1].phone_no, "222-2222");
});

test("admin profile validates required fields, unique emails, and authentication", async t => {
    const first = adminRecord("admin-1", "one@example.test");
    const second = adminRecord("admin-2", "two@example.test");
    const { controller, adminFile } = await createContext(t, {
        records: [first, second]
    });

    const emptyName = await requestProfile(controller, "updateAdminProfile", {
        body: { full_name: "", email: "one@example.test" }
    });
    assert.equal(emptyName.statusCode, 400);

    const duplicateEmail = await requestProfile(controller, "updateAdminProfile", {
        body: {
            full_name: "Admin One",
            email: "two@example.test",
            designation: "",
            shift: "",
            phone_no: ""
        }
    });
    assert.equal(duplicateEmail.statusCode, 409);

    const unauthenticated = await requestProfile(controller, "updateAdminProfile", {
        admin: null,
        body: {
            full_name: "Admin One",
            email: "one@example.test"
        }
    });
    assert.equal(unauthenticated.statusCode, 401);
    assert.deepEqual(await csvService.readCSV(adminFile), [first, second]);
});

test("admin profile reports CSV write failures without changing the file", async t => {
    const first = adminRecord("admin-1", "one@example.test");
    const { controller, adminFile, failNextWrite } = await createContext(t, {
        records: [first]
    });
    const originalContents = fs.readFileSync(adminFile);
    failNextWrite();

    const response = await requestProfile(controller, "updateAdminProfile", {
        body: {
            full_name: "Updated Administrator",
            designation: "Hostel Manager",
            shift: "Morning",
            email: "one@example.test",
            phone_no: "333-3333"
        }
    });

    assert.equal(response.statusCode, 500);
    assert.deepEqual(fs.readFileSync(adminFile), originalContents);
});

test("CSV read and write errors fail without reporting a successful change", async t => {
    const record = adminRecord("admin-1", "one@example.test");
    const readContext = await createContext(t, {
        records: [record],
        failRead: true
    });
    const readFailure = await requestChange(readContext.controller);
    assert.equal(readFailure.statusCode, 500);
    assert.equal(readFailure.body.success, false);

    const writeContext = await createContext(t, {
        records: [record],
        failWrite: true
    });
    const writeFailure = await requestChange(writeContext.controller);
    assert.equal(writeFailure.statusCode, 500);
    assert.equal(writeFailure.body.success, false);
    assert.equal(
        (await csvService.readCSV(writeContext.adminFile))[0].password,
        record.password
    );
});
