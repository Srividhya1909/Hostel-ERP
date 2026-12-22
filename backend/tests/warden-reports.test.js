
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { Writable } = require("node:stream");
const path = require("node:path");
const Module = require("node:module");
const { test } = require("node:test");

const controllerPath = path.join(__dirname, "../controllers/wardenReportsController.js");
const reportYear = new Date().getFullYear();

const reportRows = {
    "students.csv": [
        { admission_no: "ADM-1", roll_no: "R-1", full_name: "Approved One", department: "Engineering", year: "2", room_no: "A101", status: "Approved", approved_by: "Warden", approved_date: "15/12/2026" },
        { admission_no: "ADM-2", roll_no: "R-2", full_name: "Approved Two", department: "Science", year: "3", room_no: "B102", status: "approved", approved_by: "Warden", approved_date: "16/12/2026" },
        { admission_no: "ADM-3", roll_no: "R-3", full_name: "Pending Student", department: "Arts", year: "1", status: "Pending", approved_date: "15/12/2026" },
        { admission_no: "ADM-4", roll_no: "R-4", full_name: "Approved Without Date", department: "Commerce", year: "4", status: "Approved", approved_by: "Warden", approved_date: "" }
    ],

    "outpass_requests.csv": [
        { id: "O-1", student_id: "ADM-1", name: "Approved One", roll_no: "R-1", out_date: "2026-12-16", out_time: "09:00", return_time: "17:00", purpose: "Appointment", status: "Approved", updated_at: "2026-12-15T00:00:00.000Z" },
        { id: "O-2", student_id: "ADM-2", name: "Approved Two", roll_no: "R-2", out_date: "2026-12-16", out_time: "10:00", return_time: "18:00", purpose: "Visit", status: "approved", updated_at: "2026-12-16T23:59:59.999Z" },
        { id: "O-3", student_id: "ADM-1", name: "Approved One", roll_no: "R-1", status: "Pending", updated_at: "2026-12-15T12:00:00.000Z" },
        { id: "O-4", student_id: "ADM-2", name: "Approved Two", roll_no: "R-2", status: "Rejected", updated_at: "2026-12-15T12:00:00.000Z" },
        { id: "O-5", student_id: "ADM-1", name: "Approved One", roll_no: "R-1", status: "Approved", updated_at: "2026-12-14T12:00:00.000Z" }
    ],

    "leave_requests.csv": [
        { id: "L-1", student_id: "ADM-1", name: "Approved One", roll_no: "R-1", from_date: "2026-12-18", to_date: "2026-12-19", reason: "Family visit", status: "Approved", updated_at: "2026-12-15T12:00:00.000Z" },
        { id: "L-2", student_id: "ADM-2", name: "Approved Two", roll_no: "R-2", from_date: "2026-12-20", to_date: "2026-12-21", reason: "Medical visit", status: "Approved", updated_at: "2026-12-16T12:00:00.000Z" },
        { id: "L-3", student_id: "ADM-1", name: "Approved One", roll_no: "R-1", status: "Pending", updated_at: "2026-12-15T12:00:00.000Z" },
        { id: "L-4", student_id: "ADM-2", name: "Approved Two", roll_no: "R-2", status: "Rejected", updated_at: "2026-12-15T12:00:00.000Z" }
    ],

    "vacated_students.csv": [
        {
            roll_no: "R-1",
            full_name: "Vacated One",
            gender: "Male",
            previous_block: "A",
            previous_room_no: "A101",
            vacated_reason: "Student left hostel",
            vacated_at: `${reportYear}-12-15T12:00:00.000Z`,
            vacated_by_id: "W001",
            vacated_by_name: "Warden One"
        },
        {
            roll_no: "R-5",
            full_name: "Year Boundary",
            gender: "Male",
            previous_block: "A",
            previous_room_no: "A105",
            vacated_reason: "Completed Studies",
            vacated_at: new Date(reportYear, 0, 1, 0, 30).toISOString(),
            vacated_by_id: "W001",
            vacated_by_name: "Warden One"
        },
        {
            roll_no: "R-6",
            full_name: "Previous Year",
            gender: "Male",
            previous_block: "A",
            previous_room_no: "A106",
            vacated_reason: "Personal Reasons",
            vacated_at: `${reportYear - 1}-12-15T12:00:00.000Z`,
            vacated_by_id: "W001",
            vacated_by_name: "Warden One"
        },
        {
            roll_no: "R-7",
            full_name: "Custom Reason Student",
            gender: "Male",
            previous_block: "A",
            previous_room_no: "A107",
            vacated_reason: "Student voluntarily discontinued hostel accommodation.",
            vacated_at: `${reportYear}-12-17T12:00:00.000Z`,
            vacated_by_id: "W001",
            vacated_by_name: "Warden One"
        }
    ],

    "blocks.csv": [
        { block_id: "BLK-A", identifier: "A", name: "Block A", hostel_type: "Boys Hostel" },
        { block_id: "BLK-B", identifier: "B", name: "Block B", hostel_type: "Girls Hostel" }
    ],

    "rooms.csv": [
        { room_id: "A101", block: "A" },
        { room_id: "A105", block: "A" },
        { room_id: "A106", block: "A" },
        { room_id: "A107", block: "A" },
        { room_id: "B102", block: "B" },
        { room_id: "B201", block: "B" }
    ],

    "room_removals.csv": [
        { removal_id: "12", student_id: "ADM-1", roll_no: "R-1", student_name: "Vacated One", room_no: "A101", block: "A", reason: "Student left hostel", removed_by_name: "Warden One", removed_at: `${reportYear}-12-15T12:00:00.000Z`, status: "Cancelled" },
        { removal_id: "13", student_id: "ADM-2", roll_no: "R-2", student_name: "Vacated Two", room_no: "B102", block: "B", reason: "Account removed", removed_by_name: "Warden Two", removed_at: `${reportYear}-12-14T12:00:00.000Z`, status: "Account Removed" },
        { removal_id: "16", student_id: "ADM-5", roll_no: "R-5", student_name: "Year Boundary", room_no: "A105", block: "A", reason: "Student left hostel", removed_by_name: "Warden One", removed_at: new Date(reportYear, 0, 1, 0, 30).toISOString(), status: "Cancelled" },
        { removal_id: "14", student_id: "ADM-3", roll_no: "R-3", student_name: "Previous Year", room_no: "A103", block: "A", reason: "Student left hostel", removed_at: `${reportYear - 1}-12-15T12:00:00.000Z`, created_at: `${reportYear}-12-15T12:00:00.000Z`, status: "Cancelled" },
        { removal_id: "15", student_id: "ADM-4", roll_no: "R-4", student_name: "No Vacating Date", room_no: "A104", block: "A", reason: "Student left hostel", removed_at: "", created_at: `${reportYear}-12-15T12:00:00.000Z`, status: "Cancelled" },
        { removal_id: "", student_id: "", roll_no: "", student_name: "", room_no: "", block: "", reason: "", removed_by_name: "", removed_at: "", status: "" }
    ],

    "room_transfers.csv": [
        {
            transfer_id: "TRF-1",
            student_id: "ADM-1",
            roll_no: "R-1",
            student_name: "Approved One",
            previous_room: "A101",
            new_room: "B201",
            transferred_at: `${reportYear}-12-15T12:00:00.000Z`,
            reason: "Room change requested",
            transferred_by_id: "W001",
            transferred_by_name: "Warden One"
        }
    ]
};

