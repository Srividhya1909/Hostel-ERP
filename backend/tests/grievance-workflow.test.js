const assert = require("node:assert/strict");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const grievanceControllerPath = path.join(__dirname, "../controllers/grievanceController.js");
const wardenGrievanceControllerPath = path.join(__dirname, "../controllers/wardenGrievanceController.js");
const notificationControllerPath = path.join(__dirname, "../controllers/notificationController.js");
const wardenSessionPath = path.join(__dirname, "../services/wardenSession.js");

const grievanceHeaders = [
    "grievance_id", "location_type", "location_details", "room_no", "block", "floor",
    "amenity", "issue_category", "description", "severity", "inspection_date",
    "submitted_by_name", "submitted_by_id", "submitted_at", "status"
];
const notificationHeaders = [
    "id", "type", "title", "text", "time", "read", "roll", "audience"
];
const grievanceFile = path.join(os.tmpdir(), "hostel-erp-tests", "grievances.csv");
const notificationFile = path.join(os.tmpdir(), "hostel-erp-tests", "notifications.csv");
const files = {
    "grievances.csv": [],
    "notifications.csv": [],
    "students.csv": [],
    "rooms.csv": [{ room_id: "A101", block: "A", floor: "1" }],
    "warden.csv": [{ employee_id: "WRD-101", full_name: "Warden One", status: "Active" }]
};

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function resetFiles() {
    files["grievances.csv"] = [];
    files["notifications.csv"] = [];
    files["students.csv"] = [];
    files["rooms.csv"] = [{ room_id: "A101", block: "A", floor: "1" }];
    files["warden.csv"] = [{ employee_id: "WRD-101", full_name: "Warden One", status: "Active" }];
}

const csvServiceMock = {
    readCSV: async filePath => clone(files[path.basename(filePath)] || []),
    appendCSV: async (filePath, _headers, record) => {
        files[path.basename(filePath)].push(clone(record));
    },
    writeCSV: async (filePath, _headers, rows) => {
        files[path.basename(filePath)] = clone(rows);
    }
};

