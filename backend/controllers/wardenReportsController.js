const path = require("path");
const PDFDocument = require("pdfkit");
const { readCSV } = require("../services/csvService");

const DB = path.join(__dirname, "../database");
const FILES = {
    students: path.join(DB, "students.csv"),
    outpasses: path.join(DB, "outpass_requests.csv"),
    leaves: path.join(DB, "leave_requests.csv"),
    vacatedHistory: path.join(DB, "vacated_students.csv"),
    roomTransfers: path.join(DB, "room_transfers.csv"),
    rooms: path.join(DB, "rooms.csv"),
    blocks: path.join(DB, "blocks.csv"),
    audit: path.join(DB, "audit_logs.csv")
};

const REPORTS = {
    students: {
        title: "Total Students Report",
        dateField: "approved_date",
        columns: [
            { key: "studentName", label: "Student Name" },
            { key: "rollNumber", label: "Roll Number" },
            { key: "department", label: "Department" },
            { key: "year", label: "Year" },
            { key: "roomNumber", label: "Room Number" },
            { key: "approvedBy", label: "Approved By" },
            { key: "allocatedDate", label: "Allocated Date" }
        ],
        widths: [1.35, 1, 1.15, 0.6, 0.85, 1.15, 1]
    },
    outpasses: {
        title: "Approved Outpass Report",
        dateField: "updated_at",
        columns: [
            { key: "studentName", label: "Student Name" },
            { key: "rollNumber", label: "Roll Number" },
            { key: "department", label: "Department" },
            { key: "outpassDate", label: "Outpass Date" },
            { key: "outTime", label: "Out Time" },
            { key: "expectedReturnTime", label: "Expected Return" },
            { key: "purpose", label: "Purpose" },
            { key: "status", label: "Status" },
            { key: "approvedDate", label: "Approved Date" }
        ],
        widths: [1.1, 0.9, 0.95, 0.95, 0.75, 1.05, 1.8, 0.65, 1.05]
    },
    leaves: {
        title: "Approved Leave Report",
        dateField: "updated_at",
        columns: [
            { key: "studentName", label: "Student Name" },
            { key: "rollNumber", label: "Roll Number" },
            { key: "department", label: "Department" },
            { key: "leaveFromDate", label: "Leave From" },
            { key: "leaveToDate", label: "Leave To" },
            { key: "reason", label: "Leave Reason" },
            { key: "status", label: "Status" },
            { key: "approvedDate", label: "Approved Date" }
        ],
        widths: [1.1, 0.9, 0.95, 0.95, 0.95, 2, 0.65, 1.05]
    },
    "vacated-history": {
        title: "Vacated History Report",
        dateField: "vacated_at",
        columns: [
            { key: "studentName", label: "Student Name" },
            { key: "studentId", label: "Student ID" },
            { key: "previousBlock", label: "Previous Block" },
            { key: "previousRoom", label: "Previous Room Number" },
            { key: "vacatedAt", label: "Vacating Date" },
            { key: "reason", label: "Vacating Reason" },
            { key: "wardenId", label: "Warden ID" },
            { key: "wardenName", label: "Warden Name" }
        ],
        widths: [1.15, 0.9, 0.75, 1.05, 0.9, 1.7, 0.85, 1.1]
    },
    "room-transfer-history": {
        title: "Room Transfer History Report",
        dateField: "transferred_at",
        columns: [
            { key: "studentName", label: "Student Name" },
            { key: "rollNumber", label: "Roll Number" },
            { key: "previousRoom", label: "Previous Room" },
            { key: "newRoom", label: "New Room" },
            { key: "transferredAt", label: "Transfer Date" },
            { key: "reason", label: "Transfer Details" }
        ],
        widths: [1.2, 1, 1.1, 1.1, 1.25, 2]
    },
    "room-permanent-removal-history": {
        title: "Room Permanent Removal History Report",
        dateField: "created_at",
        columns: [
            { key: "roomNumber", label: "Room Number" },
            { key: "block", label: "Block" },
            { key: "removedAt", label: "Removal Date" },
            { key: "reason", label: "Recorded Details" },
            { key: "removedBy", label: "Recorded By" }
        ],
        widths: [1.1, 0.8, 1.25, 2.4, 1.2]
    }
};

