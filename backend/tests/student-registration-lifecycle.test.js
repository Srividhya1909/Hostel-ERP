const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { test } = require("node:test");
const csvService = require("../services/csvService");
const {
    studentHeaders,
    vacatedStudentHeaders
} = require("../services/dbInit");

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

test("registration approval and rejection lifecycle preserves both CSV files correctly", async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "student-registration-lifecycle-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

    const files = {
        students: path.join(directory, "students.csv"),
        registrations: path.join(directory, "registrations.csv"),
        vacated: path.join(directory, "vacated_students.csv")
    };

    await csvService.writeCSV(files.students, studentHeaders, []);
    await csvService.writeCSV(files.registrations, studentHeaders, []);
    await csvService.writeCSV(files.vacated, vacatedStudentHeaders, []);

    const originalLoad = Module._load;
    Module._load = function(request, parent, isMain) {
        if (parent?.filename.endsWith("controllers\\studentController.js") ||
            parent?.filename.endsWith("controllers/studentController.js")) {
            if (request === "../services/csvService") {
                return {
                    readCSV: async filePath => {
                        const target = path.basename(filePath) === "students.csv"
                            ? files.students
                            : files.registrations;
                        return csvService.readCSV(target);
                    },
                    writeCSV: async (filePath, header, records) => {
                        const target = path.basename(filePath) === "students.csv"
                            ? files.students
                            : files.registrations;
                        return csvService.writeCSV(target, header, records);
                    },
                    appendCSV: csvService.appendCSV
                };
            }
            if (request === "../middleware/wardenHostelAccess") {
                return { studentBelongsToWardenHostel: () => true };
            }
            if (request === "../services/emailService") {
                return {
                    sendStudentApprovalEmail: async () => {},
                    sendStudentRejectionEmail: async () => {}
                };
            }
            if (request === "../services/studentRemovalService") {
                return { permanentlyRemoveStudentRecord: async () => ({}) };
            }
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    delete require.cache[require.resolve("../controllers/studentController")];
    let controller;
    try {
        controller = require("../controllers/studentController");
    } finally {
        Module._load = originalLoad;
    }

    const passportPath = path.join(directory, "passport.jpg");
    fs.writeFileSync(passportPath, "photo");

    const invalidPasswords = [
        { password: "", missingRule: "at least 8 characters" },
        { password: "Short1!", missingRule: "at least 8 characters" },
        { password: "lowercase1!", missingRule: "at least one uppercase letter (A-Z)" },
        { password: "UPPERCASE1!", missingRule: "at least one lowercase letter (a-z)" },
        { password: "Uppercase1", missingRule: "at least one special character" }
    ];
    for (const { password, missingRule } of invalidPasswords) {
        const invalidRegistration = mockResponse();
        await controller.registerStudent({ body: { password } }, invalidRegistration);
        assert.equal(invalidRegistration.statusCode, 400);
        assert.equal(invalidRegistration.body.success, false);
        assert.ok(invalidRegistration.body.message.includes(missingRule));
    }

    const registration = mockResponse();
    await controller.registerStudent({
        body: {
            roll_no: "ROLL-LIFE-1",
            full_name: "Lifecycle Student",
            gender: "Female",
            email: "lifecycle@example.test",
            phone_no: "5550001",
            department: "Computer Science",
            year: "1",
            parents_phone: "5550002",
            password: "Student#2026",
            address: "Test address",
            id_proof: "id-proof.jpg"
        },
        files: {
            passportPhoto: [{
                filename: "passport.jpg",
                path: passportPath
            }]
        }
    }, registration);

    assert.equal(registration.statusCode, 201);
    assert.equal((await csvService.readCSV(files.students)).length, 0);
    assert.equal((await csvService.readCSV(files.registrations)).length, 1);

    const firstApproval = mockResponse();
    await controller.approveStudent({
        params: { roll_no: "ROLL-LIFE-1" },
        body: { room_no: "A101", approved_by: "WARDEN-1" },
        warden: { employee_id: "WARDEN-1", full_name: "Test Warden" }
    }, firstApproval);
    assert.equal(firstApproval.statusCode, 200);

    const secondApproval = mockResponse();
    await controller.approveStudent({
        params: { roll_no: "ROLL-LIFE-1" },
        body: { room_no: "A101", approved_by: "WARDEN-1" },
        warden: { employee_id: "WARDEN-1", full_name: "Test Warden" }
    }, secondApproval);
    assert.equal(secondApproval.statusCode, 200);

    const registrations = await csvService.readCSV(files.registrations);
    const students = await csvService.readCSV(files.students);
    assert.equal(registrations.length, 1);
    assert.equal(registrations[0].status, "Approved");
    assert.equal(students.length, 1);
    assert.equal(students[0].roll_no, "ROLL-LIFE-1");
    assert.equal(students[0].full_name, "Lifecycle Student");
    assert.equal(students[0].room_no, "A101");

    const rejection = mockResponse();
    await controller.rejectStudent({
        params: { roll_no: "ROLL-LIFE-1" },
        body: { reason: "Rejected by Warden" },
        warden: { employee_id: "WARDEN-1", full_name: "Test Warden" }
    }, rejection);
    assert.equal(rejection.statusCode, 200);
    assert.equal((await csvService.readCSV(files.registrations)).length, 0);
    assert.equal((await csvService.readCSV(files.students)).length, 0);
});
