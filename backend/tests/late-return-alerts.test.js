const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");

const {
    expireUnusedExitQrTokens,
    buildLateReturnAlerts,
    upsertDidNotExitAlerts,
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
            out_time: "10:00",
            return_time: expectedReturn,
            purpose: "Personal visit",
            token_no: "EXIT-OUT-1"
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

function makeLeaveFixture({
    status = "OUT",
    leaveStatus = "Approved"
} = {}) {
    const fixture = makeFixture({ status });
    fixture.outpasses = [];
    fixture.leaves = [{
        id: "LEAVE-1",
        student_id: "STU-1",
        roll_no: "STU-1",
        status: leaveStatus,
        from_date: outpassDate,
        to_date: outpassDate,
        reason: "Family visit",
        token_no: "EXIT-LEAVE-1"
    }];
    fixture.movements[0].request_id = "LEAVE-1";
    fixture.movements[0].request_type = "leave";
    fixture.movements[0].expected_return = outpassDate;
    return fixture;
}

test("alerts at the approved expected return time without a grace period", () => {
    const fixture = makeFixture();

    assert.deepEqual(
        getAlerts(fixture, new Date(expectedDeadline.getTime() - 1)),
        []
    );
    assert.deepEqual(
        getAlerts({ ...fixture, movements: [] }, expectedDeadline),
        []
    );
    const alerts = getAlerts(fixture, expectedDeadline);

    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].studentRoll, "STU-1");
    assert.match(alerts[0].alertText, /^The student has not returned to the hostel by the approved expected return time\./);
    assert.match(alerts[0].alertText, /Student Name: Test Student/);
    assert.match(alerts[0].alertText, /Gender: Male/);
    assert.match(alerts[0].alertText, /Department: Computer Science/);
    assert.match(alerts[0].alertText, /Year: 2/);
    assert.match(alerts[0].alertText, /Hostel: Boys Hostel/);
    assert.match(alerts[0].alertText, /Room Number: A-101/);
    assert.match(alerts[0].alertText, /Contact Number: 9876543210/);
    assert.match(alerts[0].alertText, /Approved Expected Return Time:/);
    assert.match(alerts[0].alertText, /Current Overdue Duration: 0 minute\(s\)/);
    assert.match(alerts[0].alertText, /Late-return status: Not Yet Returned/);
    assert.match(alerts[0].alertText, /Outpass Details: Personal visit/);
});

test("alerts for overdue Leave movement but not an unused exit QR", () => {
    const deadline = new Date("2025-01-16T00:00:00+05:30");
    const leaveFixture = makeLeaveFixture();
    const alerts = getAlerts(leaveFixture, deadline);

    assert.equal(alerts.length, 1);
    assert.match(alerts[0].alertText, /Leave ID: LEAVE-1/);
    assert.match(alerts[0].alertText, /Leave Details: Family visit/);
    assert.match(alerts[0].alertText, /Late-return status: Not Yet Returned/);

    assert.deepEqual(getAlerts({
        ...leaveFixture,
        movements: [],
        qrTokens: [{
            request_type: "leave",
            movement_id: "",
            status: "EXPIRED"
        }]
    }, deadline), []);
});

test("expires unused approved Leave and Outpass QR codes and prepares distinct alerts", () => {
    const outpass = makeFixture();
    outpass.movements = [];
    const leave = makeLeaveFixture();
    leave.movements = [];
    const qrTokens = [
        {
            token_id: "EXT-OUT-1",
            token: "EXIT-OUT-1",
            request_type: "outpass",
            request_id: "OUT-1",
            status: "ACTIVE",
            movement_id: ""
        },
        {
            token_id: "EXT-LEAVE-1",
            token: "EXIT-LEAVE-1",
            request_type: "leave",
            request_id: "LEAVE-1",
            status: "ACTIVE",
            movement_id: ""
        }
    ];

    const result = expireUnusedExitQrTokens({
        outpasses: outpass.outpasses,
        leaves: leave.leaves,
        movements: [],
        students: [...outpass.students, ...leave.students],
        qrTokens,
        now: new Date("2025-01-16T00:00:00+05:30")
    });

    assert.equal(result.changed, true);
    assert.equal(result.alerts.length, 2);
    assert.ok(result.alerts.every(alert =>
        alert.alertText.startsWith(
            "Student did not exit college at the approved time."
        )
    ));
    assert.match(result.alerts.find(alert =>
        alert.requestLabel === "Outpass"
    ).alertText, /Approved Out Time\/Date:/);
    assert.match(result.alerts.find(alert =>
        alert.requestLabel === "Leave"
    ).alertText, /Request Type: Leave/);
    assert.deepEqual(qrTokens.map(token => token.status), [
        "EXPIRED",
        "EXPIRED"
    ]);
    assert.ok(qrTokens.every(token => token.expires_at));

    const notifications = [];
    assert.equal(upsertDidNotExitAlerts(notifications, result.alerts), true);
    assert.equal(upsertDidNotExitAlerts(notifications, result.alerts), false);
    assert.equal(notifications.length, 2);
    assert.ok(notifications.every(notification =>
        notification.audience === "warden" &&
        notification.type === "alert"
    ));
});