function text(value) {
    return value === undefined || value === null ? "" : String(value).trim();
}

function normalizeDate(value) {
    const raw = text(value);
    if (!raw) return null;

    let match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
        const [, year, month, day] = match;
        const date = new Date(Number(year), Number(month) - 1, Number(day));
        if (date.getFullYear() === Number(year) && date.getMonth() === Number(month) - 1 && date.getDate() === Number(day)) {
            return `${year}-${month}-${day}`;
        }
        return null;
    }

    match = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (match) {
        const day = Number(match[1]);
        const month = Number(match[2]);
        const year = Number(match[3]);
        const date = new Date(year, month - 1, day);
        if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day) {
            return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        }
        return null;
    }

    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return null;
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}


function normalizeVacatedDate(value) {
    const raw = text(value);
    if (/^\d{4}-\d{2}-\d{2}T/i.test(raw)) {
        const date = new Date(raw);
        if (Number.isNaN(date.getTime())) return null;

        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        return `${year}-${month}-${day}`;
    }

    return normalizeDate(raw);
}


function formatDateDmy(value) {
    const date = normalizeVacatedDate(value);
    if (!date) return text(value);
    const [year, month, day] = date.split("-");
    return `${day}/${month}/${year}`;
}

function getDateRange(query) {
    const from = query.from ? normalizeDate(query.from) : "";
    const to = query.to ? normalizeDate(query.to) : "";
    if (query.from && !from) {
        const error = new Error("Invalid From Date.");
        error.statusCode = 400;
        throw error;
    }
    if (query.to && !to) {
        const error = new Error("Invalid To Date.");
        error.statusCode = 400;
        throw error;
    }
    if (from && to && from > to) {
        const error = new Error("From Date cannot be later than To Date.");
        error.statusCode = 400;
        throw error;
    }
    return { from, to };
}

function isInRange(value, range) {
    if (!range.from && !range.to) return true;
    const date = normalizeDate(value);
    if (!date) return false;
    return (!range.from || date >= range.from) && (!range.to || date <= range.to);
}

function buildStudentLookup(students) {
    const byId = new Map();
    for (const student of students) {
        for (const identifier of [student.admission_no, student.roll_no]) {
            const key = text(identifier).toLowerCase();
            if (key && !byId.has(key)) byId.set(key, student);
        }
    }
    return byId;
}
function getHostelTypeForGender(gender) {
    const value = text(gender).toLowerCase();

    if (value === "male") return "Boys Hostel";
    if (value === "female") return "Girls Hostel";

    return "";
}

function findReportStudent(record, studentById) {
    const identifiers = [
        record.student_id,
        record.admission_no,
        record.roll_no
    ];

    for (const identifier of identifiers) {
        const key = text(identifier).toLowerCase();

        if (key && studentById.has(key)) {
            return studentById.get(key);
        }
    }

    return null;
}

