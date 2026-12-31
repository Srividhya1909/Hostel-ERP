const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { test } = require("node:test");

const controllerPath = path.join(__dirname, "../controllers/roomController.js");
let fixtureRoot;

const headers = {
    students: [
        "admission_no", "roll_no", "full_name", "email", "phone_no", "department", "year",
        "parents_phone", "password", "address", "id_proof", "passport_photo", "room_no",
        "status", "approved_by", "approved_date", "created_at", "rejection_reason"
    ],
    rooms: ["room_id", "block", "floor", "capacity", "occupied", "status", "maintenance", "occupants"],
    notifications: ["id", "type", "title", "text", "time", "read", "roll", "audience"],
    leaves: [
        "id", "student_id", "name", "roll_no", "room_no", "from_date", "to_date", "reason",
        "proof", "status", "token_no", "rejection_reason", "approved_by", "created_at", "updated_at",
        "extension_status", "extension_reason", "extension_to_date", "extension_requested_at",
        "extension_reviewed_at", "extension_reviewed_by", "extension_rejection_reason"
    ],
    outpasses: [
        "id", "student_id", "name", "roll_no", "room_no", "out_date", "out_time", "return_time",
        "purpose", "proof", "status", "token_no", "rejection_reason", "approved_by", "created_at", "updated_at"
    ],
    movements: [
        "movement_id", "student_id", "roll_no", "name", "room_no", "request_id", "request_type",
        "token_no", "status", "expected_return", "out_date", "out_time", "in_time",
        "gatekeeper_out_id", "gatekeeper_out_name", "gatekeeper_in_id", "gatekeeper_in_name",
        "created_at", "updated_at"
    ],
    qrTokens: [
        "token_id", "token", "request_type", "request_id", "student_id", "roll_no", "movement_id",
        "status", "generated_at", "expires_at", "used_at", "gatekeeper_in_id", "gatekeeper_in_name"
    ],
    removals: [
        "removal_id", "student_id", "roll_no", "student_name", "room_no", "block", "reason",
        "removed_by_id", "removed_by_name", "removed_at", "status"
    ]
};

