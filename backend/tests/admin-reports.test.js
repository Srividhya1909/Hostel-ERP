const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const { test } = require("node:test");

const controllerPath = path.join(__dirname, "../controllers/adminReportsController.js");
const vacatedRecords = [
    {
        roll_no: "R-100",
        full_name: "Custom Reason Student",
        gender: "Female",
        previous_block: "B",
        previous_room_no: "B205",
        vacated_reason: "Student voluntarily discontinued hostel accommodation.",
        vacated_at: "2026-12-22T13:15:00.000Z",
        vacated_by_id: "W-101",
        vacated_by_name: "Warden One"
    },
    {
        roll_no: "",
        full_name: "",
        previous_room_no: "",
        vacated_reason: "",
        vacated_at: ""
    }
];

function loadController() {
    const originalLoad = Module._load;

    Module._load = function (request, parent, isMain) {
        if (parent && parent.filename === controllerPath && request === "../services/csvService") {
            return {
                readCSV: async filePath => {
                    assert.equal(path.basename(filePath), "vacated_students.csv");
                    return structuredClone(vacatedRecords);
                }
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

test("Admin vacated-history report reads the permanent history and preserves custom reasons", async () => {
    const { getReport } = loadController();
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

    await getReport({
        query: { category: "vacated-history" },
        admin: { admin_id: "ADMIN-1" }
    }, response);

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.success, true);
    assert.deepEqual(response.body.report.columns, [
        "Student Name",
        "Student ID",
        "Previous Block",
        "Previous Room Number",
        "Vacating Date",
        "Vacating Reason",
        "Warden ID",
        "Warden Name"
    ]);
    assert.deepEqual(response.body.report.rows, [{
        "Student Name": "Custom Reason Student",
        "Student ID": "R-100",
        "Previous Block": "B",
        "Previous Room Number": "B205",
        "Vacating Date": "22/12/2026",
        "Vacating Reason": "Student voluntarily discontinued hostel accommodation.",
        "Warden ID": "W-101",
        "Warden Name": "Warden One"
    }]);
});