function isReportAllowedForWarden(
    record,
    type,
    studentById,
    allowedGender,
    hostelTypeByBlock,
    blockByRoom
) {
    // Main Warden: no gender restriction.
    if (!allowedGender) return true;

    const expectedHostelType = getHostelTypeForGender(allowedGender);

    // Do not expose records if the Warden's gender is invalid.
    if (!expectedHostelType) return false;

    if (type === "vacated-history") {
                const vacatedGender = text(
            record.gender || findReportStudent(record, studentById)?.gender
        ).toLowerCase();

        if (vacatedGender) {
            const hostelGender = vacatedGender === "other" ? "female" : vacatedGender;
            return hostelGender === text(allowedGender).toLowerCase();
        }
        const previousBlock = text(record.previous_block);
        const roomNumber = text(record.previous_room_no || record.room_no);
        let recordedHostelType = text(
            hostelTypeByBlock.get(previousBlock.toLowerCase())
        );

        if (!recordedHostelType && roomNumber) {
            const blockIdentifier = blockByRoom.get(roomNumber.toLowerCase()) || "";
            recordedHostelType = text(
                hostelTypeByBlock.get(blockIdentifier.toLowerCase())
            );
        }

        return recordedHostelType.toLowerCase() ===
            expectedHostelType.toLowerCase();
    }

    const student = findReportStudent(record, studentById);

    // Prefer the student's actual gender when available.
    const gender = text(
        record.gender || student?.gender
    ).toLowerCase();

    if (gender) {
        return gender === text(allowedGender).toLowerCase();
    }

    // Older history may lack a gender; resolve its saved block through infrastructure records.
    let blockIdentifier = "";
    if (type === "room-permanent-removal-history") {
        blockIdentifier = text(record.block);
    } else if (type === "room-transfer-history") {
        const previousRoom = text(record.previous_room || record.old_room);
        blockIdentifier = blockByRoom.get(previousRoom.toLowerCase()) || "";
    } else {
        const roomNumber = text(record.room_no || record.roomNumber);
        blockIdentifier = "";
        if (!blockIdentifier && roomNumber) {
            blockIdentifier = blockByRoom.get(roomNumber.toLowerCase()) || "";
        }
    }

    return text(hostelTypeByBlock.get(blockIdentifier.toLowerCase())).toLowerCase() ===
        expectedHostelType.toLowerCase();
}

function makeReportRow(type, record, studentById) {
    const matchedStudent = findReportStudent(record, studentById);
    const rollNumber = text(record.roll_no || matchedStudent?.roll_no || record.student_id);
    const department = text(record.department || matchedStudent?.department);

    if (type === "vacated-history") {
        return {
            studentName: text(record.full_name || matchedStudent?.full_name) || "—",
            studentId: text(record.roll_no || record.admission_no || matchedStudent?.roll_no || record.student_id) || "—",
            previousBlock: text(record.previous_block) || "—",
            previousRoom: text(record.previous_room_no || record.room_no) || "—",
            vacatedAt: formatDateDmy(record.vacated_at) || "—",
            reason: text(record.vacated_reason) || "—",
            wardenId: text(record.vacated_by_id) || "—",
            wardenName: text(record.vacated_by_name) || "—"
        };
    }
    if (type === "room-transfer-history") {
        return {
            studentName: text(record.student_name || record.name),
            rollNumber,
            previousRoom: text(record.previous_room || record.old_room),
            newRoom: text(record.new_room),
            transferredAt: text(record.transferred_at),
            reason: text(record.reason)
        };
    }
    if (type === "room-permanent-removal-history") {
        return {
            roomNumber: text(record.entity_id),
            block: text(record.block),
            removedAt: text(record.created_at),
            reason: text(record.details),
            removedBy: text(record.admin_id)
        };
    }
    if (type === "students") {
        return {
            studentName: text(record.full_name),
            rollNumber: text(record.roll_no || record.admission_no),
            department: text(record.department),
            year: text(record.year),
            roomNumber: text(record.room_no) || "Not Allocated",
            approvedBy: text(record.approved_by),
            allocatedDate: normalizeDate(record.approved_date) || text(record.approved_date)
        };
    }
    if (type === "outpasses") {
        return {
            studentName: text(record.name || matchedStudent?.full_name),
            rollNumber,
            department,
            outpassDate: normalizeDate(record.out_date) || text(record.out_date),
            outTime: text(record.out_time),
            expectedReturnTime: text(record.return_time),
            purpose: text(record.purpose),
            status: text(record.status),
            approvedDate: normalizeDate(record.updated_at) || text(record.updated_at)
        };
    }
    return {
        studentName: text(record.name || matchedStudent?.full_name),
        rollNumber,
        department,
        leaveFromDate: normalizeDate(record.from_date) || text(record.from_date),
        leaveToDate: normalizeDate(record.to_date) || text(record.to_date),
        reason: text(record.reason),
        status: text(record.status),
        approvedDate: normalizeDate(record.updated_at) || text(record.updated_at)
    };
}


