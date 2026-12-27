const path = require("path");
const { readCSV } = require("../services/csvService");

const outpassCsv = path.join(__dirname, "../database/outpass_requests.csv");
const movementsCsv = path.join(__dirname, "../database/movements.csv");
const studentsCsv = path.join(__dirname, "../database/students.csv");
const qrTokensCsv = path.join(__dirname, "../database/qr_tokens.csv");

const LATE_ENTRY_THRESHOLD_MS = 60 * 1000;

function parseDate(value) {
    const text = String(value || "").trim();
    let match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    let year;
    let month;
    let day;

    if (match) {
        year = Number(match[1]);
        month = Number(match[2]) - 1;
        day = Number(match[3]);
    } else {
        match = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
        if (!match) return null;
        day = Number(match[1]);
        month = Number(match[2]) - 1;
        year = Number(match[3]);
    }

    const date = new Date(year, month, day);
    if (
        date.getFullYear() !== year ||
        date.getMonth() !== month ||
        date.getDate() !== day
    ) {
        return null;
    }

    return date;
}

function parseTime(value) {
    const text = String(value || "").trim().toUpperCase();
    let match = text.match(/^(\d{1,2}):(\d{2})$/);

    if (match) {
        const hours = Number(match[1]);
        const minutes = Number(match[2]);
        if (hours > 23 || minutes > 59) return null;
        return { hours, minutes };
    }

    match = text.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);
    if (!match) return null;

    let hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours < 1 || hours > 12 || minutes > 59) return null;
    if (match[3] === "AM" && hours === 12) hours = 0;
    if (match[3] === "PM" && hours !== 12) hours += 12;

    return { hours, minutes };
}

function getActualOutDateTime(movement) {
    const createdAt = new Date(movement.created_at || "");
    if (!Number.isNaN(createdAt.getTime())) return createdAt;

    const date = parseDate(movement.out_date);
    const time = parseTime(movement.out_time);
    if (!date || !time) return null;

    date.setHours(time.hours, time.minutes, 0, 0);
    return date;
}

function getExpectedReturnDateTime(movement, outpass) {
    const actualOut = getActualOutDateTime(movement);
    const returnTime =
        parseTime(outpass.return_time) ||
        parseTime(movement.expected_return);

    if (!actualOut || !returnTime) return null;

    const expectedReturn = new Date(
        actualOut.getFullYear(),
        actualOut.getMonth(),
        actualOut.getDate(),
        returnTime.hours,
        returnTime.minutes,
        0,
        0
    );

    if (expectedReturn <= actualOut) {
        expectedReturn.setDate(expectedReturn.getDate() + 1);
    }

    return expectedReturn;
}

function normalize(value) {
    return String(value || "").trim().toLowerCase();
}

function formatLateDuration(durationMs) {
    const totalMinutes = Math.floor(durationMs / 60000);
    if (totalMinutes < 1) return "Less than 1 minute";

    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    return [
        days ? `${days} day(s)` : "",
        hours ? `${hours} hour(s)` : "",
        minutes ? `${minutes} minute(s)` : ""
    ].filter(Boolean).join(" ");
}