test("Did Not Exit is not generated for a moved, returned, rejected, or not-yet-due request", () => {
    const atDeadline = new Date("2025-01-15T05:00:00.000Z");
    const fixture = makeFixture();
    const exitToken = {
        token_id: "EXT-OUT-1",
        token: "EXIT-OUT-1",
        request_type: "outpass",
        request_id: "OUT-1",
        movement_id: "MOV-1",
        status: "USED",
        used_at: "2025-01-15T04:30:00.000Z"
    };
    const moved = expireUnusedExitQrTokens({
        ...fixture,
        qrTokens: [exitToken],
        now: atDeadline
    });
    assert.equal(moved.alerts.length, 0);

    const returnedFixture = makeFixture({ status: "IN" });
    const returned = expireUnusedExitQrTokens({
        ...returnedFixture,
        qrTokens: [exitToken],
        now: atDeadline
    });
    assert.equal(returned.alerts.length, 0);

    const rejectedFixture = makeFixture({ outpassStatus: "Rejected" });
    const unusedToken = { ...exitToken, status: "ACTIVE", used_at: "" };
    const rejected = expireUnusedExitQrTokens({
        ...rejectedFixture,
        movements: [],
        qrTokens: [unusedToken],
        now: atDeadline
    });
    assert.equal(rejected.alerts.length, 0);
    assert.equal(unusedToken.status, "ACTIVE");

    const notDue = expireUnusedExitQrTokens({
        ...fixture,
        movements: [],
        qrTokens: [unusedToken],
        now: new Date(atDeadline.getTime() - 1)
    });
    assert.equal(notDue.alerts.length, 0);
    assert.equal(unusedToken.status, "ACTIVE");
});

