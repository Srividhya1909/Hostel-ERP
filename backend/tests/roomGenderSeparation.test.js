const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const csvService = require("../services/csvService");
const { roomHeaders, studentHeaders } = require("../services/dbInit");

let fixtureFiles = null;
const originalReadCSV = csvService.readCSV;
const originalWriteCSV = csvService.writeCSV;
csvService.readCSV = filePath =>
    originalReadCSV(fixtureFiles?.[path.basename(filePath)] || filePath);
csvService.writeCSV = (filePath, headers, records) =>
    originalWriteCSV(fixtureFiles?.[path.basename(filePath)] || filePath, headers, records);

const {
    allocateRoom,
    getAllRooms,
    getRoomStats,
    getStudentsWaitingForAllocation,
    transferRoom,
    getExpectedRoomBlock,
    validateStudentRoomBlock
} = require("../controllers/roomController");

async function createFixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "hostel-room-gender-"));
    fixtureFiles = {
        "rooms.csv": path.join(directory, "rooms.csv"),
        "students.csv": path.join(directory, "students.csv"),
        "registrations.csv": path.join(directory, "registrations.csv")
    };
    const rooms = [
        {
            room_id: "A101",
            block: "A",
            floor: "1",
            capacity: "2",
            occupied: "0",
            status: "Available",
            maintenance: "false",
            occupants: ""
        },
        {
            room_id: "B101",
            block: "B",
            floor: "1",
            capacity: "2",
            occupied: "0",
            status: "Available",
            maintenance: "false",
            occupants: ""
        }
    ];
    const students = [
        {
            admission_no: "MALE-1",
            roll_no: "M-1",
            full_name: "Male Student",
            gender: "Male",
            room_no: "",
            status: "Pending"
        },
        {
            admission_no: "FEMALE-1",
            roll_no: "F-1",
            full_name: "Female Student",
            gender: "Female",
            room_no: "",
            status: "Pending"
        }
    ];
    await csvService.writeCSV(fixtureFiles["rooms.csv"], roomHeaders, rooms);
    await csvService.writeCSV(fixtureFiles["students.csv"], studentHeaders, students);
    await csvService.writeCSV(fixtureFiles["registrations.csv"], studentHeaders, students);
    t.after(() => {
        fixtureFiles = null;
        fs.rmSync(directory, { recursive: true, force: true });
    });
    return { rooms, students };
}

async function invoke(handler, req) {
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
}

test("gender maps to its assigned room block", () => {
    assert.equal(getExpectedRoomBlock(" Male "), "A");
    assert.equal(getExpectedRoomBlock("female"), "B");
    assert.equal(getExpectedRoomBlock("unknown"), "");
});

test("allocation rejects rooms outside the student's hostel block", () => {
    assert.equal(
        validateStudentRoomBlock({ gender: "Male" }, { block: "B" }),
        "Male students can only be allocated to Block A rooms."
    );
    assert.equal(
        validateStudentRoomBlock({ gender: "Female" }, { block: "A" }),
        "Female students can only be allocated to Block B rooms."
    );
    assert.equal(
        validateStudentRoomBlock({ gender: "Female" }, { block: "B" }),
        ""
    );
});

test("transfers must stay within the student's hostel block", () => {
    assert.equal(
        validateStudentRoomBlock({ gender: "Male" }, { block: "B" }, "transferred"),
        "Male students can only be transferred within Block A."
    );
    assert.equal(
        validateStudentRoomBlock({ gender: "Female" }, { block: "A" }, "transferred"),
        "Female students can only be transferred within Block B."
    );
    assert.equal(
        validateStudentRoomBlock({ gender: "Male" }, { block: "A" }, "transferred"),
        ""
    );
});

test("allocation rejects missing or unsupported room and student data", () => {
    assert.match(
        validateStudentRoomBlock({ gender: "Other" }, { block: "A" }),
        /gender is missing or invalid/
    );
    assert.match(
        validateStudentRoomBlock({ gender: "Male" }, {}),
        /valid block in the room database/
    );
});