async function buildWardenReport(type, query = {}, allowedGender = "") {
    const definition = REPORTS[type];

    if (!definition) {
        const error = new Error("Unknown Warden report type.");
        error.statusCode = 404;
        throw error;
    }

    const range = getDateRange(query);
    const students = await readCSV(FILES.students);

    let sourceRows = [];

    if (type === "students") {
        sourceRows = students;
    } else if (type === "vacated-history") {
        sourceRows = await readCSV(FILES.vacatedHistory);
    } else if (type === "room-transfer-history") {
        sourceRows = await readCSV(FILES.roomTransfers);
    } else if (type === "room-permanent-removal-history") {
        sourceRows = (await readCSV(FILES.audit)).filter(record =>
            text(record.action).toLowerCase() === "delete" &&
            text(record.entity).toLowerCase() === "rooms"
        );
    } else {
        sourceRows = await readCSV(FILES[type]);
    }

    const [blocks, rooms] = await Promise.all([
        readCSV(FILES.blocks),
        readCSV(FILES.rooms)
    ]);
    const hostelTypeByBlock = new Map();
    blocks.forEach(block => {
        const hostelType = text(block.hostel_type);
        for (const identifier of [block.identifier, block.block_id]) {
            const key = text(identifier).toLowerCase();
            if (key && hostelType) hostelTypeByBlock.set(key, hostelType);
        }
    });
    const blockByRoom = new Map(
        rooms.map(room => [
            text(room.room_id).toLowerCase(),
            text(room.block)
        ])
    );
    const studentById = buildStudentLookup(students);
sourceRows = sourceRows.filter(record =>
    isReportAllowedForWarden(
        record,
        type,
        studentById,
        allowedGender,
        hostelTypeByBlock,
        blockByRoom
    )
);
    const rows = sourceRows
        .filter(record => {
            if (type === "vacated-history") {
                // Keep every valid vacated student record.
                return Boolean(
                    text(record.full_name) &&
                    text(record.roll_no || record.admission_no) &&
                    text(record.vacated_at)
                );
            }

            if (type === "room-transfer-history") {
                return Boolean(text(record.transferred_at));
            }

            if (type === "room-permanent-removal-history") {
                return Boolean(text(record.entity_id) && text(record.created_at));
            }

            return text(record.status).toLowerCase() === "approved";
        })
        .filter(record => {
            if (type === "vacated-history") {
                return isInRange(
                    normalizeVacatedDate(record.vacated_at),
                    range
                );
            }

            return isInRange(record[definition.dateField], range);
        })
        .map(record => makeReportRow(type, record, studentById));

    return {
        type,
        title: definition.title,
        from: range.from,
        to: range.to,
        generatedAt: new Date().toISOString(),
        total: rows.length,
        columns: definition.columns,
        rows
    };
}


async function getWardenReport(req, res) {
    try {
        const report = await buildWardenReport(
    text(req.params.reportType).toLowerCase(),
    req.query,
    req.wardenAllowedGender || ""
);
        return res.status(200).json({ success: true, report });
    } catch (error) {
        if (!error.statusCode || error.statusCode >= 500) {
            console.error("Warden report error:", error);
        }
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.statusCode ? error.message : "Unable to generate Warden report."
        });
    }
}

function drawReportHeading(doc, report, continuation = false) {
    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    if (!continuation) {
        doc.font("Helvetica-Bold").fontSize(17).fillColor("#173A70")
            .text("Hostel Management System", { align: "center" });
        doc.moveDown(0.25).fontSize(13).text(report.title, { align: "center" });
        doc.moveDown(0.45).font("Helvetica").fontSize(8).fillColor("#263449");
        doc.text(`From Date: ${report.from || "All dates"}    To Date: ${report.to || "Present"}`);
        doc.text(`Generated At: ${new Date(report.generatedAt).toLocaleString("en-IN")}`);
        doc.text(`Total Records: ${report.total}`);
        doc.moveDown(0.6);
        return doc.y;
    }
    doc.font("Helvetica-Bold").fontSize(9).fillColor("#173A70")
        .text(`${report.title} | ${report.from || "All dates"} to ${report.to || "Present"}`, left, 24, { width });
    return 40;
}

