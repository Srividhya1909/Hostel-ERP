
const path = require("path");
const { readCSV } = require("../services/csvService");
const {
    studentBelongsToWardenHostel
} = require("../middleware/wardenHostelAccess");

const DB = path.join(__dirname, "../database");
const STUDENTS_CSV = path.join(DB, "students.csv");
const MOVEMENTS_CSV = path.join(DB, "movements.csv");

// Get the timestamp of a movement record.
function getMovementTimestamp(movement) {
    const updated = new Date(
        movement.updated_at || movement.created_at || ""
    );

    if (!isNaN(updated.getTime())) {
        return updated.getTime();
    }

    const dateValue = String(movement.out_date || "").trim();
    if (!dateValue) return 0;

    const date = new Date(dateValue);
    if (isNaN(date.getTime())) return 0;

    const status = String(movement.status || "").toUpperCase();
    const time = status === "IN"
        ? movement.in_time
        : movement.out_time;

    const match = String(time || "").match(
        /^(\d{1,2}):(\d{2})(?::\d{2})?$/
    );

    if (match) {
        date.setHours(Number(match[1]), Number(match[2]), 0, 0);
    }

    return date.getTime();
}

// Keep only the latest movement record for each student.
function getLatestMovements(movements) {
    const latest = new Map();

    movements.forEach(movement => {
        const key = String(
            movement.roll_no || movement.student_id || ""
        ).trim().toLowerCase();

        if (!key) return;

        const existing = latest.get(key);

        const currentTime = getMovementTimestamp(movement);
        const existingTime = existing
            ? getMovementTimestamp(existing)
            : -1;

        if (
            !existing ||
            currentTime > existingTime ||
            (
                currentTime === existingTime &&
                Number(movement.movement_id || 0) >
                Number(existing.movement_id || 0)
            )
        ) {
            latest.set(key, movement);
        }
    });

    return latest;
}

function getStudentMovement(student, latestMovements) {
    const roll = String(student.roll_no || "").trim().toLowerCase();
    const admission = String(student.admission_no || "").trim().toLowerCase();

    return (
        latestMovements.get(roll) ||
        latestMovements.get(admission) ||
        null
    );
}

// Warden: view students belonging to the assigned hostel.
const getWardenStudentStatuses = async (req, res) => {
    try {
        const [students, movements] = await Promise.all([
            readCSV(STUDENTS_CSV),
            readCSV(MOVEMENTS_CSV)
        ]);

        const latestMovements = getLatestMovements(movements);

        const hostelStudents = students.filter(student =>
            String(student.status || "").trim().toLowerCase() === "approved" &&
            studentBelongsToWardenHostel(req, student)
        );

        const result = hostelStudents.map(student => {
            const movement = getStudentMovement(
                student,
                latestMovements
            );

            return {
                admission_no: student.admission_no || "",
                roll_no: student.roll_no || "",
                name: student.full_name || "",
                room_no: student.room_no || "",
                status: movement
                    ? String(movement.status || "").trim().toUpperCase()
                    : "UNKNOWN",
                last_updated: movement
                    ? movement.updated_at || movement.created_at || ""
                    : ""
            };
        });

        return res.json({
            success: true,
            total: result.length,
            students: result
        });

    } catch (error) {
        console.error("Warden student status error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to load student statuses."
        });
    }
};

module.exports = {
    getWardenStudentStatuses
};