test("Warden room, waiting-student, and stats APIs are gender and block scoped", async t => {
    const { rooms, students } = await createFixture(t);
    students[0].room_no = "A101";
    students[0].status = "Approved";
    students[1].room_no = "B101";
    students[1].status = "Approved";
    rooms[0].occupied = "1";
    rooms[0].status = "Partially Filled";
    rooms[0].occupants = "M-1";
    rooms[1].occupied = "1";
    rooms[1].status = "Partially Filled";
    rooms[1].occupants = "F-1";
    await csvService.writeCSV(fixtureFiles["rooms.csv"], roomHeaders, rooms);
    await csvService.writeCSV(fixtureFiles["students.csv"], studentHeaders, students);

    const maleRooms = await invoke(getAllRooms, {
        query: {},
        wardenAllowedGender: "Male"
    });
    assert.deepEqual(maleRooms.body.rooms.map(room => room.room_id), ["A101"]);
    assert.deepEqual(maleRooms.body.rooms[0].occupants.map(occupant => occupant.roll), ["M-1"]);
    const femaleRooms = await invoke(getAllRooms, {
        query: {},
        wardenAllowedGender: "Female"
    });
    assert.deepEqual(femaleRooms.body.rooms.map(room => room.room_id), ["B101"]);
    assert.deepEqual(femaleRooms.body.rooms[0].occupants.map(occupant => occupant.roll), ["F-1"]);

    students[0].room_no = "";
    students[0].status = "Pending";
    students[1].room_no = "";
    students[1].status = "Pending";
    await csvService.writeCSV(fixtureFiles["students.csv"], studentHeaders, students);
    const femaleWaiting = await invoke(getStudentsWaitingForAllocation, {
        wardenAllowedGender: "Female"
    });
    assert.deepEqual(femaleWaiting.body.students.map(student => student.admissionNo), ["FEMALE-1"]);
    const maleWaiting = await invoke(getStudentsWaitingForAllocation, {
        wardenAllowedGender: "Male"
    });
    assert.deepEqual(maleWaiting.body.students.map(student => student.admissionNo), ["MALE-1"]);

    const maleStats = await invoke(getRoomStats, { wardenAllowedGender: "Male" });
    assert.equal(maleStats.body.stats.totalRooms, 1);
    assert.equal(maleStats.body.stats.waitingStudents, 1);
    const femaleStats = await invoke(getRoomStats, { wardenAllowedGender: "Female" });
    assert.equal(femaleStats.body.stats.totalRooms, 1);
    assert.equal(femaleStats.body.stats.waitingStudents, 1);
});

test("allocation rejects a cross-block assignment without changing CSV records", async t => {
    const { rooms, students } = await createFixture(t);
    students[0].room_no = "A101";
    students[0].status = "Approved";
    rooms[0].occupied = "1";
    rooms[0].status = "Partially Filled";
    rooms[0].occupants = "M-1";
    await csvService.writeCSV(fixtureFiles["rooms.csv"], roomHeaders, rooms);
    await csvService.writeCSV(fixtureFiles["students.csv"], studentHeaders, students);
    const beforeStudents = fs.readFileSync(fixtureFiles["students.csv"]);
    const response = await invoke(allocateRoom, {
        body: {
            student_id: "MALE-1",
            room_no: "B101"
        },
        wardenAllowedGender: "Male"
    });

    assert.equal(response.statusCode, 400);
    assert.match(response.body.message, /Male students can only be allocated to Block A/);
    assert.deepEqual(fs.readFileSync(fixtureFiles["students.csv"]), beforeStudents);
});

test("transfer rejects a cross-block destination without changing CSV records", async t => {
    const { rooms, students } = await createFixture(t);
    students[0].room_no = "A101";
    students[0].status = "Approved";
    rooms[0].occupied = "1";
    rooms[0].status = "Partially Filled";
    rooms[0].occupants = "M-1";
    await csvService.writeCSV(fixtureFiles["rooms.csv"], roomHeaders, rooms);
    await csvService.writeCSV(fixtureFiles["students.csv"], studentHeaders, students);
    const beforeStudents = fs.readFileSync(fixtureFiles["students.csv"]);
    const response = await invoke(transferRoom, {
        body: {
            student_id: "MALE-1",
            new_room_no: "B101"
        },
        wardenAllowedGender: "Male"
    });

    assert.equal(response.statusCode, 400);
    assert.match(response.body.message, /Male students can only be transferred within Block A/);
    assert.deepEqual(fs.readFileSync(fixtureFiles["students.csv"]), beforeStudents);
});
