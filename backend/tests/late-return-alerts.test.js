const test = require("node:test");
const assert = require("node:assert/strict");

const {
    buildLateReturnAlerts,
    upsertLateReturnAlerts
} = require("../controllers/outpassController");
const {
    notificationVisibleToWarden
} = require("../middleware/wardenHostelAccess");
const {
    markLateReturnAlertAsReturned
} = require("../controllers/gatekeeperController");

const outpassDate = "2025-01-15";
const expectedDeadline = new Date("2025-01-15T05:00:00.000Z");
const graceDeadline = new Date("2025-01-15T05:01:00.000Z");

function makeFixture({
    requestId = "OUT-1",
    rollNo = "STU-1",
    status = "OUT",
    outpassStatus = "Approved",
    expectedReturn = "10:30",
    createdAt = "2025-01-15T04:30:00.000Z",
    additionalMovements = [],
    qrTokens = []
} = {}) {
    return {
        outpasses: [{
            id: requestId,
            student_id: rollNo,
            roll_no: rollNo,
            status: outpassStatus,
            out_date: outpassDate,
            return_time: expectedReturn,
            purpose: "Personal visit"
        }],
        movements: [{
            movement_id: "MOV-1",
            request_id: requestId,
            request_type: "outpass",
            student_id: rollNo,
            roll_no: rollNo,
            room_no: "A-101",
            out_date: outpassDate,
            out_time: "10:00",
            expected_return: expectedReturn,
            created_at: createdAt,
            status,
            in_time: "",
            gatekeeper_in_id: ""
        }, ...additionalMovements],
        students: [{
            admission_no: rollNo,
            roll_no: rollNo,
            full_name: "Test Student",
            gender: "Male",
            department: "Computer Science",
            year: "2",
            room_no: "A-101",
            phone_no: "9876543210"
        }],
        qrTokens
    };
}

function getAlerts(fixture, now) {
    return buildLateReturnAlerts({ ...fixture, now });
}

test("does not alert before the 60-second grace period expires", () => {
    const fixture = makeFixture();

    for (const now of [
        new Date(expectedDeadline.getTime() - 1),
        expectedDeadline,
        new Date(graceDeadline.getTime() - 1)
    ]) {
        assert.deepEqual(getAlerts(fixture, now), []);
    }
});

test("alerts exactly when the one-minute grace period expires", () => {
    const alerts = getAlerts(makeFixture(), graceDeadline);

    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].studentRoll, "STU-1");
    assert.match(alerts[0].alertText, /^The student has not returned to the hostel within one minute after the expected return time\./);
    assert.match(alerts[0].alertText, /Student Name: Test Student/);
    assert.match(alerts[0].alertText, /Gender: Male/);
    assert.match(alerts[0].alertText, /Department: Computer Science/);
    assert.match(alerts[0].alertText, /Year: 2/);
    assert.match(alerts[0].alertText, /Hostel: Boys Hostel/);
    assert.match(alerts[0].alertText, /Room Number: A-101/);
    assert.match(alerts[0].alertText, /Contact Number: 9876543210/);
    assert.match(alerts[0].alertText, /Approved Expected Return Time:/);
    assert.match(alerts[0].alertText, /Current Overdue Duration: 1 minute\(s\)/);
    assert.match(alerts[0].alertText, /Late-return status: Not Yet Returned/);
    assert.match(alerts[0].alertText, /Outpass Details: Personal visit/);
});

test("does not alert for returned, rejected, or already-used return movements", () => {
    const returnedFixture = makeFixture({
        status: "IN",
        additionalMovements: [{
            movement_id: "MOV-2",
            request_id: "OUT-1",
            request_type: "outpass",
            student_id: "STU-1",
            roll_no: "STU-1",
            created_at: "2025-01-15T05:02:00.000Z",
            status: "IN",
            in_time: "10:32",
            gatekeeper_in_id: "GATE-1"
        }]
    });
    assert.deepEqual(getAlerts(returnedFixture, graceDeadline), []);

    assert.deepEqual(
        getAlerts(makeFixture({ outpassStatus: "Rejected" }), graceDeadline),
        []
    );

    assert.deepEqual(
        getAlerts(makeFixture({
            qrTokens: [{
                request_type: "outpass",
                status: "USED",
                used_at: "2025-01-15T05:02:00.000Z",
                movement_id: "MOV-1"
            }]
        }), graceDeadline),
        []
    );
});

