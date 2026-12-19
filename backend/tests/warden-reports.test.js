const assert = require("node:assert/strict");
const { once } = require("node:events");
const { Writable } = require("node:stream");
const path = require("node:path");
const Module = require("node:module");
const { test } = require("node:test");

const controllerPath = path.join(__dirname, "../controllers/wardenReportsController.js");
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

test("all report queries use inclusive approval/allocation dates and approved statuses only", async () => {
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

    reportRows["outpass_requests.csv"] = [];
    const emptyResponse = new MockResponse();
    const emptyReport = await controller.downloadWardenReportPdf({
        params: { reportType: "outpasses" },
        query: { from: "2026-12-15", to: "2026-12-15" }
    }, emptyResponse);
    assert.equal(emptyReport.statusCode, 404);
    assert.match(emptyReport.body.message, /No records match/);
});
