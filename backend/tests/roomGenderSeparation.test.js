
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const csvService = require("../services/csvService");

const {
    roomHeaders,
    roomTransferHeaders,
    roomRemovalHeaders,
    studentHeaders
} = require("../services/dbInit");

let fixtureFiles = null;

const originalReadCSV = csvService.readCSV;
const originalWriteCSV = csvService.writeCSV;

csvService.readCSV = filePath =>
    originalReadCSV(fixtureFiles?.[path.basename(filePath)] || filePath);

csvService.writeCSV = (filePath, headers, records) =>
    originalWriteCSV(
        fixtureFiles?.[path.basename(filePath)] || filePath,
        headers,
        records
    );

const {
    allocateRoom,
    getAllRooms,
    getRoomStats,
    getStudentsWaitingForAllocation,
    cancelStudentRoomAllocation,
    transferRoom,
    getHostelTypeForGender,
    validateStudentRoomBlock
} = require("../controllers/roomController");

async function createFixture(t) {
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), "hostel-room-gender-")
    );

    fixtureFiles = {
        "rooms.csv": path.join(directory, "rooms.csv"),
        "blocks.csv": path.join(directory, "blocks.csv"),
        "students.csv": path.join(directory, "students.csv"),
        "registrations.csv": path.join(directory, "registrations.csv"),
        "room_transfers.csv": path.join(directory, "room_transfers.csv"),
        "room_removals.csv": path.join(directory, "room_removals.csv")
    };

    const blocks = [
        {
            block_id: "BLK-A",
            identifier: "A",
            name: "Building East",
            hostel_type: "Boys Hostel"
        },
        {
            block_id: "BLK-B",
            identifier: "B",
            name: "Building West",
            hostel_type: "Girls Hostel"
        }
    ];

    const rooms = [
        {
            room_id: "A101",
            block: "A",
            hostel_type: "Boys Hostel",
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
            hostel_type: "Girls Hostel",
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
            roll_no: "M-1",
            full_name: "Male Student",
            gender: "Male",
            room_no: "",
            status: "Pending"
        },
        {
            roll_no: "F-1",
            full_name: "Female Student",
            gender: "Female",
            room_no: "",
            status: "Pending"
        }
    ];

    await csvService.writeCSV(
        fixtureFiles["blocks.csv"],
        Object.keys(blocks[0]).map(id => ({ id, title: id })),
        blocks
    );

    await csvService.writeCSV(
        fixtureFiles["rooms.csv"],
        roomHeaders,
        rooms
    );

    await csvService.writeCSV(
        fixtureFiles["students.csv"],
        studentHeaders,
        students
    );

    await csvService.writeCSV(
        fixtureFiles["registrations.csv"],
        studentHeaders,
        students
    );

    await csvService.writeCSV(
        fixtureFiles["room_transfers.csv"],
        roomTransferHeaders,
        []
    );

    await csvService.writeCSV(
        fixtureFiles["room_removals.csv"],
        roomRemovalHeaders,
        []
    );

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

test("gender maps to its assigned hostel type", () => {
    assert.equal(getHostelTypeForGender(" Male "), "Boys Hostel");
    assert.equal(getHostelTypeForGender("female"), "Girls Hostel");
    assert.equal(getHostelTypeForGender("unknown"), "");
});

test("allocation rejects rooms outside the student's hostel block", () => {
    assert.equal(
        validateStudentRoomBlock(
            { gender: "Male" },
            { block: "Any", hostel_type: "Girls Hostel" }
        ),
        "Male students can only be allocated to Boys Hostel rooms."
    );

    assert.equal(
        validateStudentRoomBlock(
            { gender: "Female" },
            { block: "Any", hostel_type: "Boys Hostel" }
        ),
        "Female students can only be allocated to Girls Hostel rooms."
    );

    assert.equal(
        validateStudentRoomBlock(
            { gender: "Female" },
            { block: "Any", hostel_type: "Girls Hostel" }
        ),
        ""
    );
});