function loadController(controllerPath) {
    const originalLoad = Module._load;
    const controllerPaths = new Set([
        grievanceControllerPath,
        wardenGrievanceControllerPath,
        notificationControllerPath
    ]);

    Module._load = function (request, parent, isMain) {
        if (parent && controllerPaths.has(parent.filename)) {
            if (request === "../services/csvService") return csvServiceMock;
            if (request === "../services/dbInit") {
                return {
                    GRIEVANCES_CSV: grievanceFile,
                    grievanceHeaders,
                    NOTIFICATIONS_CSV: notificationFile,
                    notificationHeaders
                };
            }
            if (
                parent.filename === notificationControllerPath &&
                request === "./leaveController"
            ) {
                return {
                    hasEarlyReturnNotificationForLeave: () => false,
                    isStudentOutOnOutpass: async () => false
                };
            }
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    delete require.cache[controllerPath];
    try {
        return require(controllerPath);
    } finally {
        Module._load = originalLoad;
    }
}

function createResponse() {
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

function makeGrievance(grievanceId, submitterId, status = "Pending") {
    return {
        grievance_id: grievanceId,
        location_type: "room",
        location_details: "Block A - Room A101",
        room_no: "A101",
        block: "A",
        floor: "1",
        amenity: "Tap",
        issue_category: "Plumbing",
        description: "Tap is leaking.",
        severity: "Medium",
        inspection_date: "2026-12-18",
        submitted_by_name: submitterId,
        submitted_by_id: submitterId,
        submitted_at: "2026-12-18T10:00:00.000Z",
        status
    };
}

test("Student grievance history is limited to the Student and reflects updated statuses", async () => {
    resetFiles();
    files["students.csv"] = [
        {
            roll_no: "STU-1",
            email: "student-one@example.test",
            status: "Approved"
        },
        {
            roll_no: "STU-2",
            email: "student-two@example.test",
            status: "Approved"
        }
    ];
    const olderGrievance = makeGrievance("GRV-STU-1-OLD", "STU-1");
    olderGrievance.submitted_at = "2026-12-18T10:00:00.000Z";
    const latestGrievance = makeGrievance("GRV-STU-1-NEW", "STU-1");
    latestGrievance.submitted_at = "2026-12-19T10:00:00.000Z";
    files["grievances.csv"] = [
        olderGrievance,
        latestGrievance,
        makeGrievance("GRV-STU-2", "STU-2"),
        makeGrievance("WGR-WARDEN-1", "WRD-101")
    ];

    const controller = loadController(grievanceControllerPath);
    const getHistory = async () => {
        const response = createResponse();
        await controller.getStudentGrievanceHistory({
            params: { login_id: "STU-1" }
        }, response);
        return response;
    };

    const initialHistory = await getHistory();
    assert.equal(initialHistory.statusCode, 200);
    assert.deepEqual(
        initialHistory.body.grievances.map(item => item.grievance_id),
        ["GRV-STU-1-NEW", "GRV-STU-1-OLD"]
    );
    assert.equal(initialHistory.body.grievances[0].status, "Pending");

    await controller.adminUpdateGrievanceStatus({
        params: { grievance_id: "GRV-STU-1-NEW" },
        body: { status: "In Progress" }
    }, createResponse());
    const updatedByAdmin = await getHistory();
    assert.equal(updatedByAdmin.body.grievances[0].status, "In Progress");

    await controller.updateGrievanceStatus({
        params: { grievance_id: "GRV-STU-1-NEW" },
        body: { status: "Resolved" }
    }, createResponse());
    const updatedByWarden = await getHistory();
    assert.equal(updatedByWarden.body.grievances[0].status, "Resolved");
});

test("Resolved grievances remain in history and cannot be changed by Wardens or Admin", async () => {
    resetFiles();
    files["students.csv"] = [{
        roll_no: "STU-1",
        email: "student-one@example.test",
        status: "Approved"
    }];
    files["grievances.csv"] = [
        makeGrievance("GRV-STU-1", "STU-1", "Resolved"),
        makeGrievance("WGR-WARDEN-1", "WRD-101", "Resolved")
    ];

    const controller = loadController(grievanceControllerPath);
    for (const grievanceId of ["GRV-STU-1", "WGR-WARDEN-1"]) {
        for (const status of ["Pending", "In Progress"]) {
            const response = createResponse();
            await controller.adminUpdateGrievanceStatus({
                params: { grievance_id: grievanceId },
                body: { status }
            }, response);
            assert.equal(response.statusCode, 409);
        }
    }

    for (const status of ["Pending", "In Progress"]) {
        const wardenResponse = createResponse();
        await controller.updateGrievanceStatus({
            params: { grievance_id: "GRV-STU-1" },
            body: { status }
        }, wardenResponse);
        assert.equal(wardenResponse.statusCode, 409);
    }

    assert.equal(files["notifications.csv"].length, 0);

    const studentHistory = createResponse();
    await controller.getStudentGrievanceHistory({
        params: { login_id: "STU-1" }
    }, studentHistory);
    assert.equal(studentHistory.body.grievances.length, 1);
    assert.equal(studentHistory.body.grievances[0].status, "Resolved");

    const adminHistory = createResponse();
    await controller.getAdminGrievances({}, adminHistory);
    assert.equal(adminHistory.body.grievances.length, 2);
    assert.ok(adminHistory.body.grievances.every(item => item.status === "Resolved"));
});

test("Warden submission is saved under authenticated identity and only appears in that Warden's history", async () => {
    resetFiles();
    files["grievances.csv"] = [
        makeGrievance("GRV-STUDENT-1", "STU-1"),
        makeGrievance("WGR-OTHER-1", "WRD-202")
    ];

    const controller = loadController(wardenGrievanceControllerPath);
    const response = createResponse();
    await controller.submitWardenGrievance({
        warden: { employee_id: "WRD-101", full_name: "Warden One" },
        body: {
            room_no: "A101",
            block: "A",
            floor: "1",
            amenity: "Tap",
            issue_category: "Plumbing",
            description: "A leak reported during inspection.",
            severity: "High",
            inspection_date: "2026-12-19",
            submitted_by_name: "Forged Name",
            submitted_by_id: "WRD-202"
        }
    }, response);

    assert.equal(response.statusCode, 201);
    assert.match(response.body.grievance.grievance_id, /^WGR-/);
    assert.equal(response.body.grievance.status, "Pending");
    assert.equal(response.body.grievance.submitted_by_id, "WRD-101");
    assert.equal(files["grievances.csv"].length, 3);

    const historyResponse = createResponse();
    await controller.getWardenGrievances({
        warden: { employee_id: "WRD-101" }
    }, historyResponse);
    assert.equal(historyResponse.statusCode, 200);
    assert.equal(historyResponse.body.grievances.length, 1);
    assert.equal(
        historyResponse.body.grievances[0].grievance_id,
        response.body.grievance.grievance_id
    );
});

test("Student and Warden grievance APIs separate records by generated grievance code", async () => {
    resetFiles();
    files["grievances.csv"] = [
        makeGrievance("GRV-STUDENT-1", "WRD-101"),
        makeGrievance("WGR-WARDEN-1", "STU-1")
    ];
    const controller = loadController(grievanceControllerPath);

    const studentHistory = createResponse();
    await controller.getGrievances({}, studentHistory);
    assert.deepEqual(
        studentHistory.body.grievances.map(row => row.grievance_id),
        ["GRV-STUDENT-1"]
    );

    const adminHistory = createResponse();
    await controller.getAdminGrievances({}, adminHistory);
    assert.equal(adminHistory.body.grievances.length, 2);

    const studentUpdate = createResponse();
    await controller.updateGrievanceStatus({
        params: { grievance_id: "WGR-WARDEN-1" },
        body: { status: "Resolved" }
    }, studentUpdate);
    assert.equal(studentUpdate.statusCode, 403);
    assert.equal(files["grievances.csv"][1].status, "Pending");
});

test("Admin status updates notify only the Warden and do not duplicate an unchanged status", async () => {
    resetFiles();
    files["grievances.csv"] = [
        makeGrievance("WGR-WARDEN-1", "WRD-101"),
        makeGrievance("WGR-WARDEN-2", "WRD-202"),
        makeGrievance("GRV-STUDENT-1", "STU-1")
    ];
    files["notifications.csv"] = [{
        id: "4",
        type: "grievance",
        title: "Existing Warden alert",
        text: "For another Warden.",
        time: "2026-12-18T09:00:00.000Z",
        read: "false",
        roll: "WRD-202",
        audience: "warden"
    }];
    const controller = loadController(grievanceControllerPath);

    const update = () => controller.adminUpdateGrievanceStatus({
        params: { grievance_id: "WGR-WARDEN-1" },
        body: { status: "In Progress" }
    }, createResponse());
    await Promise.all([update(), update()]);

    assert.equal(files["grievances.csv"][0].status, "In Progress");
    const wardenNotifications = files["notifications.csv"].filter(
        notification => notification.audience === "warden"
    );
    assert.equal(wardenNotifications.length, 2);
    const newNotification = wardenNotifications.find(
        notification => notification.roll === "WRD-101"
    );
    assert.equal(newNotification.title, "Grievance In Progress");
    assert.match(newNotification.text, /reviewed by the Admin and is now In Progress/);
    assert.match(newNotification.text, /Grievance ID: WGR-WARDEN-1/);
    assert.match(newNotification.text, /Grievance title: Plumbing - Tap/);

    const resolvedResponse = createResponse();
    await controller.adminUpdateGrievanceStatus({
        params: { grievance_id: "WGR-WARDEN-1" },
        body: { status: "Resolved" }
    }, resolvedResponse);
    assert.equal(resolvedResponse.statusCode, 200);

    const rollbackResponse = createResponse();
    await controller.adminUpdateGrievanceStatus({
        params: { grievance_id: "WGR-WARDEN-1" },
        body: { status: "Pending" }
    }, rollbackResponse);
    assert.equal(rollbackResponse.statusCode, 409);

    const statusNotifications = files["notifications.csv"].filter(
        notification => notification.roll === "WRD-101"
    );
    assert.deepEqual(
        statusNotifications.map(notification => notification.title),
        ["Grievance Resolved", "Grievance In Progress"]
    );
    assert.match(statusNotifications[0].text, /marked as Resolved by the Admin/);

    const studentResponse = createResponse();
    await controller.adminUpdateGrievanceStatus({
        params: { grievance_id: "GRV-STUDENT-1" },
        body: { status: "Resolved" }
    }, studentResponse);
    assert.equal(studentResponse.body.grievance.status, "Resolved");
    assert.equal(
        files["notifications.csv"].filter(
            notification => notification.audience === "student"
        ).length,
        1
    );
    assert.equal(
        files["notifications.csv"].filter(
            notification => notification.roll === "WRD-202"
        ).length,
        1
    );

    const storedAlerts = createResponse();
    await loadController(notificationControllerPath).getNotifications({
        query: { audience: "warden" },
        warden: { employee_id: "WRD-101" }
    }, storedAlerts);
    assert.equal(storedAlerts.statusCode, 200);
    assert.equal(
        storedAlerts.body.notifications.filter(notification => notification.roll === "WRD-101").length,
        2
    );
    assert.ok(
        storedAlerts.body.notifications
            .filter(notification => notification.roll === "WRD-101")
            .every(notification => notification.read === "false")
    );

    const wardenHistory = createResponse();
    await loadController(wardenGrievanceControllerPath).getWardenGrievances({
        warden: { employee_id: "WRD-101" }
    }, wardenHistory);
    assert.equal(wardenHistory.body.grievances[0].status, "Resolved");
});

test("Warden notification queries and read-all operations are recipient scoped", async () => {
    resetFiles();
    files["notifications.csv"] = [
        { id: "1", audience: "warden", roll: "WRD-101", read: "false", time: "2026-12-19T10:00:00Z" },
        { id: "2", audience: "warden", roll: "WRD-202", read: "false", time: "2026-12-19T09:00:00Z" },
        { id: "3", audience: "warden", roll: "", read: "false", time: "2026-12-19T08:00:00Z" },
        { id: "4", audience: "student", roll: "STU-1", read: "false", time: "2026-12-19T07:00:00Z" }
    ];
    const controller = loadController(notificationControllerPath);
    const listResponse = createResponse();
    await controller.getNotifications({
        query: { audience: "warden", roll: "WRD-202" },
        warden: { employee_id: "WRD-101" }
    }, listResponse);
    assert.deepEqual(
        listResponse.body.notifications.map(notification => notification.id).sort(),
        ["1", "3"]
    );

    const readResponse = createResponse();
    await controller.markAsRead({
        params: { id: "2" },
        warden: { employee_id: "WRD-101" }
    }, readResponse);
    assert.equal(readResponse.statusCode, 403);
    assert.equal(files["notifications.csv"][1].read, "false");

    const markAllResponse = createResponse();
    await controller.markAllAsRead({
        body: { audience: "warden", roll: "WRD-202" },
        warden: { employee_id: "WRD-101" }
    }, markAllResponse);
    assert.equal(files["notifications.csv"][0].read, "true");
    assert.equal(files["notifications.csv"][1].read, "false");
    assert.equal(files["notifications.csv"][2].read, "true");
    assert.equal(files["notifications.csv"][3].read, "false");

    const ownReadResponse = createResponse();
    await controller.markAsRead({
        params: { id: "1" },
        warden: { employee_id: "WRD-101" }
    }, ownReadResponse);
    assert.equal(ownReadResponse.statusCode, 200);
    assert.equal(files["notifications.csv"].length, 4);
    assert.equal(files["notifications.csv"][0].read, "true");

    files["notifications.csv"].push({
        id: "5",
        audience: "warden",
        roll: "WRD-101",
        title: "Student Late Return Alert",
        text: "Roll Number: STU-1\nMovement ID: MOV-1",
        read: "false",
        time: "2026-12-19T11:00:00Z"
    });
    const lateEntryReadResponse = createResponse();
    await controller.markAsRead({
        params: { id: "5" },
        warden: { employee_id: "WRD-101" }
    }, lateEntryReadResponse);
    assert.equal(lateEntryReadResponse.statusCode, 200);
    assert.equal(files["notifications.csv"][4].read, "true");

    const acknowledgedHistory = createResponse();
    await controller.getNotifications({
        query: { audience: "warden" },
        warden: { employee_id: "WRD-101" }
    }, acknowledgedHistory);
    const savedLateEntry = acknowledgedHistory.body.notifications.find(
        notification => notification.id === "5"
    );
    assert.ok(savedLateEntry);
    assert.equal(savedLateEntry.read, "true");
});

test("Warden session middleware resolves the submitting account from its signed token", async () => {
    resetFiles();
    const oldSecret = process.env.WARDEN_SESSION_SECRET;
    process.env.WARDEN_SESSION_SECRET = "test-only-session-secret-with-over-32-bytes";
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (parent && parent.filename === wardenSessionPath && request === "./csvService") {
            return csvServiceMock;
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    delete require.cache[wardenSessionPath];
    try {
        const { createWardenSessionToken, requireWarden } = require(wardenSessionPath);
        const req = {
            headers: {
                authorization: `Bearer ${createWardenSessionToken("WRD-101")}`
            }
        };
        const res = createResponse();
        let nextCalled = false;
        await requireWarden(req, res, () => { nextCalled = true; });

        assert.equal(nextCalled, true);
        assert.equal(req.warden.employee_id, "WRD-101");
    } finally {
        Module._load = originalLoad;
        delete require.cache[wardenSessionPath];
        if (oldSecret === undefined) delete process.env.WARDEN_SESSION_SECRET;
        else process.env.WARDEN_SESSION_SECRET = oldSecret;
    }
});