function buildLateEntryAlerts({
    outpasses,
    movements,
    students,
    qrTokens = [],
    now = new Date()
}) {
    const approvedOutpasses = new Map(
        outpasses
            .filter(outpass => normalize(outpass.status) === "approved")
            .map(outpass => [String(outpass.id || ""), outpass])
    );
    const entryScannedMovements = new Set(
        qrTokens
            .filter(token =>
                normalize(token.request_type) === "outpass" &&
                String(token.token_id || "").toUpperCase().startsWith("RTN-") &&
                normalize(token.status) === "used" &&
                String(token.used_at || "").trim() &&
                String(token.movement_id || "").trim()
            )
            .map(token => String(token.movement_id).trim())
    );
    const studentsByIdentifier = new Map();

    for (const student of students) {
        for (const identifier of [
            student.admission_no,
            student.student_id,
            student.roll_no
        ]) {
            const key = normalize(identifier);
            if (key && !studentsByIdentifier.has(key)) {
                studentsByIdentifier.set(key, student);
            }
        }
    }

    const seenMovements = new Set();
    const alerts = [];

    for (const movement of movements) {
        const movementId = String(movement.movement_id || "").trim();
        const requestId = String(movement.request_id || "").trim();

        if (
            !movementId ||
            !requestId ||
            normalize(movement.request_type) !== "outpass" ||
            normalize(movement.status) !== "out" ||
            String(movement.in_time || "").trim() ||
            String(movement.gatekeeper_in_id || "").trim() ||
            entryScannedMovements.has(movementId)
        ) {
            continue;
        }

        if (seenMovements.has(movementId)) continue;

        const outpass = approvedOutpasses.get(requestId);
        if (!outpass) continue;

        const expectedReturn = getExpectedReturnDateTime(movement, outpass);
        if (
            !expectedReturn ||
            expectedReturn.getTime() + LATE_ENTRY_THRESHOLD_MS >
                now.getTime()
        ) continue;

        const identifiers = [
            movement.student_id,
            movement.roll_no,
            outpass.student_id,
            outpass.roll_no
        ].map(normalize).filter(Boolean);
        const student = identifiers
            .map(identifier => studentsByIdentifier.get(identifier))
            .find(Boolean);

        if (["inactive", "deleted"].includes(normalize(student && student.status))) {
            continue;
        }

        seenMovements.add(movementId);
        alerts.push({
            movementId,
            studentName:
                movement.name ||
                outpass.name ||
                (student && student.full_name) ||
                "Student",
            rollNumber:
                movement.roll_no ||
                outpass.roll_no ||
                (student && student.roll_no) ||
                "",
            department:
                (student && student.department) ||
                outpass.department ||
                movement.department ||
                "Not available",
            gender:
                (student && student.gender) ||
                outpass.gender ||
                movement.gender ||
                "Not available",
            year:
                (student && student.year) ||
                outpass.year ||
                movement.year ||
                "Not available",
            roomNumber:
                movement.room_no ||
                outpass.room_no ||
                (student && student.room_no) ||
                "Not available",
            expectedReturnTime: expectedReturn.toLocaleTimeString("en-IN", {
                hour: "2-digit",
                minute: "2-digit",
                hour12: true
            }),
            expectedReturnDate: expectedReturn.toLocaleDateString("en-IN"),
            expectedReturnDateTime: expectedReturn.toLocaleString("en-IN"),
            currentDateTime: now.toLocaleString("en-IN"),
            lateDuration: formatLateDuration(
                now.getTime() - expectedReturn.getTime()
            ),
            outpassId: String(outpass.id),
            status: "Late Entry"
        });
    }

    return alerts;
}

const getLateEntryAlerts = async (req, res) => {
    try {
        const [outpasses, movements, students, qrTokens] = await Promise.all([
            readCSV(outpassCsv),
            readCSV(movementsCsv),
            readCSV(studentsCsv),
            readCSV(qrTokensCsv)
        ]);
        const allAlerts = buildLateEntryAlerts({
            outpasses,
            movements,
            students,
            qrTokens,
            now: new Date()
        });
        const allowedGender = String(req.wardenAllowedGender || "")
            .trim()
            .toLowerCase();
        const alerts = allowedGender
            ? allAlerts.filter(alert =>
                String(alert.gender || "").trim().toLowerCase() ===
                    allowedGender
            )
            : allAlerts;

        return res.status(200).json({
            success: true,
            total: alerts.length,
            alerts
        });
    } catch (error) {
        console.error("Get Warden late-entry alerts error:", error);
        return res.status(500).json({
            success: false,
            message: "Could not load current late-entry alerts."
        });
    }
};

module.exports = {
    buildLateEntryAlerts,
    getLateEntryAlerts
};