function csvCell(value) {
    const text = String(value == null ? "" : value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function parseCsv(text) {
    const records = [];
    let row = [];
    let cell = "";
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        if (quoted && character === '"' && text[index + 1] === '"') {
            cell += '"';
            index += 1;
        } else if (character === '"') {
            quoted = !quoted;
        } else if (!quoted && character === ",") {
            row.push(cell);
            cell = "";
        } else if (!quoted && (character === "\n" || character === "\r")) {
            if (character === "\r" && text[index + 1] === "\n") index += 1;
            row.push(cell);
            records.push(row);
            row = [];
            cell = "";
        } else {
            cell += character;
        }
    }
    if (cell || row.length) {
        row.push(cell);
        records.push(row);
    }
    const [columns, ...values] = records;
    return (columns || []).length
        ? values.filter(value => value.length > 1 || value[0] !== "").map(value =>
            Object.fromEntries(columns.map((column, index) => [column, value[index] || ""]))
        )
        : [];
}

function writeCsv(filePath, csvHeaders, records) {
    const columns = csvHeaders.map(header => typeof header === "string" ? header : header.id);
    const lines = [
        columns.map(csvCell).join(","),
        ...records.map(record => columns.map(column => csvCell(record[column])).join(","))
    ];
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
}

async function readCsv(filePath) {
    return fs.existsSync(filePath) ? parseCsv(fs.readFileSync(filePath, "utf8")) : [];
}

function createFixture({ blockedPhoto = false } = {}) {
    fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "warden-removal-test-"));
    const database = path.join(fixtureRoot, "database");
    const studentUploads = path.join(fixtureRoot, "uploads", "students");
    const proofUploads = path.join(fixtureRoot, "uploads", "proofs");
    fs.mkdirSync(studentUploads, { recursive: true });
    fs.mkdirSync(proofUploads, { recursive: true });

    const target = {
        admission_no: "ADM-101",
        roll_no: "ROLL-101",
        full_name: "Test Student",
        email: "student@example.test",
        phone_no: "5551001",
        department: "Engineering",
        year: "2",
        parents_phone: "5552001",
        password: "hashed-secret",
        address: "Test address",
        id_proof: "id-proof.jpg",
        passport_photo: blockedPhoto ? "blocked-photo.jpg" : "passport.jpg",
        room_no: "A101",
        status: "Approved",
        approved_by: "Warden",
        approved_date: "2026-01-01",
        created_at: "2026-01-01",
        rejection_reason: ""
    };
    const other = {
        ...target,
        admission_no: "ADM-202",
        roll_no: "ROLL-202",
        full_name: "Other Student",
        email: "other@example.test",
        password: "other-secret",
        id_proof: "other-proof.jpg",
        passport_photo: "other-passport.jpg"
    };
    const paths = {
        students: path.join(database, "students.csv"),
        registrations: path.join(database, "registrations.csv"),
        rooms: path.join(database, "rooms.csv"),
        leaves: path.join(database, "leave_requests.csv"),
        outpasses: path.join(database, "outpass_requests.csv"),
        notifications: path.join(database, "notifications.csv"),
        movements: path.join(database, "movements.csv"),
        qrTokens: path.join(database, "qr_tokens.csv"),
        removals: path.join(database, "room_removals.csv"),
        resets: path.join(database, "student_password_resets.json"),
        studentsUploads: studentUploads,
        proofUploads
    };

    writeCsv(paths.students, headers.students, [target, other]);
    writeCsv(paths.registrations, headers.students, [target, other]);
    writeCsv(paths.rooms, headers.rooms, [{
        room_id: "A101", block: "A", floor: "1", capacity: "4", occupied: "2",
        status: "Partially Filled", maintenance: "false", occupants: "ROLL-101;ROLL-202"
    }]);
    writeCsv(paths.leaves, headers.leaves, [
        { id: "L-1", student_id: target.admission_no, roll_no: target.roll_no, proof: "leave-proof.pdf", extension_status: "Pending" },
        { id: "L-2", student_id: other.admission_no, roll_no: other.roll_no, proof: "", extension_status: "" }
    ]);
    writeCsv(paths.outpasses, headers.outpasses, [
        { id: "O-1", student_id: target.admission_no, roll_no: target.roll_no, proof: "outpass-proof.pdf" },
        { id: "O-2", student_id: other.admission_no, roll_no: other.roll_no, proof: "" }
    ]);
    writeCsv(paths.notifications, headers.notifications, [
        { id: "N-1", title: "Early return notification", roll: target.roll_no, audience: "student" },
        { id: "N-2", title: "Student update", roll: other.roll_no, audience: "student" },
        { id: "N-3", title: "Administrative history", roll: "", audience: "admin" }
    ]);
    writeCsv(paths.movements, headers.movements, [
        { movement_id: "M-1", student_id: target.admission_no, roll_no: target.roll_no, request_id: "O-1", status: "OUT" },
        { movement_id: "M-2", student_id: other.admission_no, roll_no: other.roll_no, request_id: "O-2", status: "IN" }
    ]);
    writeCsv(paths.qrTokens, headers.qrTokens, [
        { token_id: "Q-1", student_id: target.admission_no, roll_no: target.roll_no, request_id: "O-1", movement_id: "M-1" },
        { token_id: "Q-2", student_id: other.admission_no, roll_no: other.roll_no, request_id: "O-2", movement_id: "M-2" }
    ]);
    writeCsv(paths.removals, headers.removals, []);
    fs.writeFileSync(paths.resets, JSON.stringify([
        { email: target.email, token_hash: "target-reset" },
        { email: other.email, token_hash: "other-reset" }
    ]));
    fs.writeFileSync(path.join(fixtureRoot, "database", "audit_logs.csv"), "id,action\n1,login\n");
    fs.writeFileSync(path.join(fixtureRoot, "database", "grievances.csv"), "grievance_id,submitted_by_id\nG-1,ROLL-101\n");

    fs.writeFileSync(path.join(studentUploads, "id-proof.jpg"), "target-id-proof");
    fs.writeFileSync(path.join(studentUploads, "passport.jpg"), "target-passport");
    fs.writeFileSync(path.join(studentUploads, "other-proof.jpg"), "other-id-proof");
    fs.writeFileSync(path.join(studentUploads, "other-passport.jpg"), "other-passport");
    fs.writeFileSync(path.join(proofUploads, "leave-proof.pdf"), "target-leave-proof");
    fs.writeFileSync(path.join(proofUploads, "outpass-proof.pdf"), "target-outpass-proof");
    if (blockedPhoto) fs.mkdirSync(path.join(studentUploads, "blocked-photo.jpg"));
    return { paths, target, other, studentUploads, proofUploads };
}

