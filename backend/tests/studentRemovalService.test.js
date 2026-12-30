const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Module = require("node:module");
const bcrypt = require("bcrypt");
const { readCSV, writeCSV } = require("../services/csvService");
const {
    studentHeaders,
    roomHeaders,
    qrTokenHeaders,
    vacatedStudentHeaders
} = require("../services/dbInit");
const { permanentlyRemoveStudentRecord } = require("../services/studentRemovalService");

async function createFixture() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "hostel-student-removal-"));
    const files = {
        students: path.join(directory, "students.csv"),
        registrations: path.join(directory, "registrations.csv"),
        rooms: path.join(directory, "rooms.csv"),
        vacatedHistory: path.join(directory, "vacated_students.csv"),
        qrTokens: path.join(directory, "qr_tokens.csv"),
        studentPasswordResets: path.join(directory, "student_password_resets.json"),
        passwordResets: path.join(directory, "password_resets.json")
    };
    const selected = {
        roll_no: "ROLL-100",
        full_name: "Selected Student",
        gender: "Female",
        email: "selected@example.test",
        password: await bcrypt.hash("previous-password", 4),
        room_no: "A101",
        status: "Approved"
    };
    const other = {
        roll_no: "ROLL-200",
        full_name: "Other Student",
        gender: "Female",
        email: "other@example.test",
        password: "$2b$other-hash",
        room_no: "A101",
        status: "Approved"
    };

    await writeCSV(files.students, studentHeaders, [selected, other]);
    await writeCSV(files.registrations, studentHeaders, [selected, other]);
    await writeCSV(files.vacatedHistory, vacatedStudentHeaders, [{
        roll_no: "ROLL-OLD",
        full_name: "Earlier Vacated Student",
        previous_room_no: "A099",
        vacated_reason: "Completed Studies",
        vacated_at: "2025-12-01T10:00:00.000Z"
    }]);
    await writeCSV(files.rooms, roomHeaders, [
        {
            room_id: "A101",
            block: "A",
            floor: "1",
            capacity: "3",
            occupied: "2",
            status: "Partially Filled",
            maintenance: "false",
            occupants: "ROLL-100;ROLL-200"
        },
        {
            room_id: "A102",
            block: "A",
            floor: "1",
            capacity: "2",
            occupied: "0",
            status: "Available",
            maintenance: "false",
            occupants: ""
        }
    ]);
    await writeCSV(files.qrTokens, qrTokenHeaders, [
        { token_id: "TARGET", token: "target-token", student_id: "ROLL-100", roll_no: "ROLL-100" },
        { token_id: "OTHER", token: "other-token", student_id: "ROLL-200", roll_no: "ROLL-200" }
    ]);
    fs.writeFileSync(files.studentPasswordResets, JSON.stringify([
        { email: selected.email, token_hash: "target-reset" },
        { email: other.email, token_hash: "other-reset" }
    ]));
    fs.writeFileSync(files.passwordResets, JSON.stringify([
        { email: selected.email, role: "student", token_hash: "target-auth-reset" },
        { email: selected.email, role: "warden", token_hash: "warden-reset" },
        { email: other.email, role: "student", token_hash: "other-auth-reset" }
    ]));

    const historicalFiles = [
        path.join(directory, "leave_requests.csv"),
        path.join(directory, "outpass_requests.csv"),
        path.join(directory, "audit_logs.csv")
    ];
    historicalFiles.forEach((filePath, index) =>
        fs.writeFileSync(filePath, `historical-record-${index}\n`)
    );

    return { directory, files, historicalFiles, selected, other };
}

function loadStudentControllerForVacating(students, removalCalls) {
    const controllerPath = path.join(__dirname, "../controllers/studentController.js");
    const originalLoad = Module._load;

    Module._load = function (request, parent, isMain) {
        if (parent && parent.filename === controllerPath) {
            if (request === "../services/csvService") {
                return { readCSV: async () => structuredClone(students) };
            }
            if (request === "../middleware/wardenHostelAccess") {
                return { studentBelongsToWardenHostel: () => true };
            }
            if (request === "../services/studentRemovalService") {
                return {
                    permanentlyRemoveStudentRecord: async (...args) => {
                        removalCalls.push(args);
                        return { roll_no: args[0], full_name: "Selected Student" };
                    }
                };
            }
            if (request === "../services/emailService") {
                return { sendStudentApprovalEmail: async () => {} };
            }
        }

        return originalLoad.call(this, request, parent, isMain);
    };

    delete require.cache[controllerPath];
    try {
        return require(controllerPath);
    } finally {
        delete require.cache[controllerPath];
        Module._load = originalLoad;
    }
}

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

