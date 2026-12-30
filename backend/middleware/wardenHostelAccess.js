
const { requireWarden } = require("../services/wardenSession");
const path = require("path");
const { readCSV } = require("../services/csvService");
const studentsCsvPath = path.join(__dirname, "../database/students.csv");
// Determines which student gender this Warden can access.
function getAllowedGender(department) {
    const hostel = String(department || "").trim().toLowerCase();

    if (hostel === "boys hostel") {
        return "Male";
    }

    if (hostel === "girls hostel") {
        return "Female";
    }

    return null;
}

// Authenticate Warden and validate permanent hostel assignment.
async function requireWardenHostel(req, res, next) {
    return requireWarden(req, res, () => {
        const allowedGender = getAllowedGender(req.warden.department);

        if (!allowedGender) {
            return res.status(403).json({
                success: false,
                message: "Your account does not have a valid hostel assignment. Contact Admin."
            });
        }

        req.wardenAllowedGender = allowedGender;

        next();
    });
}

// For routes shared by Admin and Warden: if a Warden token is sent, enforce
// hostel rules; if no token is sent, continue as before (Admin).
function optionalWardenHostel(req, res, next) {
    if (!req.headers.authorization) return next();
    return requireWardenHostel(req, res, next);
}

// True for Admin (no restriction) or when the student's gender matches the Warden's hostel.
function studentBelongsToWardenHostel(req, student) {
    if (!req.wardenAllowedGender) return true;

    const studentGender = String(student.gender || "")
        .trim()
        .toLowerCase();

    const allowedGender = req.wardenAllowedGender.toLowerCase();

    if (allowedGender === "female") {
        return studentGender === "female" || studentGender === "other";
    }

    return studentGender === allowedGender;
}

// Set of admission_no / roll_no (lowercase) of students in the Warden's hostel.
// Returns null for Admin (no restriction).
async function getHostelStudentIds(req) {
    if (!req.wardenAllowedGender) return null;
    const students = await readCSV(studentsCsvPath);
    const allowed = req.wardenAllowedGender.toLowerCase();
    const ids = new Set();
    students.forEach(s => {
    const studentGender = String(s.gender || "")
        .trim()
        .toLowerCase();

    const belongsToHostel = allowed === "female"
        ? studentGender === "female" || studentGender === "other"
        : studentGender === allowed;

    if (belongsToHostel) {
        [s.admission_no, s.roll_no].forEach(v => {
            const id = String(v || "").trim().toLowerCase();
            if (id) ids.add(id);
        });
    }
});
    return ids;
}

// Keeps only leave/outpass rows whose student is in the Warden's hostel. Admin: unchanged.
async function filterRowsByHostel(req, rows) {
    const ids = await getHostelStudentIds(req);
    if (!ids) return rows;
    return rows.filter(r =>
        ids.has(String(r.student_id || "").trim().toLowerCase()) ||
        ids.has(String(r.roll_no || "").trim().toLowerCase())
    );
}

// Which student a notification is about: the roll column, else "(ID)" inside the text.
function notificationStudentId(n) {
    const title = String(n.title || "").trim().toLowerCase();
    if (
        title === "student exited hostel" ||
        title.startsWith("late outpass return") ||
        title === "student late return alert"
    ) {
        const rollLine = String(n.text || "")
            .split(/\r?\n/)
            .find(line => /^roll number\s*:/i.test(line));
        if (rollLine) {
            return rollLine.slice(rollLine.indexOf(":") + 1)
                .trim()
                .toLowerCase();
        }
    }

    const roll = String(n.roll || "").trim().toLowerCase();
    if (roll) return roll;
    const m = String(n.text || "").match(/\(([A-Za-z0-9]+)[,)]/);
    return m ? m[1].toLowerCase() : "";
}

function isOutpassMovementNotification(n) {
    const title = String(n.title || "").trim().toLowerCase();
    return title === "student exited hostel" ||
        title.startsWith("late outpass return") ||
        title === "student late return alert";
}

// Can this Warden see this notification? (ids = result of getHostelStudentIds)
function notificationVisibleToHostel(n, ids) {
    if (!ids) return true; // Admin / student requests
    const audience = String(n.audience || "").trim().toLowerCase();
    if (audience !== "warden" && audience !== "all") return false;
   if (["Room Added", "Room Updated", "Room Deleted"].includes(n.title)) return true;
    const sid = notificationStudentId(n);
    return sid ? ids.has(sid) : true; // general notices (no student) stay visible
}

function notificationVisibleToWarden(n, wardenId, hostelStudentIds) {
    const audience = String(n.audience || "").trim().toLowerCase();
    if (audience !== "warden" && audience !== "all") return false;

    const recipient = String(n.roll || "").trim().toLowerCase();
    const targetWarden = String(wardenId || "").trim().toLowerCase();

    if (isOutpassMovementNotification(n)) {
        if (!notificationVisibleToHostel(n, hostelStudentIds)) return false;
        // Older movement alerts stored the student's roll in this field.
        return recipient === targetWarden ||
            Boolean(hostelStudentIds && hostelStudentIds.has(recipient));
    }

return (
    !recipient ||
    recipient === targetWarden ||
    Boolean(hostelStudentIds && hostelStudentIds.has(recipient))
);}

module.exports = {
    requireWardenHostel,
    optionalWardenHostel,
    studentBelongsToWardenHostel,
    getAllowedGender,
    getHostelStudentIds,
    filterRowsByHostel,
    notificationVisibleToHostel,
    notificationStudentId,
    isOutpassMovementNotification,
    notificationVisibleToWarden
};