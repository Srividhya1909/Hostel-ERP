const assert = require("node:assert/strict");
const { test } = require("node:test");
const { buildLateEntryAlerts } = require("../controllers/wardenLateEntryController");

function makeLateEntryFixture({
    outDate = "2026-06-15",
    outTime = "18:00",
    returnTime = "21:30",
    createdAt = new Date(2026, 5, 15, 18, 0).toISOString(),
    status = "OUT",
    inTime = "",
    gatekeeperInId = ""
} = {}) {
    return {
        outpasses: [{
            id: "OP-1",
            student_id: "ST-1",
            name: "Student One",
            roll_no: "R-1",
            out_date: outDate,
            return_time: returnTime,
            status: "Approved"
        }],
        movements: [{
            movement_id: "M-1",
            student_id: "ST-1",
            roll_no: "R-1",
            name: "Student One",
            room_no: "A101",
            request_id: "OP-1",
            request_type: "outpass",
            status,
            expected_return: returnTime,
            out_date: outDate,
            out_time: outTime,
            in_time: inTime,
            gatekeeper_in_id: gatekeeperInId,
            created_at: createdAt
        }],
        students: [{
            admission_no: "ST-1",
            roll_no: "R-1",
            full_name: "Student One",
            department: "Computer Science",
            room_no: "A101",
            status: "Approved"
        }],
        qrTokens: []
    };
}

test("alerts only after the approved expected return time has passed", () => {
    const fixture = makeLateEntryFixture();
    const atDeadline = new Date(2026, 5, 15, 21, 30);
    const afterDeadline = new Date(2026, 5, 15, 21, 30, 1);

    assert.equal(buildLateEntryAlerts({ ...fixture, now: atDeadline }).length, 0);
    const alerts = buildLateEntryAlerts({ ...fixture, now: afterDeadline });
    assert.equal(alerts.length, 1);
    assert.deepEqual(
        [
            alerts[0].studentName,
            alerts[0].rollNumber,
            alerts[0].department,
            alerts[0].roomNumber,
            alerts[0].status
        ],
        ["Student One", "R-1", "Computer Science", "A101", "Late Entry"]
    );
});

test("a verified entry scan before or at the deadline never creates an alert", () => {
    for (const [hour, minute] of [[21, 29], [21, 30]]) {
        const fixture = makeLateEntryFixture({
            status: "IN",
            inTime: `${hour}:${String(minute).padStart(2, "0")}`,
            gatekeeperInId: "GK-1"
        });

        assert.equal(
            buildLateEntryAlerts({
                ...fixture,
                now: new Date(2026, 5, 15, 22, 0)
            }).length,
            0
        );
    }
});

test("a late student disappears from the active list after the entry scan", () => {
    const fixture = makeLateEntryFixture();
    const now = new Date(2026, 5, 15, 22, 0);

    assert.equal(buildLateEntryAlerts({ ...fixture, now }).length, 1);
    fixture.movements[0].status = "IN";
    fixture.movements[0].in_time = "22:01";
    fixture.movements[0].gatekeeper_in_id = "GK-1";

    assert.equal(buildLateEntryAlerts({ ...fixture, now }).length, 0);
});

test("a linked used return token clears a stale OUT movement", () => {
    const fixture = makeLateEntryFixture();
    fixture.qrTokens.push({
        token_id: "RTN-M-1",
        request_type: "outpass",
        movement_id: "M-1",
        status: "USED",
        used_at: "2026-06-15T16:31:00.000Z"
    });

    assert.equal(
        buildLateEntryAlerts({
            ...fixture,
            now: new Date(2026, 5, 15, 22, 0)
        }).length,
        0
    );
});

test("a used exit token does not clear a late alert without a return scan", () => {
    const fixture = makeLateEntryFixture();
    fixture.qrTokens.push({
        token_id: "EXT-1",
        request_type: "outpass",
        movement_id: "M-1",
        status: "USED",
        used_at: "2026-06-15T16:31:00.000Z"
    });

    assert.equal(
        buildLateEntryAlerts({
            ...fixture,
            now: new Date(2026, 5, 15, 22, 0)
        }).length,
        1
    );
});

test("one poll returns every late student with the requested details", () => {
    const fixture = makeLateEntryFixture();
    const second = makeLateEntryFixture();
    second.outpasses[0].id = "OP-2";
    second.outpasses[0].student_id = "ST-2";
    second.outpasses[0].roll_no = "R-2";
    second.outpasses[0].name = "Student Two";
    second.movements[0].movement_id = "M-2";
    second.movements[0].request_id = "OP-2";
    second.movements[0].student_id = "ST-2";
    second.movements[0].roll_no = "R-2";
    second.movements[0].name = "Student Two";
    second.students[0].admission_no = "ST-2";
    second.students[0].roll_no = "R-2";
    second.students[0].full_name = "Student Two";

    const alerts = buildLateEntryAlerts({
        outpasses: fixture.outpasses.concat(second.outpasses),
        movements: fixture.movements.concat(second.movements),
        students: fixture.students.concat(second.students),
        qrTokens: fixture.qrTokens.concat(second.qrTokens),
        now: new Date(2026, 5, 15, 22, 0)
    });

    assert.deepEqual(alerts.map(alert => alert.movementId), ["M-1", "M-2"]);
});

test("cancelled, rejected, pending, and inactive outpasses are excluded", () => {
    const fixture = makeLateEntryFixture();
    const statuses = ["Cancelled", "Rejected", "Pending", "Inactive"];

    for (const status of statuses) {
        fixture.outpasses[0].status = status;
        assert.equal(
            buildLateEntryAlerts({
                ...fixture,
                now: new Date(2026, 5, 15, 22, 0)
            }).length,
            0
        );
    }
});

test("overnight deadlines roll into the next local calendar day", () => {
    const fixture = makeLateEntryFixture({
        outTime: "23:50",
        returnTime: "00:15",
        createdAt: new Date(2026, 5, 15, 23, 50).toISOString()
    });

    assert.equal(
        buildLateEntryAlerts({
            ...fixture,
            now: new Date(2026, 5, 15, 23, 59)
        }).length,
        0
    );
    assert.equal(
        buildLateEntryAlerts({
            ...fixture,
            now: new Date(2026, 5, 16, 0, 16)
        }).length,
        1
    );
});
