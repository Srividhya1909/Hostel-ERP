const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const csvService = require("../services/csvService");
const {
    roomHeaders,
    studentHeaders
} = require("../services/dbInit");

const originalReadCSV = csvService.readCSV;
const originalWriteCSV = csvService.writeCSV;
let fixtureFiles = null;

csvService.readCSV = filePath =>
    originalReadCSV(fixtureFiles?.[path.basename(filePath)] || filePath);
csvService.writeCSV = (filePath, headers, records) =>
    originalWriteCSV(fixtureFiles?.[path.basename(filePath)] || filePath, headers, records);

const {
    saveInfrastructureBlock,
    saveInfrastructureRoom
} = require("../controllers/adminManagementController");
const { getAllRooms } = require("../controllers/roomController");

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

function writeEmptyCsv(filePath, headers) {
    fs.writeFileSync(filePath, `${headers.map(header => header.id).join(",")}\n`);
}

async function invoke(handler, req) {
    const response = mockResponse();
    await handler(req, response);
    return response;
}

test("infrastructure classifies blocks, inherits room type, updates rooms on edits, and scopes wardens", async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "hostel-infrastructure-type-"));
    fixtureFiles = {
        "blocks.csv": path.join(directory, "blocks.csv"),
        "rooms.csv": path.join(directory, "rooms.csv"),
        "students.csv": path.join(directory, "students.csv"),
        "registrations.csv": path.join(directory, "registrations.csv"),
        "audit_logs.csv": path.join(directory, "audit_logs.csv")
    };
    t.after(() => {
        fixtureFiles = null;
        csvService.readCSV = originalReadCSV;
        csvService.writeCSV = originalWriteCSV;
        fs.rmSync(directory, { recursive: true, force: true });
    });

    const blockHeaders = ["block_id", "identifier", "name", "hostel_type", "description", "status"]
        .map(id => ({ id, title: id }));
    writeEmptyCsv(fixtureFiles["blocks.csv"], blockHeaders);
    writeEmptyCsv(fixtureFiles["rooms.csv"], roomHeaders);
    await csvService.writeCSV(fixtureFiles["students.csv"], studentHeaders, [
        { roll_no: "M-1", full_name: "Male Student", gender: "Male", room_no: "M101", status: "Approved" },
        { roll_no: "F-1", full_name: "Female Student", gender: "Female", room_no: "F101", status: "Approved" }
    ]);
    writeEmptyCsv(fixtureFiles["registrations.csv"], studentHeaders);
    writeEmptyCsv(fixtureFiles["audit_logs.csv"], [
        "id", "admin_id", "action", "entity", "entity_id", "details", "created_at"
    ].map(id => ({ id, title: id })));

    const admin = { admin_id: "ADMIN-1" };
    const boysBlock = await invoke(saveInfrastructureBlock, {
        params: {},
        body: { identifier: "M1", name: "North House", hostel_type: "Boys Hostel", status: "Active" },
        admin
    });
    const girlsBlock = await invoke(saveInfrastructureBlock, {
        params: {},
        body: { identifier: "F1", name: "South House", hostel_type: "Girls Hostel", status: "Active" },
        admin
    });
    const additionalBoysBlock = await invoke(saveInfrastructureBlock, {
        params: {},
        body: { identifier: "C", name: "West House", hostel_type: "Boys Hostel", status: "Active" },
        admin
    });
    const additionalGirlsBlock = await invoke(saveInfrastructureBlock, {
        params: {},
        body: { identifier: "D", name: "East House", hostel_type: "Girls Hostel", status: "Active" },
        admin
    });
    assert.equal(boysBlock.statusCode, 200);
    assert.equal(girlsBlock.statusCode, 200);
    assert.equal(additionalBoysBlock.statusCode, 200);
    assert.equal(additionalGirlsBlock.statusCode, 200);
    assert.equal(boysBlock.body.item.hostel_type, "Boys Hostel");
    assert.equal(girlsBlock.body.item.hostel_type, "Girls Hostel");

    const invalidBlock = await invoke(saveInfrastructureBlock, {
        params: {},
        body: { identifier: "X1", name: "Unclassified", status: "Active" },
        admin
    });
    assert.equal(invalidBlock.statusCode, 400);

    for (const [roomId, block] of [["M101", "M1"], ["F101", "F1"]]) {
        const response = await invoke(saveInfrastructureRoom, {
            params: {},
            body: { room_id: roomId, block, floor: "1", capacity: "4" },
            admin
        });
        assert.equal(response.statusCode, 200);
        assert.equal(
            response.body.item.hostel_type,
            block === "M1" ? "Boys Hostel" : "Girls Hostel"
        );
    }

    const assignedStudents = await originalReadCSV(fixtureFiles["students.csv"]);
    await csvService.writeCSV(fixtureFiles["students.csv"], studentHeaders, assignedStudents);
    for (const [roomId, block] of [["M101", "M1"], ["F101", "F1"]]) {
        const response = await invoke(saveInfrastructureRoom, {
            params: { id: roomId },
            body: { room_id: roomId, block, floor: "1", capacity: "4" },
            admin
        });
        assert.equal(response.statusCode, 200);
    }

    let rooms = await originalReadCSV(fixtureFiles["rooms.csv"]);
    assert.deepEqual(rooms.map(room => [room.room_id, room.hostel_type, room.occupied]), [
        ["M101", "Boys Hostel", "1"],
        ["F101", "Girls Hostel", "1"]
    ]);

    const changedBlock = await invoke(saveInfrastructureBlock, {
        params: { id: boysBlock.body.item.block_id },
        body: { identifier: "M1", name: "North House", hostel_type: "Girls Hostel", status: "Active" },
        admin
    });
    assert.equal(changedBlock.statusCode, 200);
    rooms = await originalReadCSV(fixtureFiles["rooms.csv"]);
    assert.deepEqual(rooms.map(room => [room.room_id, room.hostel_type, room.occupied]), [
        ["M101", "Girls Hostel", "1"],
        ["F101", "Girls Hostel", "1"]
    ]);

    const maleRooms = await invoke(getAllRooms, {
        query: {},
        wardenAllowedGender: "Male"
    });
    const femaleRooms = await invoke(getAllRooms, {
        query: {},
        wardenAllowedGender: "Female"
    });
    assert.deepEqual(maleRooms.body.rooms, []);
    assert.deepEqual(femaleRooms.body.rooms.map(room => room.room_id), ["M101", "F101"]);
    assert.deepEqual(femaleRooms.body.rooms.map(room => room.occupied), [1, 1]);
    assert.deepEqual(
        maleRooms.body.blocks.map(block => block.identifier).sort(),
        ["C"]
    );
    assert.deepEqual(
        femaleRooms.body.blocks.map(block => block.identifier).sort(),
        ["D", "F1", "M1"]
    );
});
