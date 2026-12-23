const path = require("path");
const PDFDocument = require("pdfkit");
const { readCSV } = require("../services/csvService");

const DB = path.join(__dirname, "../database");
const FILES = {
  students: path.join(DB, "students.csv"),
  wardens: path.join(DB, "warden.csv"),
  gatekeepers: path.join(DB, "gatekeeper.csv"),
  rooms: path.join(DB, "rooms.csv"),
  leaves: path.join(DB, "leave_requests.csv"),
  outpasses: path.join(DB, "outpass_requests.csv"),
  movements: path.join(DB, "movements.csv"),
  audit: path.join(DB, "audit_logs.csv"),
  removals: path.join(DB, "room_removals.csv"),
  vacatedHistory: path.join(DB, "vacated_students.csv")
};

function text(value) {
  return value === undefined || value === null ? "" : String(value).trim();
}

function lower(value) {
  return text(value).toLowerCase();
}

function parseDate(value) {
  const raw = text(value);
  if (!raw) return null;
  let date = new Date(raw);
  if (!Number.isNaN(date.getTime())) return date;
  const match = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (match) {
    date = new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function startOfDay(date) {
  if (!date) return null;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function endOfDay(date) {
  if (!date) return null;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

function formatDate(value) {
  const date = parseDate(value);
  return date ? date.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : text(value);
}

function validateRange(req) {
  const from = parseDate(req.query.from);
  const to = parseDate(req.query.to);
  if (req.query.from && !from) return { error: "Invalid start date." };
  if (req.query.to && !to) return { error: "Invalid end date." };
  if (from && to && startOfDay(from) > endOfDay(to)) return { error: "Start date cannot be after end date." };
  return { from: startOfDay(from), to: endOfDay(to) };
}

function inRange(value, from, to) {
  if (!from && !to) return true;
  const date = parseDate(value);
  if (!date) return false;
  if (from && date < from) return false;
  if (to && date > to) return false;
  return true;
}

async function buildReport(category, query) {
  const status = lower(query.status || "all");
  const range = { from: startOfDay(parseDate(query.from)), to: endOfDay(parseDate(query.to)) };
  const filterStatus = (rowStatus) => status === "all" || lower(rowStatus) === status;

  if (category === "students") {
    const [students] = await Promise.all([readCSV(FILES.students)]);
    const studentFilter = lower(query.student_filter || "all");
    const rows = students
      .filter(row => studentFilter === "all"
        || (studentFilter === "active" && lower(row.status) === "approved")
        || (studentFilter === "inactive" && lower(row.status) === "inactive")
        || (studentFilter === "allocated" && text(row.room_no) && lower(row.room_no) !== "not allocated")
        || (studentFilter === "unallocated" && (!text(row.room_no) || lower(row.room_no) === "not allocated")))
      .filter(row => filterStatus(row.status || "Approved"))
      .filter(row => inRange(row.created_at || row.approved_date, range.from, range.to))
      .map(row => ({
        "Student Name": text(row.full_name),
        "Roll Number": text(row.roll_no || row.admission_no),
        Department: text(row.department),
        Year: text(row.year),
        "Room Number": text(row.room_no || "Not Allocated"),
        "Allocation Status": text(row.room_no) && lower(row.room_no) !== "not allocated" ? "Active" : "No Allocation",
        "Registration Date": formatDate(row.created_at),
        "Account Status": text(row.status)
      }));
    return { title: "Student Activity Report", columns: Object.keys(rows[0] || { "Student Name": "", "Roll Number": "", Department: "", Year: "", "Room Number": "", "Allocation Status": "", "Registration Date": "", "Account Status": "" }), rows };
  }

  if (category === "vacated-history") {
    const records = await readCSV(FILES.vacatedHistory);
    const rows = records
      .filter(row => text(row.full_name) && text(row.roll_no || row.admission_no) && text(row.vacated_at))
      .filter(row => inRange(row.vacated_at, range.from, range.to))
      .map(row => {
        const previousRoom = text(row.previous_room_no || row.room_no);
        const vacatedDate = parseDate(row.vacated_at);
        const previousBlock = text(row.previous_block) ||
          (previousRoom.toLowerCase() === "not allocated"
            ? ""
            : (previousRoom.match(/^([A-Z])/i) || [])[1] || "");
        return {
          "Student Name": text(row.full_name),
          "Student ID": text(row.roll_no || row.admission_no),
          "Previous Block": previousBlock,
          "Previous Room Number": previousRoom,
          "Vacating Date": vacatedDate
            ? `${String(vacatedDate.getDate()).padStart(2, "0")}/${String(vacatedDate.getMonth() + 1).padStart(2, "0")}/${vacatedDate.getFullYear()}`
            : text(row.vacated_at),
          "Vacating Reason": text(row.vacated_reason),
          "Warden ID": text(row.vacated_by_id),
          "Warden Name": text(row.vacated_by_name)
        };
      });
    const columns = [
      "Student Name", "Student ID", "Previous Block", "Previous Room Number",
      "Vacating Date", "Vacating Reason", "Warden ID", "Warden Name"
    ];
    return { title: "Permanent Vacating History Report", columns, rows };
  }

  if (category === "outpasses" || category === "leaves") {
    const file = category === "outpasses" ? FILES.outpasses : FILES.leaves;
    const rowsSource = await readCSV(file);
    const kind = category === "outpasses" ? "Outpass" : "Leave";
    const rows = rowsSource
      .filter(row => filterStatus(row.status))
      .filter(row => inRange(row.created_at || row.updated_at, range.from, range.to))
      .map(row => category === "outpasses" ? {
        "Student Name": text(row.name),
        "Roll Number": text(row.roll_no),
        Department: text(row.department),
        "Application Date": formatDate(row.created_at),
        "Outpass Date": formatDate(row.out_date),
        "Expected Exit": text(row.out_time),
        "Expected Return": text(row.return_time),
        Reason: text(row.purpose),
        Status: text(row.status),
        "Approved / Rejected By": text(row.approved_by),
        "Decision Date": formatDate(row.updated_at)
      } : {
        "Student Name": text(row.name),
        "Roll Number": text(row.roll_no),
        Department: text(row.department),
        "Application Date": formatDate(row.created_at),
        "Leave Start": formatDate(row.from_date),
        "Leave End": formatDate(row.to_date),
        Reason: text(row.reason),
        Status: text(row.status),
        "Approved / Rejected By": text(row.approved_by),
        "Decision Date": formatDate(row.updated_at),
        "Actual Return": text(row.actual_return)
      });
    return { title: `${kind} Activity Report`, columns: Object.keys(rows[0] || (category === "outpasses" ? { "Student Name": "", "Roll Number": "", Status: "" } : { "Student Name": "", "Roll Number": "", Status: "" })), rows };
  }

  if (category === "gatekeeper" || category === "movements") {
    const [movements, gatekeepers] = await Promise.all([readCSV(FILES.movements), readCSV(FILES.gatekeepers)]);
    const activityStatus = lower(query.activity_filter || "all");
    const rows = movements
      .filter(row => {
        if (activityStatus === "outside") return lower(row.status) === "out";
        if (activityStatus === "returned") return lower(row.status) === "in";
        if (activityStatus === "exit") return lower(row.status) === "out";
        if (activityStatus === "entry") return lower(row.status) === "in";
        return true;
      })
      .filter(row => inRange(row.created_at || row.out_date, range.from, range.to))
      .map(row => {
        const expected = text(row.expected_return);
        const gateOut = text(row.gatekeeper_out_name);
        const gateIn = text(row.gatekeeper_in_name);
        const gateName = gateIn || gateOut || "";
        let late = "No";
        if (lower(row.status) === "out" && expected) late = parseDate(expected) && parseDate(expected) < new Date() ? "Late" : "No";
        if (lower(row.status) === "in" && expected && text(row.in_time) && parseDate(`${text(row.out_date)} ${text(row.in_time)}`) > parseDate(expected)) late = "Late";
        return category === "gatekeeper" ? {
          "Student Name": text(row.name),
          "Roll Number": text(row.roll_no),
          "Student ID": text(row.student_id),
          "Room Number": text(row.room_no),
          "Gatekeeper Name": gateName,
          "Scan Date": formatDate(row.created_at),
          "Actual Exit": text(row.out_time),
          "Actual Entry": text(row.in_time),
          "Expected Return": text(row.expected_return),
          "Entry / Exit Status": text(row.status),
          "Late Return": late
        } : {
          "Student Name": text(row.name),
          "Roll Number": text(row.roll_no),
          "Room Number": text(row.room_no),
          "Gatekeeper Name": gateName,
          "Exit Date / Time": `${text(row.out_date)} ${text(row.out_time)}`.trim(),
          "Expected Return": text(row.expected_return),
          "Actual Return": text(row.in_time),
          "Late Return": late
        };
      });
    return { title: category === "gatekeeper" ? "Gatekeeper Activity Report" : "Student Entry and Exit Report", columns: Object.keys(rows[0] || (category === "gatekeeper" ? { "Student Name": "", "Roll Number": "", "Entry / Exit Status": "" } : { "Student Name": "", "Roll Number": "", "Exit Date / Time": "" })), rows, gatekeepers: gatekeepers.length };
  }

  if (category === "wardens") {
    const [wardens, leaves, outpasses, removals] = await Promise.all([
      readCSV(FILES.wardens), readCSV(FILES.leaves), readCSV(FILES.outpasses), readCSV(FILES.removals)
    ]);
    const wardenFilter = lower(query.warden_filter || "all");
    const rows = wardens
      .filter(row => wardenFilter === "all" || lower(row.status) === wardenFilter)
      .filter(row => inRange(row.created_at, range.from, range.to))
      .map(row => {
        const name = text(row.full_name);
        const id = text(row.employee_id);
        const decisions = outpasses.concat(leaves).filter(request => lower(request.approved_by) === lower(name));
        const approved = decisions.filter(request => lower(request.status) === "approved").length;
        const rejected = decisions.filter(request => lower(request.status) === "rejected").length;
        const removalsCount = removals.filter(record => text(record.removed_by_id) === id || lower(record.removed_by_name) === lower(name)).length;
        return {
          "Warden Name": name,
          "Warden ID": id,
          "Registered Email": text(row.email),
          "Assigned Block": text(row.department),
          "Account Status": text(row.status),
          "Registration Date": formatDate(row.created_at),
          "Applications Reviewed": decisions.length,
          Approved: approved,
          Rejected: rejected,
          "Room Removal Activities": removalsCount
        };
      });
    return { title: "Warden Management Report", columns: Object.keys(rows[0] || { "Warden Name": "", "Warden ID": "", "Account Status": "" }), rows };
  }

  if (category === "login-history") {
    const audit = await readCSV(FILES.audit);
    const role = lower(query.role_filter || "all");
    const loginStatus = lower(query.status || "all");
    const rows = audit
      .filter(row => role === "all" || role === "admin")
      .filter(row => loginStatus === "all" || lower(row.action) === loginStatus)
      .filter(row => inRange(row.created_at, range.from, range.to))
      .filter(row => ["login", "logout"].includes(lower(row.action)))
      .map(row => ({
        "User Name": text(row.admin_id),
        "User ID": text(row.admin_id),
        "User Role": "Admin",
        "Login Date / Time": formatDate(row.created_at),
        "Logout Date / Time": lower(row.action) === "logout" ? formatDate(row.created_at) : "",
        "Login Status": "Successful"
      }));
    return { title: "Admin and User Login History Report", columns: Object.keys(rows[0] || { "User Name": "", "User ID": "", "User Role": "", "Login Date / Time": "", "Logout Date / Time": "", "Login Status": "" }), rows };
  }

  if (category === "summary") {
    const [students, wardens, gatekeepers, rooms, leaves, outpasses, movements, removals] = await Promise.all([
      readCSV(FILES.students), readCSV(FILES.wardens), readCSV(FILES.gatekeepers), readCSV(FILES.rooms),
      readCSV(FILES.leaves), readCSV(FILES.outpasses), readCSV(FILES.movements), readCSV(FILES.removals)
    ]);
    const countStatus = (rows, value) => rows.filter(row => lower(row.status) === value).length;
    const lateMovement = movements.filter(row => lower(row.status) === "in" && text(row.expected_return) && text(row.in_time) && parseDate(row.expected_return) && parseDate(`${text(row.out_date)} ${text(row.in_time)}`) > parseDate(row.expected_return)).length;
    const summaryRows = [
      ["Total Registered Students", students.length],
      ["Total Active Students", countStatus(students, "approved")],
      ["Total Wardens", wardens.length],
      ["Total Gatekeepers", gatekeepers.length],
      ["Total Hostel Rooms", rooms.length],
      ["Total Allocated Rooms", rooms.filter(row => parseInt(row.occupied || "0", 10) > 0).length],
      ["Total Available Rooms", rooms.filter(row => lower(row.status) === "available").length],
      ["Total Outpass Applications", outpasses.length],
      ["Total Leave Applications", leaves.length],
      ["Total Approved Applications", countStatus(outpasses, "approved") + countStatus(leaves, "approved")],
      ["Total Rejected Applications", countStatus(outpasses, "rejected") + countStatus(leaves, "rejected")],
      ["Total Pending Applications", countStatus(outpasses, "pending") + countStatus(leaves, "pending")],
      ["Total Student Entry Records", movements.filter(row => lower(row.status) === "in").length],
      ["Total Student Exit Records", movements.filter(row => lower(row.status) === "out").length],
      ["Total Late Returns", lateMovement],
      ["Total Room Removal Records", removals.length]
    ].map(([Metric, Count]) => ({ Metric, Count }));
    return { title: "Complete Hostel Management Summary", columns: ["Metric", "Count"], rows: summaryRows };
  }

  throw new Error("Unsupported report category.");
}

async function getReport(req, res) {
  try {
    const category = lower(req.query.category || "students");
    const range = validateRange(req);
    if (range.error) return res.status(400).json({ success: false, message: range.error });
    const report = await buildReport(category, req.query);
    res.json({
      success: true,
      report: {
        category,
        title: report.title,
        generated_at: new Date().toISOString(),
        generated_by: req.admin?.full_name || req.admin?.admin_id || "Admin",
        filters: req.query,
        columns: report.columns,
        rows: report.rows
      }
    });
  } catch (error) {
    console.error("Admin report error:", error);
    res.status(400).json({ success: false, message: error.message || "Unable to generate report." });
  }
}

async function downloadReportPdf(req, res) {
  try {
    const category = lower(req.query.category || "students");
    const range = validateRange(req);
    if (range.error) return res.status(400).json({ success: false, message: range.error });
    const report = await buildReport(category, req.query);
    const columns = report.columns;
    const generatedAt = new Date();
    const fromText = text(req.query.from) || "All dates";
    const toText = text(req.query.to) || "Present";

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="hostelerp-${category}-report.pdf"`);
    const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 36, bufferPages: true });
    doc.pipe(res);
    doc.fontSize(18).text("Hostel Management System", { align: "center" });
    doc.moveDown(0.2).fontSize(14).text(report.title, { align: "center" });
    doc.moveDown(0.5).fontSize(9);
    doc.text(`Selected Date Range: ${fromText} to ${toText}`);
    doc.text(`Generated By: ${req.admin?.full_name || req.admin?.admin_id || "Admin"}`);
    doc.text(`Generated At: ${generatedAt.toLocaleString("en-IN")}`);
    doc.text(`Total Records: ${report.rows.length}`);
    doc.moveDown();

    const tableTop = doc.y;
    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const colCount = Math.max(columns.length, 1);
    const colWidth = pageWidth / colCount;
    doc.font("Helvetica-Bold").fontSize(7);
    columns.forEach((column, index) => doc.text(column, doc.page.margins.left + index * colWidth + 2, tableTop, { width: colWidth - 4, height: 28 }));
    doc.moveTo(doc.page.margins.left, tableTop + 30).lineTo(doc.page.width - doc.page.margins.right, tableTop + 30).stroke();

    let y = tableTop + 36;
    doc.font("Helvetica").fontSize(7);
    report.rows.forEach(row => {
      if (y > doc.page.height - 70) {
        doc.addPage();
        y = doc.page.margins.top;
        doc.font("Helvetica-Bold").fontSize(7);
        columns.forEach((column, index) => doc.text(column, doc.page.margins.left + index * colWidth + 2, y, { width: colWidth - 4, height: 28 }));
        doc.moveTo(doc.page.margins.left, y + 30).lineTo(doc.page.width - doc.page.margins.right, y + 30).stroke();
        y += 36;
        doc.font("Helvetica").fontSize(7);
      }
      const lineHeight = 24;
      columns.forEach((column, index) => {
        const value = text(row[column]);
        doc.text(value || "—", doc.page.margins.left + index * colWidth + 2, y, { width: colWidth - 4, height: lineHeight });
      });
      y += lineHeight;
    });

    const pageCount = doc.bufferedPageRange().count;
    for (let index = 0; index < pageCount; index += 1) {
      doc.switchToPage(index);
      doc.fontSize(8).text(`Page ${index + 1} of ${pageCount}`, 36, doc.page.height - 28, { align: "right", width: doc.page.width - 72 });
    }
    doc.end();
  } catch (error) {
    console.error("Admin PDF report error:", error);
    if (!res.headersSent) res.status(400).json({ success: false, message: error.message || "Unable to generate PDF report." });
  }
}

module.exports = { getReport, downloadReportPdf };