test("transfers must stay within the student's hostel block", () => {
    assert.equal(
        validateStudentRoomBlock(
            { gender: "Male" },
            { block: "Any", hostel_type: "Girls Hostel" },
            "transferred"
        ),
        "Male students can only be transferred within Boys Hostel rooms."
    );

    assert.equal(
        validateStudentRoomBlock(
            { gender: "Female" },
            { block: "Any", hostel_type: "Boys Hostel" },
            "transferred"
        ),
        "Female students can only be transferred within Girls Hostel rooms."
    );

    assert.equal(
        validateStudentRoomBlock(
            { gender: "Male" },
            { block: "Any", hostel_type: "Boys Hostel" },
            "transferred"
        ),
        ""
    );
});

test("allocation rejects missing or unsupported room and student data", () => {
    assert.match(
        validateStudentRoomBlock(
            { gender: "Other" },
            { block: "A", hostel_type: "Boys Hostel" }
        ),
        /gender is missing or invalid/
    );

    assert.match(
        validateStudentRoomBlock(
            { gender: "Male" },
            { block: "A" }
        ),
        /valid hostel type/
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

    await csvService.writeCSV(
        fixtureFiles["rooms.csv"],
        roomHeaders,
        rooms
    );

    await csvService.writeCSV(
        fixtureFiles["students.csv"],
        studentHeaders,
        students
    );

    const maleRooms = await invoke(getAllRooms, {
        query: {},
        wardenAllowedGender: "Male"
    });

    assert.deepEqual(
        maleRooms.body.rooms.map(room => room.room_id),
        ["A101"]
    );

    assert.deepEqual(
        maleRooms.body.rooms[0].occupants.map(occupant => occupant.roll),
        ["M-1"]
    );

    const femaleRooms = await invoke(getAllRooms, {
        query: {},
        wardenAllowedGender: "Female"
    });

    assert.deepEqual(
        femaleRooms.body.rooms.map(room => room.room_id),
        ["B101"]
    );

    assert.deepEqual(
        femaleRooms.body.rooms[0].occupants.map(occupant => occupant.roll),
        ["F-1"]
    );

    students[0].room_no = "";
    students[1].room_no = "";

    await csvService.writeCSV(
        fixtureFiles["students.csv"],
        studentHeaders,
        students
    );

    const removalRecords = [
        {
            removal_id: "RM-1",
            student_id: "M-1",
            roll_no: "M-1",
            student_name: "Male Student",
            room_no: "A101",
            block: "A",
            reason: "Room allocation removed by Admin",
            removed_by_id: "ADMIN",
            removed_by_name: "Admin",
            removed_at: "2026-12-30T10:00:00.000Z",
            status: "Cancelled"
        },
        {
            removal_id: "RM-2",
            student_id: "F-1",
            roll_no: "F-1",
            student_name: "Female Student",
            room_no: "B101",
            block: "B",
            reason: "Room allocation removed by Admin",
            removed_by_id: "ADMIN",
            removed_by_name: "Admin",
            removed_at: "2026-12-30T10:01:00.000Z",
            status: "Cancelled"
        }
    ];

    await csvService.writeCSV(
        fixtureFiles["room_removals.csv"],
        roomRemovalHeaders,
        removalRecords
    );

    const femaleWaiting = await invoke(getStudentsWaitingForAllocation, {
        wardenAllowedGender: "Female"
    });

    assert.deepEqual(
        femaleWaiting.body.students.map(student => student.roll),
        ["F-1"]
    );

    const maleWaiting = await invoke(getStudentsWaitingForAllocation, {
        wardenAllowedGender: "Male"
    });

    assert.deepEqual(
        maleWaiting.body.students.map(student => student.roll),
        ["M-1"]
    );

    const maleStats = await invoke(getRoomStats, {
        wardenAllowedGender: "Male"
    });

    assert.equal(maleStats.body.stats.totalRooms, 1);
    assert.equal(maleStats.body.stats.waitingStudents, 1);

    const femaleStats = await invoke(getRoomStats, {
        wardenAllowedGender: "Female"
    });

    assert.equal(femaleStats.body.stats.totalRooms, 1);
    assert.equal(femaleStats.body.stats.waitingStudents, 1);

       // Pending students must not appear.
    students[0].status = "Pending";

    await csvService.writeCSV(
        fixtureFiles["students.csv"],
        studentHeaders,
        students
    );

    const pendingStudentWaiting = await invoke(
        getStudentsWaitingForAllocation,
        { wardenAllowedGender: "Male" }
    );

    assert.deepEqual(pendingStudentWaiting.body.students, []);

    // Rejected students must not appear.
    students[0].status = "Rejected";

    await csvService.writeCSV(
        fixtureFiles["students.csv"],
        studentHeaders,
        students
    );

    const rejectedStudentWaiting = await invoke(
        getStudentsWaitingForAllocation,
        { wardenAllowedGender: "Male" }
    );

    assert.deepEqual(rejectedStudentWaiting.body.students, []);
});

test("Admin allocation removal preserves the student account and creates a waiting-area record", async t => {
    const { rooms, students } = await createFixture(t);

    students[0].status = "Approved";
    students[0].room_no = "A101";
    students[0].bed = "1";

    rooms[0].occupied = "1";
    rooms[0].status = "Partially Filled";
    rooms[0].occupants = "M-1";

    await csvService.writeCSV(
        fixtureFiles["rooms.csv"],
        roomHeaders,
        rooms
    );

    await csvService.writeCSV(
        fixtureFiles["students.csv"],
        studentHeaders,
        students
    );

    await csvService.writeCSV(
        fixtureFiles["registrations.csv"],
        studentHeaders,
        students
    );

    const result = await cancelStudentRoomAllocation(
        "M-1",
        "A101",
        "the Admin",
        "Room allocation removed by Admin"
    );

    assert.equal(result.student.roll_no, "M-1");
    assert.equal(result.student.status, "Approved");
    assert.equal(result.student.room_no, "");
    assert.equal(result.student.bed, "");

    const savedStudents = await csvService.readCSV(
        fixtureFiles["students.csv"]
    );

    assert.equal(savedStudents.length, 2);
    assert.equal(savedStudents[0].roll_no, "M-1");
    assert.equal(savedStudents[0].status, "Approved");
    assert.equal(savedStudents[0].room_no, "");

    const savedRegistrations = await csvService.readCSV(
        fixtureFiles["registrations.csv"]
    );

    assert.equal(savedRegistrations.length, 2);
    assert.equal(savedRegistrations[0].roll_no, "M-1");

    const removals = await csvService.readCSV(
        fixtureFiles["room_removals.csv"]
    );

    assert.equal(removals.length, 1);
    assert.equal(removals[0].roll_no, "M-1");
    assert.equal(removals[0].status, "Cancelled");
    assert.equal(
        removals[0].reason,
        "Room allocation removed by Admin"
    );

    const waiting = await invoke(getStudentsWaitingForAllocation, {
        wardenAllowedGender: "Male"
    });

    assert.deepEqual(
        waiting.body.students.map(student => student.roll),
        ["M-1"]
    );
    assert.deepEqual(
    waiting.body.students.map(student => student.roll),
    ["M-1"]
);

    // Reallocate the student and verify removal history is updated.
    const allocationResult = await invoke(allocateRoom, {
        body: {
            student_id: "M-1",
            room_no: "A101",
            bed: "1",
            approved_by: "Warden"
        },
        wardenAllowedGender: "Male"
    });

    assert.equal(allocationResult.statusCode, 200);

    const updatedRemovals = await csvService.readCSV(
        fixtureFiles["room_removals.csv"]
    );

    assert.equal(updatedRemovals[0].status, "Reallocated");

    const updatedWaiting = await invoke(
        getStudentsWaitingForAllocation,
        { wardenAllowedGender: "Male" }
    );

    assert.deepEqual(updatedWaiting.body.students, []);

});


test("allocation rejects a cross-block assignment without changing CSV records", async t => {
    const { rooms, students } = await createFixture(t);

    students[0].room_no = "A101";
    students[0].status = "Approved";

    rooms[0].occupied = "1";
    rooms[0].status = "Partially Filled";
    rooms[0].occupants = "M-1";

    await csvService.writeCSV(
        fixtureFiles["rooms.csv"],
        roomHeaders,
        rooms
    );

    await csvService.writeCSV(
        fixtureFiles["students.csv"],
        studentHeaders,
        students
    );

    const beforeStudents = fs.readFileSync(
        fixtureFiles["students.csv"]
    );

    const response = await invoke(allocateRoom, {
        body: {
            student_id: "M-1",
            room_no: "B101"
        },
        wardenAllowedGender: "Male"
    });

    assert.equal(response.statusCode, 400);

    assert.match(
        response.body.message,
        /Male students can only be allocated to Boys Hostel/
    );

    assert.deepEqual(
        fs.readFileSync(fixtureFiles["students.csv"]),
        beforeStudents
    );
});

test("transfer rejects a cross-block destination without changing CSV records", async t => {
    const { rooms, students } = await createFixture(t);

    students[0].room_no = "A101";
    students[0].status = "Approved";

    rooms[0].occupied = "1";
    rooms[0].status = "Partially Filled";
    rooms[0].occupants = "M-1";

    await csvService.writeCSV(
        fixtureFiles["rooms.csv"],
        roomHeaders,
        rooms
    );

    await csvService.writeCSV(
        fixtureFiles["students.csv"],
        studentHeaders,
        students
    );

    const beforeStudents = fs.readFileSync(
        fixtureFiles["students.csv"]
    );

    const response = await invoke(transferRoom, {
        body: {
            student_id: "M-1",
            new_room_no: "B101"
        },
        wardenAllowedGender: "Male"
    });

    assert.equal(response.statusCode, 400);

    assert.match(
        response.body.message,
        /Male students can only be transferred within Boys Hostel/
    );

    assert.deepEqual(
        fs.readFileSync(fixtureFiles["students.csv"]),
        beforeStudents
    );
});

test("transfer persists the selected available bed and rejects an occupied bed", async t => {
    const { rooms, students } = await createFixture(t);

    const transferStudent = {
        ...students[0],
        status: "Approved",
        room_no: "A100",
        bed: "2"
    };

    const existingRoommate = {
        ...students[1],
        roll_no: "M-2",
        full_name: "Existing Male Student",
        gender: "Male",
        status: "Approved",
        room_no: "A101",
        bed: "1"
    };

    rooms.push({
        room_id: "A100",
        block: "A",
        hostel_type: "Boys Hostel",
        floor: "1",
        capacity: "2",
        occupied: "1",
        status: "Partially Filled",
        maintenance: "false",
        occupants: "M-1"
    });

    await csvService.writeCSV(
        fixtureFiles["rooms.csv"],
        roomHeaders,
        rooms
    );

    await csvService.writeCSV(
        fixtureFiles["students.csv"],
        studentHeaders,
        [transferStudent, existingRoommate]
    );

    await csvService.writeCSV(
        fixtureFiles["registrations.csv"],
        studentHeaders,
        [transferStudent, existingRoommate]
    );

    const beforeStudents = fs.readFileSync(
        fixtureFiles["students.csv"]
    );

    const occupiedBed = await invoke(transferRoom, {
        body: {
            student_id: "M-1",
            new_room_no: "A101",
            new_bed: "1"
        },
        wardenAllowedGender: "Male",
        warden: {
            employee_id: "WRD-101",
            full_name: "Warden One"
        }
    });

    assert.equal(occupiedBed.statusCode, 400);

    assert.match(
        occupiedBed.body.message,
        /Bed 1 in Room A101 is already occupied/
    );

    assert.deepEqual(
        fs.readFileSync(fixtureFiles["students.csv"]),
        beforeStudents
    );

    const availableBed = await invoke(transferRoom, {
        body: {
            student_id: "M-1",
            new_room_no: "A101",
            new_bed: "2"
        },
        wardenAllowedGender: "Male",
        warden: {
            employee_id: "WRD-101",
            full_name: "Warden One"
        }
    });

    assert.equal(availableBed.statusCode, 200);
    assert.equal(availableBed.body.newRoom, "A101");
    assert.equal(availableBed.body.newBed, "2");

    const savedStudents = await csvService.readCSV(
        fixtureFiles["students.csv"]
    );

    assert.equal(
        savedStudents.find(student => student.roll_no === "M-1").room_no,
        "A101"
    );

    assert.equal(
        savedStudents.find(student => student.roll_no === "M-1").bed,
        "2"
    );

    const savedRegistrations = await csvService.readCSV(
        fixtureFiles["registrations.csv"]
    );

    assert.equal(
        savedRegistrations.find(student => student.roll_no === "M-1").bed,
        "2"
    );

    const transfers = await csvService.readCSV(
        fixtureFiles["room_transfers.csv"]
    );

    assert.equal(transfers.length, 1);
    assert.equal(transfers[0].new_room, "A101");

    assert.equal(
        Object.prototype.hasOwnProperty.call(transfers[0], "new_bed"),
        false
    );
});