test("the existing checker persists late-return and Did Not Exit alerts once", async () => {
    const oldDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const toDate = oldDate.toISOString().slice(0, 10);
    const files = new Map(Object.entries({
        "outpass_requests.csv": [{
            id: "OUT-NO-EXIT",
            student_id: "ADM-2",
            roll_no: "STU-2",
            name: "Outpass Student",
            out_date: toDate,
            out_time: "10:00",
            return_time: "11:00",
            purpose: "Personal visit",
            status: "Approved",
            token_no: "EXIT-OUT"
        }],
        "leave_requests.csv": [{
            id: "LEAVE-CHECK",
            student_id: "ADM-1",
            roll_no: "STU-1",
            name: "Test Student",
            to_date: toDate,
            reason: "Family function",
            status: "Approved"
        }, {
            id: "LEAVE-NO-EXIT",
            student_id: "ADM-3",
            roll_no: "STU-3",
            name: "Leave Student",
            from_date: toDate,
            to_date: toDate,
            reason: "Family visit",
            status: "Approved",
            token_no: "EXIT-LEAVE"
        }],
        "movements.csv": [{
            movement_id: "MOV-CHECK",
            request_id: "LEAVE-CHECK",
            request_type: "leave",
            student_id: "ADM-1",
            roll_no: "STU-1",
            status: "OUT",
            out_date: toDate,
            out_time: "10:00",
            created_at: new Date(oldDate.getTime() - 60 * 60 * 1000).toISOString()
        }],
        "students.csv": [{
            admission_no: "ADM-1",
            roll_no: "STU-1",
            full_name: "Test Student",
            gender: "Male",
            room_no: "A-101"
        }, {
            admission_no: "ADM-2",
            roll_no: "STU-2",
            full_name: "Outpass Student",
            gender: "Female",
            room_no: "B-101"
        }, {
            admission_no: "ADM-3",
            roll_no: "STU-3",
            full_name: "Leave Student",
            gender: "Male",
            room_no: "A-102"
        }],
        "qr_tokens.csv": [{
            token_id: "EXT-OUT-NO-EXIT",
            token: "EXIT-OUT",
            request_type: "outpass",
            request_id: "OUT-NO-EXIT",
            student_id: "ADM-2",
            roll_no: "STU-2",
            movement_id: "",
            status: "ACTIVE",
            expires_at: ""
        }, {
            token_id: "EXT-LEAVE-NO-EXIT",
            token: "EXIT-LEAVE",
            request_type: "leave",
            request_id: "LEAVE-NO-EXIT",
            student_id: "ADM-3",
            roll_no: "STU-3",
            movement_id: "",
            status: "ACTIVE",
            expires_at: ""
        }],
        "notifications.csv": []
    }));
    const controllerPath = require.resolve("../controllers/outpassController");
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (parent && parent.filename === controllerPath) {
            if (request === "../services/csvService") {
                return {
                    readCSV: async file =>
                        structuredClone(files.get(path.basename(file)) || []),
                    writeCSV: async (file, _headers, rows) =>
                        files.set(path.basename(file), structuredClone(rows))
                };
            }
            if (request === "../services/dbInit") {
                return {
                    outpassHeaders: [],
                    notificationHeaders: [],
                    qrTokenHeaders: []
                };
            }
            if (request === "../services/emailService") {
                return { sendOutpassApprovalEmail: async () => {} };
            }
            if (request === "../services/qrService") {
                return {
                    buildQrPayload: () => "",
                    generateQrDataUrl: async () => ""
                };
            }
            if (request === "../services/qrTokenStore") return {};
            if (request === "../middleware/wardenHostelAccess") {
                return { filterRowsByHostel: async (_req, rows) => rows };
            }
            if (request === "./leaveController") {
                return { isStudentOnActiveLeave: async () => false };
            }
        }
        return originalLoad.call(this, request, parent, isMain);
    };
    delete require.cache[controllerPath];
    const controller = require(controllerPath);
    delete require.cache[controllerPath];
    Module._load = originalLoad;

    await controller.checkLateOutpassAlerts();
    const firstNotifications = files.get("notifications.csv");
    const didNotExit = firstNotifications.filter(notification =>
        notification.title === "Student Did Not Exit Alert"
    );
    const lateReturn = firstNotifications.filter(notification =>
        notification.title === "Student Late Return Alert"
    );
    assert.equal(firstNotifications.length, 3);
    assert.equal(didNotExit.length, 2);
    assert.equal(lateReturn.length, 1);
    assert.ok(didNotExit.every(notification =>
        notification.audience === "warden" &&
        notification.type === "alert" &&
        /Student did not exit college at the approved time\./.test(notification.text)
    ));
    assert.deepEqual(
        files.get("qr_tokens.csv").map(token => token.status),
        ["EXPIRED", "EXPIRED"]
    );
    assert.match(
        lateReturn[0].text,
        /Late-return status: Not Yet Returned/
    );

    await controller.checkLateOutpassAlerts();
    assert.equal(files.get("notifications.csv").length, 3);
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
                token_id: "RTN-MOV-1",
                request_type: "outpass",
                status: "USED",
                used_at: "2025-01-15T05:02:00.000Z",
                movement_id: "MOV-1"
            }]
        }), graceDeadline),
        []
    );
});

test("a consumed exit QR is not mistaken for a successful IN movement", () => {
    const fixture = makeFixture({
        qrTokens: [{
            token_id: "EXT-OUT-1",
            request_type: "outpass",
            status: "USED",
            used_at: "2025-01-15T04:30:00.000Z",
            movement_id: "MOV-1"
        }]
    });

    assert.equal(getAlerts(fixture, expectedDeadline).length, 1);
});

test("alerts at overnight expected return time", () => {
    const fixture = makeFixture({
        expectedReturn: "00:15",
        createdAt: "2025-01-15T18:20:00.000Z"
    });
    const beforeDeadline = new Date("2025-01-15T18:44:59.999Z");
    const atDeadline = new Date("2025-01-15T18:45:00.000Z");

    assert.deepEqual(getAlerts(fixture, beforeDeadline), []);
    assert.equal(getAlerts(fixture, atDeadline).length, 1);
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