test("handles expected return times that cross midnight", () => {
    const fixture = makeFixture({
        expectedReturn: "00:15",
        createdAt: "2025-01-15T18:20:00.000Z"
    });
    const beforeGraceExpiry = new Date("2025-01-15T18:45:59.999Z");
    const atGraceExpiry = new Date("2025-01-15T18:46:00.000Z");

    assert.deepEqual(getAlerts(fixture, beforeGraceExpiry), []);
    assert.equal(getAlerts(fixture, atGraceExpiry).length, 1);
});

test("creates separate alerts for multiple late students", () => {
    const first = makeFixture();
    const second = makeFixture({
        requestId: "OUT-2",
        rollNo: "STU-2"
    });
    second.students[0].admission_no = "STU-2";
    second.students[0].roll_no = "STU-2";

    const alerts = buildLateReturnAlerts({
        outpasses: [...first.outpasses, ...second.outpasses],
        movements: [...first.movements, ...second.movements],
        students: [...first.students, ...second.students],
        now: graceDeadline
    });

    assert.deepEqual(
        alerts.map(alert => alert.studentRoll).sort(),
        ["STU-1", "STU-2"]
    );
});

test("deduplicates persisted alerts and preserves acknowledgement", () => {
    const alerts = getAlerts(makeFixture(), graceDeadline);
    const notifications = [];

    assert.equal(
        upsertLateReturnAlerts(notifications, alerts, graceDeadline),
        true
    );
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].title, "Student Late Return Alert");

    notifications[0].read = "true";
    assert.equal(
        upsertLateReturnAlerts(notifications, alerts, graceDeadline),
        false
    );
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].read, "true");

    const sameOutpassDifferentMovement = {
        ...alerts[0],
        movementId: "MOV-2",
        alertText: alerts[0].alertText.replace(
            "Movement ID: MOV-1",
            "Movement ID: MOV-2"
        )
    };
    assert.equal(
        upsertLateReturnAlerts(
            notifications,
            [sameOutpassDifferentMovement],
            graceDeadline
        ),
        true
    );
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].read, "true");

    notifications[0].text = notifications[0].text.replace(
        "Late-return status: Not Yet Returned",
        "Late-return status: Returned Late"
    );
    assert.equal(
        upsertLateReturnAlerts(
            notifications,
            [sameOutpassDifferentMovement],
            graceDeadline
        ),
        false
    );
    assert.match(notifications[0].text, /Late-return status: Returned Late/);
    assert.equal(
        notificationVisibleToWarden(
            notifications[0],
            "WARDEN-1",
            new Set(["stu-1"])
        ),
        true
    );
});

test("Student In updates an overdue notification without clearing acknowledgement", () => {
    const notification = {
        title: "Student Late Return Alert",
        read: "true",
        text: [
            "The student has not returned to the hostel within one minute after the expected return time.",
            "Current Overdue Duration: 3 minute(s)",
            "Late-return status: Not Yet Returned",
            "Outpass ID: OUT-1"
        ].join("\n")
    };

    markLateReturnAlertAsReturned(
        notification,
        new Date("2025-01-15T05:04:00.000Z"),
        "4 minute(s)"
    );

    assert.equal(notification.read, "true");
    assert.match(notification.text, /Late-return status: Returned Late/);
    assert.match(notification.text, /Actual Return Time:/);
    assert.match(notification.text, /Final Delay Duration: 4 minute\(s\)/);
    assert.doesNotMatch(notification.text, /Not Yet Returned/);
    assert.doesNotMatch(notification.text, /Current Overdue Duration:/);
});