function loadController(paths) {
    const dbInit = {
        STUDENTS_CSV: paths.students,
        REGISTRATIONS_CSV: paths.registrations,
        ROOMS_CSV: paths.rooms,
        LEAVE_CSV: paths.leaves,
        OUTPASS_CSV: paths.outpasses,
        NOTIFICATIONS_CSV: paths.notifications,
        MOVEMENTS_CSV: paths.movements,
        QR_TOKENS_CSV: paths.qrTokens,
        ROOM_REMOVALS_CSV: paths.removals
    };
    Object.keys(headers).forEach(name => {
        const exportName = name === "qrTokens" ? "qrTokenHeaders"
            : name === "removals" ? "roomRemovalHeaders"
                : name === "leaves" ? "leaveHeaders"
                    : name === "outpasses" ? "outpassHeaders"
                        : name === "movements" ? "movementHeaders"
                            : name === "notifications" ? "notificationHeaders"
                                : name === "rooms" ? "roomHeaders"
                                    : "studentHeaders";
        dbInit[exportName] = headers[name].map(id => ({ id, title: id }));
    });

    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (parent && parent.filename === controllerPath && request === "../services/csvService") {
            return { readCSV: readCsv, writeCSV: writeCsv };
        }
        if (parent && parent.filename === controllerPath && request === "../services/dbInit") {
            return dbInit;
        }
        if (parent && parent.filename === controllerPath && request === "../services/emailService") {
return {
    sendStudentApprovalEmail: async () => {},
    sendStudentPermanentVacateEmail: async () => {},
    sendStudentTemporaryVacateEmail: async () => {}
};        }
        return originalLoad.call(this, request, parent, isMain);
    };
    delete require.cache[controllerPath];
    try {
        return require(controllerPath);
    } finally {
        Module._load = originalLoad;
    }
}

function loadStudentController(paths) {
    const fileMap = new Map(Object.values(paths)
        .filter(value => typeof value === "string")
        .map(filePath => [path.basename(filePath), filePath]));
    const mapFixturePath = filePath => fileMap.get(path.basename(filePath)) || filePath;
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (parent && parent.filename === path.join(__dirname, "../controllers/studentController.js")) {
            if (request === "../services/csvService") {
                return {
                    readCSV: filePath => readCsv(mapFixturePath(filePath)),
                    appendCSV: async () => {},
                    writeCSV: (filePath, csvHeaders, records) =>
                        writeCsv(mapFixturePath(filePath), csvHeaders, records)
                };
            }
            if (request === "bcrypt") {
                return {
                    hash: async password => `hashed:${password}`,
                    compare: async (password, hashedPassword) => hashedPassword === `hashed:${password}`
                };
            }
            if (request === "../services/emailService") {
return {
    sendStudentApprovalEmail: async () => {},
    sendStudentPermanentVacateEmail: async () => {},
    sendStudentTemporaryVacateEmail: async () => {}
};            }
        }
        return originalLoad.call(this, request, parent, isMain);
    };
    const studentControllerPath = path.join(__dirname, "../controllers/studentController.js");
    delete require.cache[studentControllerPath];
    try {
        return require(studentControllerPath);
    } finally {
        Module._load = originalLoad;
    }
}