function loadController() {
    const originalLoad = Module._load;

    Module._load = function (request, parent, isMain) {
        if (parent && parent.filename === controllerPath && request === "../services/csvService") {
            return {
                readCSV: async filePath => structuredClone(reportRows[path.basename(filePath)] || [])
            };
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

class MockResponse extends Writable {
    constructor() {
        super();
        this.chunks = [];
        this.headers = {};
        this.statusCode = 200;
        this.headersSent = false;
        this.body = null;
    }

    _write(chunk, encoding, callback) {
        this.headersSent = true;
        this.chunks.push(Buffer.from(chunk));
        callback();
    }

    setHeader(name, value) {
        this.headers[name.toLowerCase()] = value;
    }

    status(code) {
        this.statusCode = code;
        return this;
    }

    json(body) {
        this.body = body;
        this.end();
        return this;
    }
}

test("approved report filters and vacated-history dates return the correct records", async () => {
    const controller = loadController();
    const range = { from: "2026-12-15", to: "2026-12-16" };

    const students = await controller.buildWardenReport("students", range);
    assert.equal(students.title, "Total Students Report");
    assert.equal(students.total, 2);
    assert.deepEqual(students.rows.map(row => row.rollNumber), ["R-1", "R-2"]);
    assert.equal(students.rows[0].allocatedDate, "2026-12-15");
    assert.equal(students.rows[0].approvedBy, "Warden");

    const allStudents = await controller.buildWardenReport("students");
    assert.equal(allStudents.total, 3);

    const outpasses = await controller.buildWardenReport("outpasses", range);
    assert.equal(outpasses.total, 2);
    assert.deepEqual(outpasses.rows.map(row => row.rollNumber), ["R-1", "R-2"]);
    assert.equal(outpasses.rows[0].department, "Engineering");
    assert.ok(outpasses.rows.every(row => row.status.toLowerCase() === "approved"));

    const leaves = await controller.buildWardenReport("leaves", range);
    assert.equal(leaves.total, 2);
    assert.deepEqual(leaves.rows.map(row => row.rollNumber), ["R-1", "R-2"]);
    assert.equal(leaves.rows[1].department, "Science");
    assert.ok(leaves.rows.every(row => row.status.toLowerCase() === "approved"));

    const noMatches = await controller.buildWardenReport("outpasses", {
        from: "2026-12-17",
        to: "2026-12-17"
    });
    assert.equal(noMatches.total, 0);

    await assert.rejects(
        controller.buildWardenReport("students", { from: "2026-12-20", to: "2026-12-15" }),
        /From Date cannot be later/
    );

    const vacatedRange = {
        from: `${reportYear}-12-15`,
        to: `${reportYear}-12-16`
    };

    const vacated = await controller.buildWardenReport("vacated-history", vacatedRange);
    assert.equal(vacated.title, "Vacated History Report");
    assert.equal(vacated.total, 1);

    assert.deepEqual(vacated.columns.map(column => column.label), [
        "Student Name",
        "Student ID",
        "Previous Block",
        "Previous Room Number",
        "Vacating Date",
        "Vacating Reason",
        "Warden ID",
        "Warden Name"
    ]);

    assert.deepEqual(vacated.rows[0], {
        studentName: "Vacated One",
        studentId: "R-1",
        previousBlock: "A",
        previousRoom: "A101",
        vacatedAt: `15/12/${reportYear}`,
        reason: "Student left hostel",
        wardenId: "W001",
        wardenName: "Warden One"
    });

    const allVacated = await controller.buildWardenReport("vacated-history");
    assert.equal(allVacated.total, 4);
    const customReasonRecord = allVacated.rows.find(row => row.studentId === "R-7");
    assert.equal(
        customReasonRecord.reason,
        "Student voluntarily discontinued hostel accommodation."
    );

    const yearBoundary = await controller.buildWardenReport("vacated-history", {
        from: `${reportYear}-01-01`,
        to: `${reportYear}-01-01`
    });

    assert.equal(yearBoundary.total, 1);
    assert.equal(yearBoundary.rows[0].vacatedAt, `01/01/${reportYear}`);

    const genderRestricted = await controller.buildWardenReport(
        "vacated-history",
        {},
        "Male"
    );
    assert.equal(genderRestricted.total, 4);

    // ROOM TRANSFER HISTORY
    const transferHistory = await controller.buildWardenReport("room-transfer-history");

    assert.equal(transferHistory.title, "Room Transfer History Report");
    assert.equal(transferHistory.total, 1);

    assert.deepEqual(transferHistory.rows[0], {
        studentName: "Approved One",
        rollNumber: "R-1",
        previousRoom: "A101",
        newRoom: "B201",
        transferredAt: `${reportYear}-12-15T12:00:00.000Z`,
        reason: "Room change requested"
    });

    const transferResponse = new MockResponse();

    await controller.getWardenReport({
        params: { reportType: "room-transfer-history" },
        query: {}
    }, transferResponse);

    assert.equal(transferResponse.statusCode, 200);
    assert.equal(transferResponse.body.report.total, 1);

    // PERMANENT REMOVAL HISTORY
    const removalHistory = await controller.buildWardenReport("room-permanent-removal-history");

    assert.equal(removalHistory.title, "Room Permanent Removal History Report");
    assert.equal(removalHistory.total, 0);

    const removalResponse = new MockResponse();

    await controller.getWardenReport({
        params: { reportType: "room-permanent-removal-history" },
        query: {}
    }, removalResponse);

    assert.equal(removalResponse.statusCode, 200);
    assert.equal(removalResponse.body.report.total, 0);

    const removalPdfResponse = new MockResponse();

    await controller.downloadWardenReportPdf({
        params: { reportType: "room-permanent-removal-history" },
        query: {}
    }, removalPdfResponse);

    assert.equal(removalPdfResponse.statusCode, 404);
    assert.match(removalPdfResponse.body.message, /No records match/);
    assert.doesNotMatch(removalPdfResponse.body.message, /Unknown Warden report type/);
});

test("vacated history is scoped by saved block type and tolerates incomplete optional fields", async () => {
    const previousVacatedRows = reportRows["vacated_students.csv"];
    const previousBlocks = reportRows["blocks.csv"];
    const previousRooms = reportRows["rooms.csv"];
    reportRows["vacated_students.csv"] = [
        {
            roll_no: "R-C",
            full_name: "Boys Block Record",
            gender: "Female",
            previous_block: "C",
            previous_room_no: "C101",
            vacated_at: `${reportYear}-12-15T12:00:00.000Z`
        },
        {
            roll_no: "R-D",
            full_name: "Girls Block Record",
            gender: "Male",
            previous_block: "D",
            previous_room_no: "D101",
            vacated_at: `${reportYear}-12-16T12:00:00.000Z`
        },
        {
            admission_no: "ADM-C2",
            full_name: "Missing Block Record",
            previous_room_no: "C102",
            vacated_at: `15/12/${reportYear}`
        },
        {
            roll_no: "R-UNKNOWN",
            full_name: "Unclassified Record",
            gender: "Male",
            vacated_at: `${reportYear}-12-15T12:00:00.000Z`
        }
    ];
    reportRows["blocks.csv"] = [
        { block_id: "BLK-C", identifier: "C", hostel_type: "Boys Hostel" },
        { block_id: "BLK-D", identifier: "D", hostel_type: "Girls Hostel" }
    ];
    reportRows["rooms.csv"] = [
        { room_id: "C101", block: "C" },
        { room_id: "C102", block: "C" },
        { room_id: "D101", block: "D" }
    ];

    try {
        const controller = loadController();
        const range = {
            from: `${reportYear}-12-15`,
            to: `${reportYear}-12-15`
        };
        const boysReport = await controller.buildWardenReport(
            "vacated-history",
            range,
            "Male"
        );
        const girlsReport = await controller.buildWardenReport(
            "vacated-history",
            range,
            "Female"
        );

        assert.deepEqual(
            boysReport.rows.map(row => row.studentId),
            ["R-C", "ADM-C2"]
        );
        assert.equal(boysReport.rows[1].previousBlock, "—");
        assert.equal(boysReport.rows[1].vacatedAt, `15/12/${reportYear}`);
        assert.equal(girlsReport.total, 0);

        const girlsFullRange = await controller.buildWardenReport(
            "vacated-history",
            {},
            "Female"
        );
        assert.deepEqual(
            girlsFullRange.rows.map(row => row.studentId),
            ["R-D"]
        );

        const response = new MockResponse();
        await controller.getWardenReport({
            params: { reportType: "vacated-history" },
            query: { from: `${reportYear}-12-18`, to: `${reportYear}-12-18` },
            wardenAllowedGender: "Male"
        }, response);
        assert.equal(response.statusCode, 200);
        assert.equal(response.body.report.total, 0);
    } finally {
        reportRows["vacated_students.csv"] = previousVacatedRows;
        reportRows["blocks.csv"] = previousBlocks;
        reportRows["rooms.csv"] = previousRooms;
    }
});

test("PDF download contains a real multi-page PDF for filtered data and refuses empty reports", async () => {
    const controller = loadController();

    const manyStudents = Array.from({ length: 60 }, (_, index) => ({
        admission_no: `ADM-${index}`,
        roll_no: `R-${index}`,
        full_name: `PDF Student ${index}`,
        department: "Engineering",
        year: "2",
        room_no: "A101",
        status: "Approved",
        approved_by: "Warden",
        approved_date: "15/12/2026"
    }));

    reportRows["students.csv"] = manyStudents;

    const response = new MockResponse();
    const finished = once(response, "finish");

    await controller.downloadWardenReportPdf({
        params: { reportType: "students" },
        query: { from: "2026-12-15", to: "2026-12-15" }
    }, response);

    await finished;

    const pdf = Buffer.concat(response.chunks);

    assert.equal(response.headers["content-type"], "application/pdf");
    assert.match(pdf.subarray(0, 8).toString("ascii"), /^%PDF-/);
    assert.ok((pdf.toString("latin1").match(/\/Type \/Page\b/g) || []).length > 1);
    assert.match(response.headers["content-disposition"], /warden-students-report/);

    const vacatedResponse = new MockResponse();
    const vacatedFinished = once(vacatedResponse, "finish");

    await controller.downloadWardenReportPdf({
        params: { reportType: "vacated-history" },
        query: {}
    }, vacatedResponse);

    await vacatedFinished;

    const vacatedPdf = Buffer.concat(vacatedResponse.chunks);

    assert.equal(vacatedResponse.headers["content-type"], "application/pdf");
    assert.match(vacatedPdf.subarray(0, 8).toString("ascii"), /^%PDF-/);
    assert.match(vacatedResponse.headers["content-disposition"], /warden-vacated-history-report/);

    reportRows["outpass_requests.csv"] = [];

    const emptyResponse = new MockResponse();

    const emptyReport = await controller.downloadWardenReportPdf({
        params: { reportType: "outpasses" },
        query: { from: "2026-12-15", to: "2026-12-15" }
    }, emptyResponse);

    assert.equal(emptyReport.statusCode, 404);
    assert.match(emptyReport.body.message, /No records match/);
});