function drawTableHeader(doc, report, widths, y) {
    const left = doc.page.margins.left;
    const tableWidth = doc.page.width - left - doc.page.margins.right;
    const rowHeight = 26;
    doc.rect(left, y, tableWidth, rowHeight).fill("#EAF1FF");
    doc.font("Helvetica-Bold").fontSize(7).fillColor("#173A70");
    let x = left;
    report.columns.forEach((column, index) => {
        const cellWidth = widths[index];
        doc.text(column.label, x + 4, y + 6, { width: cellWidth - 8, height: rowHeight - 8 });
        x += cellWidth;
    });
    doc.rect(left, y, tableWidth, rowHeight).strokeColor("#C9D6EA").stroke();
    return y + rowHeight;
}

async function downloadWardenReportPdf(req, res) {
    try {
        const report = await buildWardenReport(
    text(req.params.reportType).toLowerCase(),
    req.query,
    req.wardenAllowedGender || ""
);
        if (!report.total) {
            return res.status(404).json({
                success: false,
                message: "No records match the selected date range. No PDF was generated."
            });
        }

        const definition = REPORTS[report.type];
        const tableWidth = 842 - 2 * 32;
        const weightTotal = definition.widths.reduce((sum, weight) => sum + weight, 0);
        const widths = definition.widths.map(weight => tableWidth * weight / weightTotal);
        const filenameDate = new Date().toISOString().slice(0, 10);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="warden-${report.type}-report-${filenameDate}.pdf"`);

        const doc = new PDFDocument({
            size: "A4",
            layout: "landscape",
            margin: 32,
            bufferPages: true
        });
        doc.on("error", error => {
            console.error("Warden PDF generation error:", error);
            if (!res.headersSent) res.status(500).json({ success: false, message: "Unable to generate PDF report." });
            else res.destroy(error);
        });
        doc.pipe(res);

        let y = drawReportHeading(doc, report);
        y = drawTableHeader(doc, report, widths, y);
        const left = doc.page.margins.left;
        const bottom = doc.page.height - doc.page.margins.bottom - 34;
        report.rows.forEach((row, rowIndex) => {
            const values = report.columns.map(column => text(row[column.key]) || "—");
            doc.font("Helvetica").fontSize(7);
            const rowHeight = Math.max(24, ...values.map((value, index) =>
                doc.heightOfString(value, { width: widths[index] - 8, fontSize: 7, lineGap: 1 }) + 8
            ));

            if (y + rowHeight > bottom) {
                doc.addPage();
                y = drawReportHeading(doc, report, true);
                y = drawTableHeader(doc, report, widths, y);
            }

            if (rowIndex % 2 === 1) {
                doc.rect(left, y, tableWidth, rowHeight).fill("#F8FAFC");
            }
            let x = left;
            values.forEach((value, index) => {
                doc.font("Helvetica").fontSize(7).fillColor("#263449")
                    .text(value, x + 4, y + 4, {
                        width: widths[index] - 8,
                        height: rowHeight - 8,
                        lineGap: 1
                    });
                x += widths[index];
            });
            doc.moveTo(left, y + rowHeight).lineTo(left + tableWidth, y + rowHeight)
                .strokeColor("#E2E8F0").stroke();
            y += rowHeight;
        });

        const pageRange = doc.bufferedPageRange();
        for (let index = 0; index < pageRange.count; index += 1) {
            doc.switchToPage(pageRange.start + index);
            doc.font("Helvetica").fontSize(8).fillColor("#64748B")
                .text(`Page ${index + 1} of ${pageRange.count}`, 32, doc.page.height - 24, {
                    width: doc.page.width - 64,
                    align: "right"
                });
        }
        doc.end();
        return undefined;
    } catch (error) {
        if (!error.statusCode || error.statusCode >= 500) {
            console.error("Warden PDF report error:", error);
        }
        if (!res.headersSent) {
            return res.status(error.statusCode || 500).json({
                success: false,
                message: error.statusCode ? error.message : "Unable to generate PDF report."
            });
        }
        return res.destroy(error);
    }
}

module.exports = {
    buildWardenReport,
    getWardenReport,
    downloadWardenReportPdf
};