function mockResponse() {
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

test.afterEach(() => {
    if (fixtureRoot && fs.existsSync(fixtureRoot)) {
        fs.rmSync(fixtureRoot, { recursive: true, force: true });
    }
    fixtureRoot = undefined;
});

test("Warden removal deletes operational student data and preserves other students and audit history", async () => {
    const { paths, target, other, studentUploads, proofUploads } = createFixture();
    const controller = loadController(paths);
    const response = mockResponse();

    await controller.cancelStudentRoomAllocationByWarden({
        params: { studentId: target.admission_no, roomId: "A101" },
        body: { reason: "Student left the hostel" },
        warden: { full_name: "Test Warden", employee_id: "W-1" }
    }, response);

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.success, true);
    assert.equal((await readCsv(paths.students)).length, 1);
    assert.equal((await readCsv(paths.students))[0].admission_no, other.admission_no);
    assert.equal((await readCsv(paths.registrations)).length, 1);
    assert.equal((await readCsv(paths.registrations))[0].admission_no, other.admission_no);
    assert.deepEqual((await readCsv(paths.leaves)).map(record => record.id), ["L-2"]);
    assert.deepEqual((await readCsv(paths.outpasses)).map(record => record.id), ["O-2"]);
    assert.deepEqual((await readCsv(paths.notifications)).map(record => record.id), ["N-2", "N-3"]);
    assert.deepEqual((await readCsv(paths.qrTokens)).map(record => record.token_id), ["Q-2"]);
    const movements = await readCsv(paths.movements);
    assert.equal(movements.length, 2);
    assert.equal(movements[0].status, "Removed");
    assert.equal(movements[0].request_id, "");
    assert.equal(movements[1].request_id, "O-2");
    assert.deepEqual(JSON.parse(fs.readFileSync(paths.resets, "utf8")).map(record => record.email), [other.email]);
    assert.equal((await readCsv(paths.removals))[0].status, "Account Removed");

    const roomControllerResponse = mockResponse();
    await controller.getAllRooms({ query: {} }, roomControllerResponse);
    assert.equal(roomControllerResponse.body.rooms[0].occupied, 1);
    assert.equal(roomControllerResponse.body.rooms[0].available, 3);
    assert.equal(roomControllerResponse.body.rooms[0].status, "Partially Filled");
    assert.equal(fs.existsSync(path.join(studentUploads, "id-proof.jpg")), false);
    assert.equal(fs.existsSync(path.join(studentUploads, "passport.jpg")), false);
    assert.equal(fs.existsSync(path.join(proofUploads, "leave-proof.pdf")), false);
    assert.equal(fs.existsSync(path.join(proofUploads, "outpass-proof.pdf")), false);
    assert.equal(fs.existsSync(path.join(studentUploads, "other-proof.jpg")), true);
    assert.equal(fs.readFileSync(path.join(fixtureRoot, "database", "audit_logs.csv"), "utf8"), "id,action\n1,login\n");
    assert.equal(fs.readFileSync(path.join(fixtureRoot, "database", "grievances.csv"), "utf8"), "grievance_id,submitted_by_id\nG-1,ROLL-101\n");

    const studentController = loadStudentController(paths);
    const oldLoginResponse = mockResponse();
    await studentController.loginStudent({
        body: { login_id: target.admission_no, password: "old-password" }
    }, oldLoginResponse);
    assert.equal(oldLoginResponse.statusCode, 401);

    const registrationResponse = mockResponse();
    await studentController.registerStudent({
        body: {
            admission_no: target.admission_no,
            roll_no: target.roll_no,
            full_name: target.full_name,
            email: target.email,
            password: "new-password",
            phone_no: target.phone_no,
            department: target.department,
            year: target.year,
            parents_phone: target.parents_phone,
            address: target.address
        },
        files: {}
    }, registrationResponse);
    assert.equal(registrationResponse.statusCode, 201);
    assert.equal(registrationResponse.body.student.status, "Pending");

    const pendingLoginResponse = mockResponse();
    await studentController.loginStudent({
        body: { login_id: target.admission_no, password: "new-password" }
    }, pendingLoginResponse);
    assert.equal(pendingLoginResponse.statusCode, 403);
    assert.equal(pendingLoginResponse.body.status, "Pending");

    const approvalResponse = mockResponse();
    await studentController.approveStudent({
        params: { admission_no: target.admission_no },
        body: { roll_no: target.roll_no, room_no: "A101", approved_by: "Test Warden" }
    }, approvalResponse);
    assert.equal(approvalResponse.statusCode, 200);

    const approvedLoginResponse = mockResponse();
    await studentController.loginStudent({
        body: { login_id: target.admission_no, password: "new-password" }
    }, approvedLoginResponse);
    assert.equal(approvedLoginResponse.statusCode, 200);
    assert.equal(approvedLoginResponse.body.student.admission_no, target.admission_no);
});

