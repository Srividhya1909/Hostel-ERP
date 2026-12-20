const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const bcrypt = require("bcrypt");
const { readCSV, writeCSV } = require("../services/csvService");
const {
    studentHeaders,
    roomHeaders,
    qrTokenHeaders
} = require("../services/dbInit");
const { permanentlyRemoveStudentRecord } = require("../services/studentRemovalService");

async function createFixture() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "hostel-student-removal-"));
    const files = {
        students: path.join(directory, "students.csv"),
        registrations: path.join(directory, "registrations.csv"),
        rooms: path.join(directory, "rooms.csv"),
        qrTokens: path.join(directory, "qr_tokens.csv"),
        studentPasswordResets: path.join(directory, "student_password_resets.json"),
        passwordResets: path.join(directory, "password_resets.json")
    };
    const selected = {
        admission_no: "ADM-100",
        roll_no: "ROLL-100",
        full_name: "Selected Student",
        gender: "Female",
        email: "selected@example.test",
        password: await bcrypt.hash("previous-password", 4),
        room_no: "A101",
        status: "Approved"
    };
    const other = {
        admission_no: "ADM-200",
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
        { token_id: "TARGET", token: "target-token", student_id: "ADM-100", roll_no: "ROLL-100" },
        { token_id: "OTHER", token: "other-token", student_id: "ADM-200", roll_no: "ROLL-200" }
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

test("permanent removal clears only the selected student's active data", async t => {
    const fixture = await createFixture();
    t.after(() => fs.rmSync(fixture.directory, { recursive: true, force: true }));

    const removed = await permanentlyRemoveStudentRecord(" adm-100 ", fixture.files);
    assert.deepEqual(removed, {
        admission_no: fixture.selected.admission_no,
        full_name: fixture.selected.full_name
    });

    const students = await readCSV(fixture.files.students);
    const registrations = await readCSV(fixture.files.registrations);
    assert.deepEqual(students.map(student => student.admission_no), ["ADM-200"]);
    assert.deepEqual(registrations.map(student => student.admission_no), ["ADM-200"]);
    assert.equal(students.find(student =>
        student.admission_no === fixture.selected.admission_no ||
        student.roll_no === fixture.selected.roll_no ||
        student.email === fixture.selected.email
    ), undefined);

    const rooms = await readCSV(fixture.files.rooms);
    assert.equal(rooms[0].occupied, "1");
    assert.equal(rooms[0].status, "Partially Filled");
    assert.equal(rooms[0].occupants, "ROLL-200");
    assert.equal(rooms[1].occupied, "0");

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
            body: { login_id: fixture.selected.admission_no, password: "previous-password" }
        });
        assert.equal(oldLogin.statusCode, 401);

        const registration = await invoke(registerStudent, {
            body: {
                admission_no: fixture.selected.admission_no,
                roll_no: fixture.selected.roll_no,
                full_name: fixture.selected.full_name,
                gender: fixture.selected.gender,
                email: fixture.selected.email,
                password: "new-registration-password"
            }
        });
        assert.equal(registration.statusCode, 201);

        const oldLoginAfterRegistration = await invoke(loginStudent, {
            body: { login_id: fixture.selected.email, password: "previous-password" }
        });
        assert.equal(oldLoginAfterRegistration.statusCode, 401);
        assert.equal((await readCSV(fixture.files.students)).some(student =>
            student.admission_no === fixture.selected.admission_no &&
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
            permanentlyRemoveStudentRecord("ADM-100", fixture.files),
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
        permanentlyRemoveStudentRecord("MISSING", fixture.files),
        error => error.statusCode === 404
    );
    await assert.rejects(
        permanentlyRemoveStudentRecord(" ", fixture.files),
        error => error.statusCode === 400
    );

    const students = await readCSV(fixture.files.students);
    await writeCSV(fixture.files.students, studentHeaders, [...students, fixture.selected]);
    const originalStudents = fs.readFileSync(fixture.files.students);
    await assert.rejects(
        permanentlyRemoveStudentRecord("ADM-100", fixture.files),
        error => error.statusCode === 409
    );
    assert.deepEqual(fs.readFileSync(fixture.files.students), originalStudents);
});