test("permanent removal clears only the selected student's active data", async t => {
    const fixture = await createFixture();
    t.after(() => fs.rmSync(fixture.directory, { recursive: true, force: true }));

    const removed = await permanentlyRemoveStudentRecord(
        " roll-100 ",
        fixture.files,
        {
            reason: "Completed Studies",
            wardenId: "WARDEN-1",
            wardenName: "Warden One"
        }
    );
    assert.equal(removed.roll_no, fixture.selected.roll_no);
    assert.equal(removed.full_name, fixture.selected.full_name);
    assert.equal(removed.previous_room_no, "A101");
    assert.equal(removed.vacated_reason, "Completed Studies");

    const students = await readCSV(fixture.files.students);
    const registrations = await readCSV(fixture.files.registrations);
    assert.deepEqual(students.map(student => student.roll_no), ["ROLL-200"]);
    assert.deepEqual(registrations.map(student => student.roll_no), ["ROLL-200"]);
    assert.equal(students.find(student =>
    student.roll_no === fixture.selected.roll_no ||
    student.email === fixture.selected.email
), undefined);

    const rooms = await readCSV(fixture.files.rooms);
    assert.equal(rooms[0].occupied, "1");
    assert.equal(rooms[0].status, "Partially Filled");
    assert.equal(rooms[0].occupants, "ROLL-200");
    assert.equal(rooms[1].occupied, "0");

    const vacatedHistory = await readCSV(fixture.files.vacatedHistory);
    assert.equal(vacatedHistory.length, 2);
    assert.equal(vacatedHistory[0].roll_no, "ROLL-OLD");
    assert.equal(vacatedHistory[1].roll_no, fixture.selected.roll_no);
    assert.equal(vacatedHistory[1].full_name, fixture.selected.full_name);
    assert.equal(vacatedHistory[1].gender, fixture.selected.gender);
    assert.equal(vacatedHistory[1].previous_block, "A");
    assert.equal(vacatedHistory[1].previous_room_no, "A101");
    assert.equal(vacatedHistory[1].vacated_reason, "Completed Studies");
    assert.equal(vacatedHistory[1].vacated_by_id, "WARDEN-1");
    assert.equal(vacatedHistory[1].vacated_by_name, "Warden One");
    assert.ok(vacatedHistory[1].vacated_at);
    assert.equal(Object.prototype.hasOwnProperty.call(vacatedHistory[1], "password"), false);
    await assert.rejects(
        permanentlyRemoveStudentRecord("ROLL-100", fixture.files, {
            reason: "Completed Studies"
        }),
        error => error.statusCode === 404
    );
    assert.equal((await readCSV(fixture.files.vacatedHistory)).length, 2);

    const qrTokens = await readCSV(fixture.files.qrTokens);
    assert.deepEqual(qrTokens.map(token => token.token_id), ["OTHER"]);
    assert.deepEqual(JSON.parse(fs.readFileSync(fixture.files.studentPasswordResets, "utf8")), [
        { email: fixture.other.email, token_hash: "other-reset" }
    ]);
    assert.deepEqual(JSON.parse(fs.readFileSync(fixture.files.passwordResets, "utf8")), [
        { email: fixture.selected.email, role: "warden", token_hash: "warden-reset" },
        { email: fixture.other.email, role: "student", token_hash: "other-auth-reset" }
    ]);

    fixture.historicalFiles.forEach((filePath, index) => {
        assert.equal(fs.readFileSync(filePath, "utf8"), `historical-record-${index}\n`);
    });

    const csvService = require("../services/csvService");
    const originalReadCSV = csvService.readCSV;
    const originalWriteCSV = csvService.writeCSV;
    const databaseFiles = {
        [path.resolve(path.join(__dirname, "..", "database", "students.csv"))]: fixture.files.students,
        [path.resolve(path.join(__dirname, "..", "database", "registrations.csv"))]: fixture.files.registrations
    };
    csvService.readCSV = filePath =>
        originalReadCSV(databaseFiles[path.resolve(filePath)] || filePath);
    csvService.writeCSV = (filePath, headers, records) =>
        originalWriteCSV(databaseFiles[path.resolve(filePath)] || filePath, headers, records);

    try {
        const { loginStudent, registerStudent } = require("../controllers/studentController");
        const invoke = async (handler, req) => {
            const response = {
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
            await handler(req, response);
            return response;
        };
        const oldLogin = await invoke(loginStudent, {
            body: { login_id: fixture.selected.roll_no, password: "previous-password" }
        });
        assert.equal(oldLogin.statusCode, 401);

        const passportPath = path.join(fixture.directory, "new-registration-passport.jpg");
        fs.writeFileSync(passportPath, "passport");
        const registration = await invoke(registerStudent, {
            body: {
                roll_no: "ROLL-NEW-REGISTRATION",
                full_name: fixture.selected.full_name,
                gender: fixture.selected.gender,
                email: "new-registration@example.test",
                password: "New-registration-password!"
            },
            files: {
                passportPhoto: [{
                    filename: "new-registration-passport.jpg",
                    path: passportPath
                }]
            }
        });
        assert.equal(registration.statusCode, 201);

        const oldLoginAfterRegistration = await invoke(loginStudent, {
            body: { login_id: fixture.selected.email, password: "previous-password" }
        });
        assert.equal(oldLoginAfterRegistration.statusCode, 401);
        assert.equal((await readCSV(fixture.files.students)).some(student =>
            student.roll_no === "ROLL-NEW-REGISTRATION" &&
            student.status === "Pending"
        ), false);
        assert.equal((await readCSV(fixture.files.registrations)).some(student =>
            student.roll_no === "ROLL-NEW-REGISTRATION" &&
            student.status === "Pending"
        ), true);
    } finally {
        csvService.readCSV = originalReadCSV;
        csvService.writeCSV = originalWriteCSV;
    }
});

test("permanent removal restores all data files if a later write fails", async t => {
    const fixture = await createFixture();
    t.after(() => fs.rmSync(fixture.directory, { recursive: true, force: true }));
    const affectedFiles = Object.values(fixture.files);
    const originalContents = new Map(affectedFiles.map(filePath => [
        filePath,
        fs.readFileSync(filePath)
    ]));
    const originalWriteFileSync = fs.writeFileSync;
    let failOnce = true;
    fs.writeFileSync = function (filePath, ...args) {
        if (filePath === fixture.files.passwordResets && failOnce) {
            failOnce = false;
            throw new Error("simulated password-reset store write failure");
        }
        return originalWriteFileSync.call(fs, filePath, ...args);
    };

    try {
        await assert.rejects(
            permanentlyRemoveStudentRecord("ROLL-100", fixture.files, {
                reason: "Personal Reasons"
            }),
            /simulated password-reset store write failure/
        );
    } finally {
        fs.writeFileSync = originalWriteFileSync;
    }

    for (const [filePath, contents] of originalContents) {
        assert.deepEqual(fs.readFileSync(filePath), contents);
    }
});

test("permanent removal rejects ambiguous or missing admission numbers without writing", async t => {
    const fixture = await createFixture();
    t.after(() => fs.rmSync(fixture.directory, { recursive: true, force: true }));

    await assert.rejects(
        permanentlyRemoveStudentRecord("MISSING", fixture.files, {
            reason: "Personal Reasons"
        }),
        error => error.statusCode === 404
    );
    await assert.rejects(
        permanentlyRemoveStudentRecord(" ", fixture.files, {
            reason: "Personal Reasons"
        }),
        error => error.statusCode === 400
    );

    const students = await readCSV(fixture.files.students);
    await writeCSV(fixture.files.students, studentHeaders, [...students, fixture.selected]);
    const originalStudents = fs.readFileSync(fixture.files.students);
    await assert.rejects(
        permanentlyRemoveStudentRecord("ROLL-100", fixture.files, {
            reason: "Personal Reasons"
        }),
        error => error.statusCode === 409
    );
    assert.deepEqual(fs.readFileSync(fixture.files.students), originalStudents);
});

test("permanent removal stores custom Other text and rejects Other without custom text", async t => {
    const fixture = await createFixture();
    t.after(() => fs.rmSync(fixture.directory, { recursive: true, force: true }));

    await assert.rejects(
        permanentlyRemoveStudentRecord("ROLL-100", fixture.files, { reason: "Other" }),
        error => error.statusCode === 400
    );

    const customReason = "Student voluntarily discontinued hostel accommodation.";
    await permanentlyRemoveStudentRecord("ROLL-100", fixture.files, {
        reason: customReason,
        wardenId: "WARDEN-2",
        wardenName: "Warden Two"
    });

    const history = await readCSV(fixture.files.vacatedHistory);
    assert.equal(history[1].vacated_reason, customReason);
    assert.equal(history[1].vacated_by_name, "Warden Two");
});

test("permanent vacate endpoint validates dropdown/custom reasons and records the Warden", async () => {
    const removalCalls = [];
    const controller = loadStudentControllerForVacating([{
        roll_no: "ROLL-100",
        full_name: "Selected Student",
        gender: "Female"
    }], removalCalls);
    const warden = { employee_id: "WARDEN-1", full_name: "Warden One" };
    const invoke = async body => {
        const response = mockResponse();
        await controller.removeStudentPermanently({
            params: { roll_no: "ROLL-100" },
            body,
            warden,
            wardenAllowedGender: "Female"
        }, response);
        return response;
    };

    const selectedReason = await invoke({
        selected_reason: "Completed Studies",
        reason: "Completed Studies"
    });
    assert.equal(selectedReason.statusCode, 200);
    assert.equal(removalCalls[0][2].reason, "Completed Studies");
    assert.equal(removalCalls[0][2].wardenId, "WARDEN-1");
    assert.equal(removalCalls[0][2].wardenName, "Warden One");

    const customReason = "Student voluntarily discontinued hostel accommodation.";
    const otherReason = await invoke({
        selected_reason: "Other",
        reason: customReason
    });
    assert.equal(otherReason.statusCode, 200);
    assert.equal(removalCalls[1][2].reason, customReason);

    const missingCustomReason = await invoke({
        selected_reason: "Other",
        reason: "Other"
    });
    assert.equal(missingCustomReason.statusCode, 400);
    assert.equal(removalCalls.length, 2);
});