test("Warden removal rolls all data back when an uploaded file cannot be removed", async () => {
    const { paths, target, studentUploads } = createFixture({ blockedPhoto: true });
    const beforeStudents = fs.readFileSync(paths.students, "utf8");
    const beforeRegistrations = fs.readFileSync(paths.registrations, "utf8");
    const beforeRooms = fs.readFileSync(paths.rooms, "utf8");
    const beforeLeaves = fs.readFileSync(paths.leaves, "utf8");
    const beforeOutpasses = fs.readFileSync(paths.outpasses, "utf8");
    const beforeNotifications = fs.readFileSync(paths.notifications, "utf8");
    const beforeMovements = fs.readFileSync(paths.movements, "utf8");
    const beforeQrTokens = fs.readFileSync(paths.qrTokens, "utf8");
    const beforeResets = fs.readFileSync(paths.resets, "utf8");
    const controller = loadController(paths);
    const response = mockResponse();

    const loggedErrors = [];
    const originalConsoleError = console.error;
    console.error = (...args) => loggedErrors.push(args);
    try {
        await controller.cancelStudentRoomAllocationByWarden({
            params: { studentId: target.admission_no, roomId: "A101" },
            body: { reason: "Administrative decision" },
            warden: { full_name: "Test Warden", employee_id: "W-1" }
        }, response);
    } finally {
        console.error = originalConsoleError;
    }

    assert.equal(response.statusCode, 500);
    assert.match(response.body.message, /rolled back/i);
    assert.equal(loggedErrors.length, 1);
    assert.equal(fs.readFileSync(paths.students, "utf8"), beforeStudents);
    assert.equal(fs.readFileSync(paths.registrations, "utf8"), beforeRegistrations);
    assert.equal(fs.readFileSync(paths.rooms, "utf8"), beforeRooms);
    assert.equal(fs.readFileSync(paths.leaves, "utf8"), beforeLeaves);
    assert.equal(fs.readFileSync(paths.outpasses, "utf8"), beforeOutpasses);
    assert.equal(fs.readFileSync(paths.notifications, "utf8"), beforeNotifications);
    assert.equal(fs.readFileSync(paths.movements, "utf8"), beforeMovements);
    assert.equal(fs.readFileSync(paths.qrTokens, "utf8"), beforeQrTokens);
    assert.equal(fs.readFileSync(paths.resets, "utf8"), beforeResets);
    assert.equal((await readCsv(paths.removals)).length, 0);
    assert.equal(fs.readFileSync(path.join(studentUploads, "id-proof.jpg"), "utf8"), "target-id-proof");
    assert.equal((await readCsv(paths.students)).some(record => record.admission_no === target.admission_no), true);
});
