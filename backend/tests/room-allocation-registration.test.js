const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { test } = require("node:test");
const csvService = require("../services/csvService");

const studentHeaders = [
    "roll_no",
    "full_name",
    "gender",
    "email",
    "phone_no",
    "department",
    "year",
    "parents_phone",
    "password",
    "address",
    "id_proof",
    "passport_photo",
    "room_no",
    "bed",
    "status",
    "approved_by",
    "approved_date",
    "created_at",
    "rejection_reason"
].map(id => ({ id, title: id }));
const roomHeaders = [
    "room_id",
    "block",
    "floor",
    "capacity",
    "occupied",
    "status",
    "maintenance",
    "occupants"
].map(id => ({ id, title: id }));
const otherHeaders = [{ id: "id", title: "id" }];

function headersFor(records, fallback) {
    const fields = new Set(fallback.map(header => header.id));
    records.forEach(record =>
        Object.keys(record).forEach(field => fields.add(field))
    );
    return [...fields].map(id => ({ id, title: id }));
}

async function createAllocationContext(t, {
    students = [],
    registrations = [],
    rooms = [],
    blocks = [{ identifier: "B", hostel_type: "Boys Hostel" }],
    failWriteFor = ""
} = {}) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "room-allocation-registration-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

    const files = {
        students: path.join(directory, "students.csv"),
        registrations: path.join(directory, "registrations.csv"),
        rooms: path.join(directory, "rooms.csv"),
        blocks: path.join(directory, "blocks.csv")
    };

    await csvService.writeCSV(files.students, headersFor(students, studentHeaders), students);
    await csvService.writeCSV(files.registrations, headersFor(registrations, studentHeaders), registrations);
    await csvService.writeCSV(files.rooms, headersFor(rooms, roomHeaders), rooms);
    await csvService.writeCSV(files.blocks, [
        { id: "identifier", title: "identifier" },
        { id: "hostel_type", title: "hostel_type" }
    ], blocks);

    const controllerPath = require.resolve("../controllers/roomController");
    delete require.cache[controllerPath];
    const originalLoad = Module._load;
    let shouldFailWrite = Boolean(failWriteFor);
    Module._load = function(request, parent, isMain) {
        if (parent?.filename === controllerPath) {
            if (request === "../services/csvService") {
                return {
                    ...csvService,
                    writeCSV: async (filePath, headers, records) => {
                        if (shouldFailWrite && filePath === files[failWriteFor]) {
                            shouldFailWrite = false;
                            throw new Error("Simulated CSV write failure.");
                        }
                        return csvService.writeCSV(filePath, headers, records);
                    }
                };
            }
            if (request === "../services/emailService") {
                return { sendStudentApprovalEmail: async () => {} };
            }
            if (request === "../services/dbInit") {
                return {
                    roomHeaders,
                    studentHeaders,
                    notificationHeaders: otherHeaders,
                    leaveHeaders: otherHeaders,
                    outpassHeaders: otherHeaders,
                    movementHeaders: otherHeaders,
                    qrTokenHeaders: otherHeaders,
                    roomRemovalHeaders: otherHeaders,
                    roomTransferHeaders: otherHeaders,
                    vacatedStudentHeaders: otherHeaders,
                    STUDENTS_CSV: files.students,
                    REGISTRATIONS_CSV: files.registrations,
                    LEAVE_CSV: path.join(directory, "leave.csv"),
                    OUTPASS_CSV: path.join(directory, "outpass.csv"),
                    ROOMS_CSV: files.rooms,
                    NOTIFICATIONS_CSV: path.join(directory, "notifications.csv"),
                    MOVEMENTS_CSV: path.join(directory, "movements.csv"),
                    QR_TOKENS_CSV: path.join(directory, "qr.csv"),
                    ROOM_REMOVALS_CSV: path.join(directory, "removals.csv"),
                    ROOM_TRANSFERS_CSV: path.join(directory, "transfers.csv"),
                    VACATED_STUDENTS_CSV: path.join(directory, "vacated.csv"),
                    BLOCKS_CSV: files.blocks
                };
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

    return { controller, files };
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

async function allocate(controller, rollNo, roomNo, bed, allowedGender = "Male") {
    const response = mockResponse();
    await controller.allocateRoom({
        body: {
            roll_no: rollNo,
            room_no: roomNo,
            bed: String(bed),
            approved_by: "WARDEN-1"
        },
        wardenAllowedGender: allowedGender
    }, response);
    return response;
}

function availableRoom(roomId, capacity = 2) {
    return {
        room_id: roomId,
        block: "B",
        floor: "1",
        capacity: String(capacity),
        occupied: "0",
        status: "Available",
        maintenance: "false",
        occupants: ""
    };
}

function pendingRegistration(rollNo) {
    return {
        roll_no: rollNo,
        full_name: "New Student",
        gender: "Male",
        email: `${rollNo.toLowerCase()}@example.test`,
        phone_no: "5550100",
        department: "Computer Science",
        year: "1st Year",
        parents_phone: "5550101",
        password: "hashed-password",
        address: "Complete registration address",
        id_proof: "proof.jpg",
        passport_photo: "photo.jpg",
        room_no: "",
        bed: "",
        status: "Pending",
        approved_by: "",
        approved_date: "",
        created_at: "12/29/2026",
        rejection_reason: ""
    };
}

test("room allocation supports registration-only students and approves atomically", async t => {
    const registration = pendingRegistration("NEW-100");
    const { controller, files } = await createAllocationContext(t, {
        registrations: [registration],
        rooms: [availableRoom("B101")]
    });

    const response = await allocate(controller, registration.roll_no, "B101", 1);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.student.address, registration.address);
    assert.equal(response.body.student.room_no, "B101");
    assert.equal(response.body.student.bed, "1");

    const students = await csvService.readCSV(files.students);
    const registrations = await csvService.readCSV(files.registrations);
    const rooms = await csvService.readCSV(files.rooms);
    assert.equal(students.length, 1);
    assert.equal(students[0].status, "Approved");
    assert.equal(students[0].password, registration.password);
    assert.equal(registrations.length, 1);
    assert.equal(registrations[0].status, "Approved");
    assert.equal(registrations[0].room_no, "B101");
    assert.equal(rooms[0].occupied, "1");
    assert.equal(rooms[0].occupants, "NEW-100");
});

test("room allocation still accepts students already in students.csv", async t => {
    const existing = {
        ...pendingRegistration("EXIST-100"),
        status: "Approved"
    };
    const { controller, files } = await createAllocationContext(t, {
        students: [existing],
        rooms: [availableRoom("B102")]
    });

    const response = await allocate(controller, existing.roll_no, "B102", 1);
    assert.equal(response.statusCode, 200);
    const students = await csvService.readCSV(files.students);
    assert.equal(students.length, 1);
    assert.equal(students[0].status, "Approved");
    assert.equal(students[0].room_no, "B102");
});

test("registration-only students can be allocated by a Girls Warden", async t => {
    const registration = {
        ...pendingRegistration("GIRL-100"),
        gender: "Female"
    };
    const room = {
        ...availableRoom("G101"),
        block: "G"
    };
    const { controller, files } = await createAllocationContext(t, {
        registrations: [registration],
        rooms: [room],
        blocks: [{ identifier: "G", hostel_type: "Girls Hostel" }]
    });

    const response = await allocate(
        controller,
        registration.roll_no,
        "G101",
        1,
        "Female"
    );
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.student.gender, "Female");
    assert.equal((await csvService.readCSV(files.registrations))[0].status, "Approved");
});

test("full rooms and occupied beds leave registrations pending", async t => {
    const fullRegistration = pendingRegistration("FULL-100");
    const fullOccupant = {
        ...pendingRegistration("OCCUPANT-100"),
        status: "Approved",
        room_no: "B103",
        bed: "1"
    };
    const { controller, files } = await createAllocationContext(t, {
        students: [fullOccupant],
        registrations: [fullRegistration],
        rooms: [availableRoom("B103", 1)]
    });

    const fullResponse = await allocate(controller, "FULL-100", "B103", 1);
    assert.equal(fullResponse.statusCode, 400);
    assert.equal((await csvService.readCSV(files.registrations))[0].status, "Pending");
    assert.equal((await csvService.readCSV(files.students)).length, 1);

    const occupiedBedRegistration = pendingRegistration("BED-100");
    const secondContext = await createAllocationContext(t, {
        students: [{
            ...pendingRegistration("BED-OCCUPANT"),
            status: "Approved",
            room_no: "B104",
            bed: "1"
        }],
        registrations: [occupiedBedRegistration],
        rooms: [availableRoom("B104", 2)]
    });
    const bedResponse = await allocate(
        secondContext.controller,
        "BED-100",
        "B104",
        1
    );
    assert.equal(bedResponse.statusCode, 400);
    assert.equal(
        (await csvService.readCSV(secondContext.files.registrations))[0].status,
        "Pending"
    );
    assert.equal((await csvService.readCSV(secondContext.files.students)).length, 1);
});

test("students with an existing active allocation cannot be allocated twice", async t => {
    const allocatedStudent = {
        ...pendingRegistration("DUPLICATE-100"),
        status: "Approved",
        room_no: "B105",
        bed: "1"
    };
    const { controller, files } = await createAllocationContext(t, {
        students: [allocatedStudent],
        registrations: [allocatedStudent],
        rooms: [availableRoom("B105"), availableRoom("B106")]
    });

    const response = await allocate(controller, allocatedStudent.roll_no, "B105", 1);
    assert.equal(response.statusCode, 400);
    assert.equal((await csvService.readCSV(files.students)).length, 1);
    assert.equal((await csvService.readCSV(files.registrations))[0].status, "Approved");
    assert.equal((await csvService.readCSV(files.rooms))[0].occupied, "0");
});

test("a CSV write failure rolls back the allocation and leaves approval pending", async t => {
    const registration = pendingRegistration("ROLLBACK-100");
    const { controller, files } = await createAllocationContext(t, {
        registrations: [registration],
        rooms: [availableRoom("B107")],
        failWriteFor: "registrations"
    });

    const response = await allocate(controller, registration.roll_no, "B107", 1);
    assert.equal(response.statusCode, 500);
    assert.equal((await csvService.readCSV(files.students)).length, 0);
    assert.equal((await csvService.readCSV(files.registrations))[0].status, "Pending");
    assert.equal((await csvService.readCSV(files.rooms))[0].occupied, "0");
});
