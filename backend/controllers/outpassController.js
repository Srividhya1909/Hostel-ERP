
const {
    sendOutpassApprovalEmail
} = require("../services/emailService");

const path = require("path");
const { returnedChecker } = require("../services/returnedRequests");
const {
    readCSV,
    writeCSV
} = require("../services/csvService");

const {
    outpassHeaders,
    notificationHeaders,
    qrTokenHeaders
} = require("../services/dbInit");

const {
    buildQrPayload,
    generateQrDataUrl
} = require("../services/qrService");

const { withLock } = require("../services/asyncLock");
const qrTokenStore = require("../services/qrTokenStore");

const {
    filterRowsByHostel
} = require("../middleware/wardenHostelAccess");

const {
    isStudentOnActiveLeave
} = require("./leaveController");

const outpassCsv = path.join(__dirname, "../database/outpass_requests.csv");
const leaveCsv = path.join(__dirname, "../database/leave_requests.csv");
const notifCsv = path.join(__dirname, "../database/notifications.csv");
const studentsCsv = path.join(__dirname, "../database/students.csv");
const movementsCsv = path.join(__dirname, "../database/movements.csv");
const qrTokensCsv = path.join(__dirname, "../database/qr_tokens.csv");

const CAMPUS_TIME_ZONE = process.env.APP_TIME_ZONE || "Asia/Kolkata";
const DID_NOT_EXIT_ALERT_TITLE = "Student Did Not Exit Alert";
const DID_NOT_EXIT_ALERT_MESSAGE =
    "Student did not exit college at the approved time.";
const LATE_RETURN_ALERT_TITLE = "Student Late Return Alert";
const LATE_RETURN_ALERT_MESSAGE =
    "The student has not returned to the hostel by the approved expected return time.";

// Prevent overlapping checker executions.
let lateOutpassCheckRunning = false;

// Tracks failed approval emails during the current server process.
const failedApprovalEmailIds = new Set();

// --------------------------------------------------
// DATE AND TIME HELPERS
// --------------------------------------------------

function parseTime(timeValue) {
    if (!timeValue) return null;

    const value = String(timeValue).trim().toUpperCase();

    let match = value.match(/^(\d{1,2}):(\d{2})$/);

    if (match) {
        const hours = Number(match[1]);
        const minutes = Number(match[2]);

        if (hours > 23 || minutes > 59) return null;

        return { hours, minutes };
    }

    match = value.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);

    if (match) {
        let hours = Number(match[1]);
        const minutes = Number(match[2]);
        const period = match[3];

        if (hours < 1 || hours > 12 || minutes > 59) {
            return null;
        }

        if (period === "AM" && hours === 12) hours = 0;
        if (period === "PM" && hours !== 12) hours += 12;

        return { hours, minutes };
    }

    return null;
}

function formatTime12Hour(timeValue) {
    const time = parseTime(timeValue);

    if (!time) return timeValue;

    const period = time.hours >= 12 ? "PM" : "AM";
    const hours12 = time.hours % 12 || 12;

    return `${String(hours12).padStart(2, "0")}:${String(time.minutes).padStart(2, "0")} ${period}`;
}

function parseDateTime(dateValue, timeValue) {
    if (!dateValue || !timeValue) return null;

    const dateMatch = String(dateValue)
        .trim()
        .match(/^(\d{4})-(\d{2})-(\d{2})$/);

    const time = parseTime(timeValue);

    if (!dateMatch || !time) return null;

    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]) - 1;
    const day = Number(dateMatch[3]);

    const date = new Date(
        year,
        month,
        day,
        time.hours,
        time.minutes,
        0,
        0
    );

    if (
        date.getFullYear() !== year ||
        date.getMonth() !== month ||
        date.getDate() !== day
    ) {
        return null;
    }

    return date;
}

function getCampusDateTimeParts(date) {
    const values = new Map(
        new Intl.DateTimeFormat("en-US", {
            timeZone: CAMPUS_TIME_ZONE,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23"
        }).formatToParts(date)
            .map(part => [part.type, part.value])
    );

    return {
        year: Number(values.get("year")),
        month: Number(values.get("month")),
        day: Number(values.get("day")),
        hours: Number(values.get("hour")),
        minutes: Number(values.get("minute")),
        seconds: Number(values.get("second"))
    };
}

function parseDateTimeInCampusTimeZone(dateValue, timeValue) {
    const dateMatch = String(dateValue || "")
        .trim()
        .match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const time = parseTime(timeValue);

    if (!dateMatch || !time) return null;

    const requested = {
        year: Number(dateMatch[1]),
        month: Number(dateMatch[2]),
        day: Number(dateMatch[3]),
        hours: time.hours,
        minutes: time.minutes
    };
    const wallClockTimestamp = Date.UTC(
        requested.year,
        requested.month - 1,
        requested.day,
        requested.hours,
        requested.minutes
    );
    const normalizedDate = new Date(wallClockTimestamp);

    if (
        normalizedDate.getUTCFullYear() !== requested.year ||
        normalizedDate.getUTCMonth() + 1 !== requested.month ||
        normalizedDate.getUTCDate() !== requested.day
    ) {
        return null;
    }

    let timestamp = wallClockTimestamp;

    for (let attempt = 0; attempt < 4; attempt += 1) {
        const parts = getCampusDateTimeParts(new Date(timestamp));
        const representedAsUtc = Date.UTC(
            parts.year,
            parts.month - 1,
            parts.day,
            parts.hours,
            parts.minutes,
            parts.seconds
        );
        const adjustment = wallClockTimestamp - representedAsUtc;
        timestamp += adjustment;
        if (adjustment === 0) break;
    }

    const result = new Date(timestamp);
    const resultParts = getCampusDateTimeParts(result);

    if (
        resultParts.year !== requested.year ||
        resultParts.month !== requested.month ||
        resultParts.day !== requested.day ||
        resultParts.hours !== requested.hours ||
        resultParts.minutes !== requested.minutes
    ) {
        return null;
    }

    return result;
}

function nextCalendarDate(dateValue) {
    const match = String(dateValue || "")
        .trim()
        .match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;

    const date = new Date(Date.UTC(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3])
    ));
    date.setUTCDate(date.getUTCDate() + 1);
    return date.toISOString().slice(0, 10);
}

function getReturnDateTime(outpass) {
    const outDateTime = parseDateTime(
        outpass.out_date,
        outpass.out_time
    );

    let returnDateTime = parseDateTime(
        outpass.out_date,
        outpass.return_time
    );

    if (!outDateTime || !returnDateTime) return null;

    if (returnDateTime <= outDateTime) {
        returnDateTime.setDate(
            returnDateTime.getDate() + 1
        );
    }

    return returnDateTime;
}

function formatNotificationDate(date) {
    return date
        ? date.toLocaleDateString("en-IN")
        : "Not available";
}

function formatNotificationTimestamp(value) {
    const date = new Date(value || "");

    return Number.isNaN(date.getTime())
        ? "Not available"
        : date.toLocaleString("en-IN");
}

function formatLateDuration(durationMs) {
    const totalMinutes = Math.floor(durationMs / 60000);

    if (totalMinutes < 1) {
        return "Less than 1 minute";
    }

    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;

    return [
        days ? `${days} day(s)` : "",
        hours ? `${hours} hour(s)` : "",
        minutes ? `${minutes} minute(s)` : ""
    ].filter(Boolean).join(" ");
}

// Calculate deadline using the actual gate OUT movement.
function getMovementReturnDateTime(movement, request) {
    if (
        String(movement.request_type || "").trim().toLowerCase() === "leave"
    ) {
        const returnDate = nextCalendarDate(request.to_date);
        return returnDate
            ? parseDateTimeInCampusTimeZone(returnDate, "00:00")
            : null;
    }

    const expectedReturnDate = request.out_date || movement.out_date;
    const expectedReturnTime =
        movement.expected_return || request.return_time;
    const expectedReturn = parseDateTimeInCampusTimeZone(
        expectedReturnDate,
        expectedReturnTime
    );
    const actualOutDateTime =
        new Date(movement.created_at || "").getTime() >= 0
            ? new Date(movement.created_at)
            : parseDateTimeInCampusTimeZone(
                movement.out_date || expectedReturnDate,
                movement.out_time
            );

    if (!actualOutDateTime || !expectedReturn) {
        return null;
    }

    const expectedReturnDateInZone = getCampusDateTimeParts(expectedReturn);
    const actualOutDateInZone = getCampusDateTimeParts(actualOutDateTime);
    const sameLocalDate =
        expectedReturnDateInZone.year === actualOutDateInZone.year &&
        expectedReturnDateInZone.month === actualOutDateInZone.month &&
        expectedReturnDateInZone.day === actualOutDateInZone.day;

    if (expectedReturn <= actualOutDateTime && sameLocalDate) {
        const nextDate = nextCalendarDate(expectedReturnDate);
        if (!nextDate) return null;
        return parseDateTimeInCampusTimeZone(nextDate, expectedReturnTime);
    }

    return expectedReturn;
}

// --------------------------------------------------
// STUDENT IDENTITY HELPER
// --------------------------------------------------

function getStudentIdentifiers(studentId, rollNo, admissionNo) {
    return [
        studentId,
        rollNo,
        admissionNo
    ]
        .filter(Boolean)
        .map(value => String(value).trim().toLowerCase());
}

function belongsToSameStudent(outpass, identifiers) {
    const existingIds = getStudentIdentifiers(
        outpass.student_id,
        outpass.roll_no,
        outpass.admission_no
    );

    return identifiers.some(id =>
        existingIds.includes(id)
    );
}

// --------------------------------------------------
// NOTIFICATION HELPER
// --------------------------------------------------

async function addNotification(
    type,
    title,
    text,
    roll,
    audience,
    applicationId
) {
    try {
        await withLock(notifCsv, async () => {
            const notifs = await readCSV(notifCsv);

            // Prevent duplicate application notifications.
            if (
                applicationId &&
                notifs.some(notification =>
                    String(notification.audience || "").toLowerCase() === "warden" &&
                    String(notification.title || "") === title &&
                    String(notification.text || "").includes(
                        `Application ID: ${applicationId}`
                    )
                )
            ) {
                return;
            }

            const nextId = String(
                notifs.reduce(
                    (max, n) => Math.max(
                        max,
                        parseInt(n.id || 0, 10) || 0
                    ),
                    0
                ) + 1
            );

            notifs.unshift({
                id: nextId,
                type: type || "info",
                title: title || "",
                text: text || "",
                time: new Date().toISOString(),
                read: "false",
                roll: roll || "",
                audience: audience || "warden"
            });

            await writeCSV(
                notifCsv,
                notificationHeaders,
                notifs
            );
        });

    } catch (error) {
        console.warn(
            "Could not write notification:",
            error.message
        );
    }
}

// --------------------------------------------------
// AUTOMATIC LATE OUTPASS ALERT CHECKER
// --------------------------------------------------

function getLatestRequestMovements(movements) {
    const latestByRequest = new Map();

    movements.forEach((movement, index) => {
        const requestId = String(movement.request_id || "").trim();
        const requestType = String(movement.request_type || "")
            .trim()
            .toLowerCase();
        if (
            !requestId ||
            !["outpass", "leave"].includes(requestType)
        ) {
            return;
        }

        const key = `${requestType}:${requestId}`;
        const parsedTimestamp = Date.parse(
            movement.updated_at || movement.created_at || ""
        );
        const timestamp = Number.isFinite(parsedTimestamp)
            ? parsedTimestamp
            : Number.NEGATIVE_INFINITY;
        const movementNumber = Number(movement.movement_id) || index;
        const existing = latestByRequest.get(key);

        if (
            !existing ||
            timestamp > existing.timestamp ||
            (
                timestamp === existing.timestamp &&
                movementNumber > existing.movementNumber
            )
        ) {
            latestByRequest.set(key, {
                movement,
                timestamp,
                movementNumber
            });
        }
    });

    return Array.from(latestByRequest.values(), entry => entry.movement);
}

function normalizeRequestDate(dateValue) {
    const text = String(dateValue || "").trim();
    let match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    let year;
    let month;
    let day;

    if (match) {
        year = Number(match[1]);
        month = Number(match[2]);
        day = Number(match[3]);
    } else {
        match = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
        if (!match) return null;
        day = Number(match[1]);
        month = Number(match[2]);
        year = Number(match[3]);
    }

    const date = new Date(Date.UTC(year, month - 1, day));
    if (
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() + 1 !== month ||
        date.getUTCDate() !== day
    ) {
        return null;
    }

    return date.toISOString().slice(0, 10);
}

function parseRequestDateTime(dateValue, timeValue) {
    const date = normalizeRequestDate(dateValue);
    return date
        ? parseDateTimeInCampusTimeZone(date, timeValue)
        : null;
}

function getRequestExpectedReturnDateTime(requestType, request) {
    if (requestType === "leave") {
        const returnDate = nextCalendarDate(
            normalizeRequestDate(request.to_date)
        );
        return returnDate
            ? parseDateTimeInCampusTimeZone(returnDate, "00:00")
            : null;
    }

    const outDate = normalizeRequestDate(request.out_date);
    const outDateTime = parseRequestDateTime(
        outDate,
        request.out_time
    );
    let returnDate = outDate;
    let returnDateTime = parseRequestDateTime(
        returnDate,
        request.return_time
    );

    if (!outDateTime || !returnDateTime) return null;

    if (returnDateTime <= outDateTime) {
        returnDate = nextCalendarDate(returnDate);
        returnDateTime = returnDate
            ? parseDateTimeInCampusTimeZone(returnDate, request.return_time)
            : null;
    }

    return returnDateTime;
}

function requestFieldsMatch(record, request) {
    return ["student_id", "roll_no", "token_no"].every(field => {
        const recordValue = String(record[field] || "").trim();
        const requestValue = String(request[field] || "").trim();
        return !recordValue || !requestValue ||
            recordValue.toLowerCase() === requestValue.toLowerCase();
    });
}

function findRequestStudent(request, students) {
    const identifiers = [
        request.student_id,
        request.roll_no,
        request.admission_no
    ]
        .map(value => String(value || "").trim().toLowerCase())
        .filter(Boolean);

    return students.find(student =>
        [
            student.admission_no,
            student.student_id,
            student.roll_no
        ].some(identifier =>
            identifiers.includes(String(identifier || "").trim().toLowerCase())
        )
    );
}

function expireUnusedExitQrTokens({
    outpasses,
    leaves = [],
    movements,
    students,
    qrTokens,
    now = new Date()
}) {
    const approvedRequests = [
        ...outpasses.map(request => ({ ...request, request_type: "outpass" })),
        ...leaves.map(request => ({ ...request, request_type: "leave" }))
    ].filter(request =>
        String(request.status || "").trim().toLowerCase() === "approved"
    );
    const alerts = [];
    let changed = false;

    for (const request of approvedRequests) {
        const requestType = String(request.request_type || "").toLowerCase();
        const requestId = String(request.id || "");
        const requestLabel = requestType === "leave" ? "Leave" : "Outpass";
        const expectedReturn = getRequestExpectedReturnDateTime(
            requestType,
            request
        );
        if (!requestId || !request.token_no || !expectedReturn ||
            now.getTime() < expectedReturn.getTime()) {
            continue;
        }

        const exitTokens = qrTokens.filter(token =>
            String(token.request_type || "").trim().toLowerCase() === requestType &&
            String(token.request_id || "") === requestId &&
            String(token.token || "") === String(request.token_no) &&
            !String(token.token_id || "").toUpperCase().startsWith("RTN-")
        );
        if (!exitTokens.length) continue;

        const hasSuccessfulOut = movements.some(movement =>
            String(movement.movement_id || "").trim() &&
            ["OUT", "IN"].includes(
                String(movement.status || "").trim().toUpperCase()
            ) &&
            String(movement.request_type || "").trim().toLowerCase() === requestType &&
            String(movement.request_id || "") === requestId &&
            requestFieldsMatch(movement, request)
        );
        const exitTokenUsed = exitTokens.some(token =>
            String(token.status || "").trim().toUpperCase() === "USED" ||
            String(token.used_at || "").trim() ||
            String(token.movement_id || "").trim()
        );
        if (hasSuccessfulOut || exitTokenUsed) continue;

        let expiredTokenFound = false;
        for (const token of exitTokens) {
            const status = String(token.status || "").trim().toUpperCase();
            if (status && status !== "ACTIVE" && status !== "EXPIRED") {
                continue;
            }

            if (status !== "EXPIRED") {
                token.status = "EXPIRED";
                changed = true;
            }
            if (!String(token.expires_at || "").trim()) {
                token.expires_at = expectedReturn.toISOString();
                changed = true;
            }
            expiredTokenFound = true;
        }
        if (!expiredTokenFound) continue;

        const student = findRequestStudent(request, students);
        const studentName =
            (student && student.full_name) ||
            request.name ||
            "Student";
        const studentRoll =
            request.roll_no ||
            (student && student.roll_no) ||
            request.student_id ||
            "";
        const approvedOutTime = requestType === "outpass"
            ? parseRequestDateTime(request.out_date, request.out_time)
                ?.toLocaleString("en-IN", { timeZone: CAMPUS_TIME_ZONE }) ||
                "Not available"
            : normalizeRequestDate(request.from_date) ||
                request.from_date ||
                "Not available";
        const expectedReturnText = expectedReturn.toLocaleString("en-IN", {
            timeZone: CAMPUS_TIME_ZONE
        });
        const details = request.purpose || request.reason || requestLabel;
        const alertText = [
            DID_NOT_EXIT_ALERT_MESSAGE,
            `Student Name: ${studentName}`,
            `Roll Number: ${studentRoll}`,
            `Request Type: ${requestLabel}`,
            `Approved Out Time/Date: ${approvedOutTime}`,
            `Approved Expected Return Time: ${expectedReturnText}`,
            `${requestLabel} ID: ${requestId}`,
            `${requestLabel} Details: ${details}`
        ].join("\n");

        alerts.push({
            requestId,
            requestLabel,
            studentRoll,
            alertText
        });
    }

    return { alerts, changed };
}

function buildLateReturnAlerts({
    outpasses,
    leaves = [],
    movements,
    students,
    qrTokens = [],
    now = new Date()
}) {
    const approvedRequests = new Map();
    [
        ...outpasses.map(request => ({ ...request, request_type: "outpass" })),
        ...leaves.map(request => ({ ...request, request_type: "leave" }))
    ]
        .filter(request =>
            String(request.status || "").trim().toLowerCase() === "approved"
        )
        .forEach(request => approvedRequests.set(
            `${request.request_type}:${String(request.id || "")}`,
            request
        ));
    const entryScannedMovements = new Set(
        qrTokens
            .filter(token =>
                String(token.token_id || "").toUpperCase().startsWith("RTN-") &&
                String(token.status || "").trim().toLowerCase() === "used" &&
                String(token.used_at || "").trim() &&
                String(token.movement_id || "").trim()
            )
            .map(token => String(token.movement_id).trim())
    );
    const alerts = [];

    for (const movement of getLatestRequestMovements(movements)) {
        if (
            String(movement.status || "").trim().toUpperCase() !== "OUT" ||
            String(movement.in_time || "").trim() ||
            String(movement.gatekeeper_in_id || "").trim() ||
            !movement.movement_id
        ) {
            continue;
        }

        const requestType = String(movement.request_type || "")
            .trim()
            .toLowerCase();
        const request = approvedRequests.get(
            `${requestType}:${String(movement.request_id || "")}`
        );
        if (!request) continue;

        const expectedReturn = getMovementReturnDateTime(movement, request);
        if (
            !expectedReturn ||
            now.getTime() < expectedReturn.getTime()
        ) {
            continue;
        }

        const movementId = String(movement.movement_id);
        if (entryScannedMovements.has(movementId)) continue;

        const identifiers = new Set([
            movement.student_id,
            movement.roll_no,
            request.student_id,
            request.roll_no
        ]
            .map(value => String(value || "").trim().toLowerCase())
            .filter(Boolean));
        const student = students.find(record =>
            [
                record.admission_no,
                record.student_id,
                record.roll_no
            ].some(identifier =>
                identifiers.has(String(identifier || "").trim().toLowerCase())
            )
        );
        const studentName =
            student?.full_name ||
            movement.name ||
            request.name ||
            "Student";
        const studentRoll =
            movement.roll_no ||
            request.roll_no ||
            request.student_id ||
            "";
        const roomNumber =
            movement.room_no ||
            request.room_no ||
            student?.room_no ||
            "Not available";
        const gender = student?.gender || "Not available";
        const department = student?.department || "Not available";
        const year = student?.year || "Not available";
        const hostel =
            String(gender).trim().toLowerCase() === "female"
                ? "Girls Hostel"
                : String(gender).trim().toLowerCase() === "male"
                    ? "Boys Hostel"
                    : "Not available";
        const contactNumber =
            student?.phone_no ||
            request.phone_no ||
            movement.phone_no ||
            "Not available";
        const overdueMinutes = Math.floor(
            (now.getTime() - expectedReturn.getTime()) / 60000
        );
        const overdueHours = Math.floor(overdueMinutes / 60);
        const remainingOverdueMinutes = overdueMinutes % 60;
        const overdueDuration = overdueHours
            ? `${overdueHours} hour(s) ${remainingOverdueMinutes} minute(s)`
            : `${remainingOverdueMinutes} minute(s)`;
        const requestLabel = requestType === "leave" ? "Leave" : "Outpass";
        const alertText = [
            LATE_RETURN_ALERT_MESSAGE,
            `Student Name: ${studentName}`,
            `Roll Number: ${studentRoll}`,
            `Gender: ${gender}`,
            `Department: ${department}`,
            `Year: ${year}`,
            `Hostel: ${hostel}`,
            `Room Number: ${roomNumber}`,
            `Contact Number: ${contactNumber}`,
            `Approved Expected Return Time: ${expectedReturn.toLocaleString("en-IN", {
                timeZone: CAMPUS_TIME_ZONE
            })}`,
            `Current Overdue Duration: ${overdueDuration}`,
            "Late-return status: Not Yet Returned",
            `${requestLabel} ID: ${request.id}`,
            `${requestLabel} Details: ${request.purpose || request.reason || requestLabel}`,
            `Movement ID: ${movementId}`
        ].join("\n");

        alerts.push({
            movementId,
            requestId: String(request.id || ""),
            requestLabel,
            studentRoll,
            alertText
        });
    }

    return alerts;
}

function upsertDidNotExitAlerts(notifications, alerts, now = new Date()) {
    let changed = false;

    for (const alert of alerts) {
        const requestLine = `${alert.requestLabel} ID: ${alert.requestId}`;
        const existing = notifications.some(notification =>
            String(notification.audience || "").trim().toLowerCase() === "warden" &&
            String(notification.title || "").trim().toLowerCase() ===
                DID_NOT_EXIT_ALERT_TITLE.toLowerCase() &&
            String(notification.text || "").split(/\r?\n/).some(line =>
                line.trim() === requestLine
            )
        );
        if (existing) continue;

        const nextId = String(
            notifications.reduce(
                (max, notification) =>
                    Math.max(max, parseInt(notification.id || 0, 10) || 0),
                0
            ) + 1
        );
        notifications.unshift({
            id: nextId,
            type: "alert",
            title: DID_NOT_EXIT_ALERT_TITLE,
            text: alert.alertText,
            time: now.toISOString(),
            read: "false",
            roll: alert.studentRoll,
            audience: "warden"
        });
        changed = true;
    }

    return changed;
}

function upsertLateReturnAlerts(notifications, alerts, now = new Date()) {
    let changed = false;

    for (const alert of alerts) {
        const existing = notifications.find(notification => {
            const title = String(notification.title || "").trim().toLowerCase();
            const text = String(notification.text || "");
            const pendingLegacyAlert =
                title.startsWith("late outpass return") &&
                !title.includes("returned");
            const matchesRequest =
                alert.requestId &&
                text.split(/\r?\n/).some(line =>
                    line.trim() === `${alert.requestLabel} ID: ${alert.requestId}`
                );

            return (
                String(notification.audience || "").trim().toLowerCase() ===
                    "warden" &&
                (
                    matchesRequest ||
                    text.includes(`Movement ID: ${alert.movementId}`)
                ) &&
                (
                    title === LATE_RETURN_ALERT_TITLE.toLowerCase() ||
                    pendingLegacyAlert
                )
            );
        });

        if (
            existing &&
            /(?:late-return status:\s*returned late|current status:\s*returned\b)/i
                .test(String(existing.text || ""))
        ) {
            continue;
        }

        if (existing) {
            if (
                existing.title !== LATE_RETURN_ALERT_TITLE ||
                existing.text !== alert.alertText
            ) {
                existing.title = LATE_RETURN_ALERT_TITLE;
                existing.type = "alert";
                existing.text = alert.alertText;
                existing.roll = alert.studentRoll;
                changed = true;
            }
            continue;
        }

        const nextId = String(
            notifications.reduce(
                (max, notification) =>
                    Math.max(max, parseInt(notification.id || 0, 10) || 0),
                0
            ) + 1
        );
        notifications.unshift({
            id: nextId,
            type: "alert",
            title: LATE_RETURN_ALERT_TITLE,
            text: alert.alertText,
            time: now.toISOString(),
            read: "false",
            roll: alert.studentRoll,
            audience: "warden"
        });
        changed = true;
    }

    return changed;
}

async function checkLateOutpassAlerts() {
    if (lateOutpassCheckRunning) return;

    lateOutpassCheckRunning = true;

    try {
        await withLock(outpassCsv, async () => {
            await withLock(movementsCsv, async () => {
                await withLock(qrTokensCsv, async () => {
                    const [outpasses, leaves, movements, students, qrTokens] =
                        await Promise.all([
                            readCSV(outpassCsv),
                            readCSV(leaveCsv),
                            readCSV(movementsCsv),
                            readCSV(studentsCsv),
                            readCSV(qrTokensCsv)
                        ]);
                    const now = new Date();
                    const didNotExitResult = expireUnusedExitQrTokens({
                        outpasses,
                        leaves,
                        movements,
                        students,
                        qrTokens,
                        now
                    });
                    const lateReturnAlerts = buildLateReturnAlerts({
                        outpasses,
                        leaves,
                        movements,
                        students,
                        qrTokens,
                        now
                    });

                    if (didNotExitResult.changed) {
                        await writeCSV(
                            qrTokensCsv,
                            qrTokenHeaders,
                            qrTokens
                        );
                    }

                    if (
                        !didNotExitResult.alerts.length &&
                        !lateReturnAlerts.length
                    ) {
                        return;
                    }

                    await withLock(notifCsv, async () => {
                        const notifications = await readCSV(notifCsv);
                        const didNotExitChanged = upsertDidNotExitAlerts(
                            notifications,
                            didNotExitResult.alerts,
                            now
                        );
                        const lateReturnChanged = upsertLateReturnAlerts(
                            notifications,
                            lateReturnAlerts,
                            now
                        );
                        if (didNotExitChanged || lateReturnChanged) {
                            await writeCSV(
                                notifCsv,
                                notificationHeaders,
                                notifications
                            );
                        }
                    });
                });
            });
        });
    } catch (error) {
        console.error("Late outpass alert check error:", error);
    } finally {
        lateOutpassCheckRunning = false;
    }
}

// --------------------------------------------------
// POST /api/outpass - APPLY OUTPASS
// --------------------------------------------------

const applyOutpass = async (req, res) => {
    try {
        const {
            student_id,
            admission_no,
            roll_no,
            name,
            room_no,
            out_date,
            out_time,
            return_time,
            purpose,
            reason
        } = req.body || {};

        const studentId =
            student_id || roll_no || admission_no || "";

        const purposeText = purpose || reason || "";

        if (
            !studentId ||
            !purposeText ||
            !out_date ||
            !out_time ||
            !return_time
        ) {
            return res.status(400).json({
                success: false,
                message: "Student ID, Outpass Date, Out Time, Expected Return Time, and Purpose are required."
            });
        }

        // Prevent outpass applications during an active approved leave.
        if (
            await isStudentOnActiveLeave([
                studentId,
                roll_no,
                admission_no
            ])
        ) {
            return res.status(403).json({
                success: false,
                message: "Outpass applications are unavailable during an active approved leave."
            });
        }

        const requestedOutDateTime = parseDateTime(
            out_date,
            out_time
        );

        const requestedReturnDateTime = parseDateTime(
            out_date,
            return_time
        );

        if (
            !requestedOutDateTime ||
            !requestedReturnDateTime
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid outpass date or time format."
            });
        }

        if (requestedOutDateTime <= new Date()) {
            return res.status(400).json({
                success: false,
                message: "You cannot apply for an outpass with a past date or time. Please select a future time."
            });
        }

        if (requestedReturnDateTime <= requestedOutDateTime) {
            return res.status(400).json({
                success: false,
                message: "Expected return time must be later than out time on the same date."
            });
        }

        const students = await readCSV(studentsCsv);

        let studentName = name || "";
        let studentRoom = room_no || "";
        let studentRoll = roll_no || studentId;
        let studentAdmissionNo = admission_no || studentId;

        const stu = students.find(s =>
            String(s.admission_no || "")
                .trim()
                .toLowerCase() ===
                String(studentId).trim().toLowerCase() ||

            String(s.roll_no || "")
                .trim()
                .toLowerCase() ===
                String(studentId).trim().toLowerCase()
        );

        if (stu) {
            studentName = studentName || stu.full_name;
            studentRoom = studentRoom || stu.room_no || "Not Allocated";
            studentRoll = stu.roll_no || studentRoll;

            studentAdmissionNo =
                stu.admission_no || studentAdmissionNo;
        }

        const identifiers = getStudentIdentifiers(
            studentId,
            studentRoll,
            studentAdmissionNo
        );

        const proofFile =
            req.file?.filename || req.body.proof || "";

        const newOutpass = await withLock(
            outpassCsv,
            async () => {
                const outpasses = await readCSV(outpassCsv);

                const pending = outpasses.find(o =>
                    belongsToSameStudent(o, identifiers) &&
                    String(o.status || "").toLowerCase() === "pending"
                );

                if (pending) {
                    return { pending: true };
                }

                const isReturned = await returnedChecker("outpass");

const activeOutpass = outpasses.find(o => {
    if (isReturned(o) || !belongsToSameStudent(o, identifiers)) {
                        return false;
                    }

                    if (
                        String(o.status || "").toLowerCase() !== "approved"
                    ) {
                        return false;
                    }

                    const previousReturn = getReturnDateTime(o);

                    return previousReturn && previousReturn > new Date();
                });

                if (activeOutpass) {
                    return {
                        activeOutpass: activeOutpass.return_time
                    };
                }

                const nextId = String(
                    outpasses.reduce(
                        (max, o) => Math.max(
                            max,
                            parseInt(o.id || 0, 10) || 0
                        ),
                        0
                    ) + 1
                );

                const newRecord = {
                    id: nextId,
                    student_id: studentId,
                    admission_no: studentAdmissionNo,
                    name: studentName,
                    roll_no: studentRoll,
                    room_no: studentRoom,
                    out_date,
                    out_time,
                    return_time,
                    purpose: purposeText,
                    proof: proofFile,
                    status: "Pending",
                    token_no: "",
                    rejection_reason: "",
                    approved_by: "",
                    created_at: new Date().toISOString(),
                    updated_at: new Date().toISOString()
                };

                outpasses.unshift(newRecord);

                await writeCSV(
                    outpassCsv,
                    outpassHeaders,
                    outpasses
                );

                return { outpass: newRecord };
            }
        );

        if (newOutpass.pending) {
            return res.status(400).json({
                success: false,
                message: "You already have a pending outpass request awaiting warden review."
            });
        }

        if (newOutpass.activeOutpass) {
            return res.status(400).json({
                success: false,
                message: `You can apply for your next outpass only after your previous outpass ends at ${newOutpass.activeOutpass}.`
            });
        }

        const savedOutpass = newOutpass.outpass;

        const expectedReturnDateTime = getReturnDateTime(savedOutpass);

        const wardenNotificationText = [
            `Application ID: ${savedOutpass.id}`,
            `Student Name: ${studentName || "Not available"}`,
            `Roll Number: ${studentRoll || "Not available"}`,
            `Department: ${stu?.department || "Not available"}`,
            `Year: ${stu?.year || "Not available"}`,
            `Room Number: ${studentRoom || "Not available"}`,
            `Outpass Date: ${formatNotificationDate(parseDateTime(out_date, "00:00"))}`,
            `Expected Departure Time: ${formatTime12Hour(out_time)}`,
            `Expected Return Date and Time: ${expectedReturnDateTime
                ? `${formatNotificationDate(expectedReturnDateTime)} ${formatTime12Hour(return_time)}`
                : "Not available"}`,
            `Reason for Outpass: ${purposeText}`,
            `Application Submission Date and Time: ${formatNotificationTimestamp(savedOutpass.created_at)}`
        ].join("\n");

        await addNotification(
            "info",
            "New Outpass Application",
            wardenNotificationText,
            studentRoll,
            "warden",
            savedOutpass.id
        );

        await addNotification(
            "info",
            "Outpass Submitted",
            "Your outpass request has been submitted and is awaiting warden approval.",
            studentRoll,
            "student"
        );

        return res.status(201).json({
            success: true,
            message: "Outpass application submitted successfully.",
            outpass: savedOutpass
        });

    } catch (error) {
        console.error("Apply outpass error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// --------------------------------------------------
// GET /api/outpass - GET ALL OUTPASSES
// --------------------------------------------------

const getAllOutpasses = async (req, res) => {
    try {
        const { status, student_id, q } = req.query;

        let outpasses = await readCSV(outpassCsv);

        // MAIN: preserve hostel-based access restrictions.
        outpasses = await filterRowsByHostel(req, outpasses);

        if (status) {
            outpasses = outpasses.filter(o =>
                String(o.status || "").toLowerCase() ===
                status.toLowerCase()
            );
        }

        if (student_id) {
            const sid = student_id.toLowerCase();

            outpasses = outpasses.filter(o =>
                String(o.student_id || "").toLowerCase() === sid ||
                String(o.roll_no || "").toLowerCase() === sid ||
                String(o.admission_no || "").toLowerCase() === sid
            );
        }

        if (q) {
            const query = q.toLowerCase();

            outpasses = outpasses.filter(o =>
                String(o.name || "").toLowerCase().includes(query) ||
                String(o.roll_no || "").toLowerCase().includes(query) ||
                String(o.purpose || "").toLowerCase().includes(query)
            );
        }

        return res.status(200).json({
            success: true,
            total: outpasses.length,
            outpasses
        });

    } catch (error) {
        console.error("Get all outpasses error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// --------------------------------------------------
// GET /api/outpass/pending
// --------------------------------------------------

const getPendingOutpasses = async (req, res) => {
    try {
        let outpasses = await readCSV(outpassCsv);

        // MAIN: preserve hostel-based access restrictions.
        outpasses = await filterRowsByHostel(req, outpasses);

        const pending = outpasses.filter(o =>
            String(o.status || "").toLowerCase() === "pending"
        );

        return res.status(200).json({
            success: true,
            total: pending.length,
            outpasses: pending
        });

    } catch (error) {
        console.error("Get pending outpasses error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// --------------------------------------------------
// GET /api/outpass/student/:id
// --------------------------------------------------

const getStudentOutpasses = async (req, res) => {
    try {
        const { id } = req.params;

        const targetId = String(id || "")
            .trim()
            .toLowerCase();

        const outpasses = await readCSV(outpassCsv);

        const studentOutpasses = outpasses.filter(o =>
            String(o.student_id || "")
                .trim()
                .toLowerCase() === targetId ||

            String(o.roll_no || "")
                .trim()
                .toLowerCase() === targetId ||

            String(o.admission_no || "")
                .trim()
                .toLowerCase() === targetId
        );

        return res.status(200).json({
            success: true,
            total: studentOutpasses.length,
            outpasses: studentOutpasses
        });

    } catch (error) {
        console.error("Get student outpasses error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// --------------------------------------------------
// PATCH /api/outpass/:id - APPROVE / REJECT
// --------------------------------------------------

const updateOutpassStatus = async (req, res) => {
    try {
        const { id } = req.params;

        const {
            status,
            rejection_reason,
            reason,
            approved_by
        } = req.body || {};

        if (typeof status !== "string" || !status.trim()) {
            return res.status(400).json({
                success: false,
                message: "Status is required (Approved / Rejected)."
            });
        }

        const normStatus =
            status.charAt(0).toUpperCase() +
            status.slice(1).toLowerCase();

        if (!["Approved", "Rejected"].includes(normStatus)) {
            return res.status(400).json({
                success: false,
                message: "Status must be Approved or Rejected."
            });
        }

        const result = await withLock(
            outpassCsv,
            async () => {
                const outpasses = await readCSV(outpassCsv);

                const idx = outpasses.findIndex(o =>
                    String(o.id || "") === String(id)
                );

                if (idx === -1) {
                    return { notFound: true };
                }

                // MAIN: verify that this warden can access this record.
                const hostelRows = await filterRowsByHostel(
                    req,
                    [outpasses[idx]]
                );

                if (!hostelRows.length) {
                    return { forbidden: true };
                }

                const outpass = outpasses[idx];

                const previousStatus = String(
                    outpass.status || ""
                ).trim().toLowerCase();

                const transitionedToApproved =
                    normStatus === "Approved" &&
                    previousStatus !== "approved";

                const transitionedToRejected =
                    normStatus === "Rejected" &&
                    previousStatus !== "rejected";

                outpass.status = normStatus;
                outpass.approved_by = approved_by || "Warden";
                outpass.updated_at = new Date().toISOString();

                if (normStatus === "Approved") {
                    if (transitionedToApproved) {
                        const dateStr = new Date()
                            .toISOString()
                            .slice(2, 10)
                            .replace(/-/g, "");

                        const randomCode = Math.floor(
                            100 + Math.random() * 900
                        );

                        outpass.token_no =
                            `OTP-${dateStr}-${randomCode}`;

                        outpass.rejection_reason = "";
                        outpass.approved_at = outpass.updated_at;

                        await addNotification(
                            "success",
                            "Outpass Approved",
                            `Your Outpass Request has been approved by the Warden. Token: ${outpass.token_no}`,
                            outpass.roll_no || outpass.student_id,
                            "student"
                        );
                    }
                } else {
                    outpass.rejection_reason =
                        rejection_reason ||
                        reason ||
                        "Rejected by Warden";

                    outpass.token_no = "";

                    if (transitionedToRejected) {
                        await addNotification(
                            "alert",
                            "Outpass Rejected",
                            `Your Outpass Request was rejected: ${outpass.rejection_reason}`,
                            outpass.roll_no || outpass.student_id,
                            "student"
                        );
                    }
                }

                await writeCSV(
                    outpassCsv,
                    outpassHeaders,
                    outpasses
                );

                return {
                    outpass: { ...outpass },

                    sendApprovalEmail:
                        normStatus === "Approved" &&
                        (
                            transitionedToApproved ||
                            failedApprovalEmailIds.has(String(id))
                        )
                };
            }
        );

        if (result.notFound) {
            return res.status(404).json({
                success: false,
                message: "Outpass request not found."
            });
        }

        if (result.forbidden) {
            return res.status(403).json({
                success: false,
                message: "This request does not belong to your hostel."
            });
        }

        let emailSent;
        let emailErrorMessage;

        if (result.sendApprovalEmail) {
            try {
                const students = await readCSV(studentsCsv);

                const student = students.find(record =>
                    String(record.admission_no || "")
                        .trim()
                        .toLowerCase() ===
                        String(result.outpass.student_id || "")
                            .trim()
                            .toLowerCase() ||

                    String(record.roll_no || "")
                        .trim()
                        .toLowerCase() ===
                        String(result.outpass.roll_no || "")
                            .trim()
                            .toLowerCase()
                );

                if (!student || !student.email) {
                    throw new Error("Student email is missing.");
                }

                // MAIN: generate QR payload.
                const qrPayload = buildQrPayload({
                    requestType: "outpass",
                    requestId: result.outpass.id,
                    tokenNo: result.outpass.token_no
                });

                let qrDataUrl = await generateQrDataUrl(qrPayload);

                // PRIYA: register a single-use exit token.
                try {
                    const issuedExit =
                        await qrTokenStore.issueExitToken({
                            requestType: "outpass",
                            requestId: result.outpass.id,
                            studentId: student.admission_no || result.outpass.student_id,
                            rollNo: student.roll_no || result.outpass.roll_no,
                            tokenNo: result.outpass.token_no
                        });

                    qrDataUrl = issuedExit.qrDataUrl;

                } catch (ledgerError) {
                    console.error(
                        "Could not register single-use exit QR:",
                        ledgerError.message
                    );

                    // Keep MAIN's generated QR as fallback.
                }

                await sendOutpassApprovalEmail(
                    student,
                    result.outpass,
                    qrDataUrl
                );

                failedApprovalEmailIds.delete(String(id));
                emailSent = true;

            } catch (emailError) {
                failedApprovalEmailIds.add(String(id));

                console.error(
                    "Could not send outpass approval email:",
                    {
                        code: emailError.code || null,
                        command: emailError.command || null,
                        responseCode: emailError.responseCode || null,
                        message: emailError.message
                    }
                );

                emailSent = false;

                emailErrorMessage =
                    emailError.code === "EAUTH"
                        ? "Gmail rejected the configured credentials."
                        : "The approval email or its QR code could not be delivered.";
            }
        }

        const message = emailSent === false
            ? `Outpass request ${result.outpass.status.toLowerCase()} successfully, but ${emailErrorMessage} Check email settings and retry the approval request.`
            : `Outpass request ${result.outpass.status.toLowerCase()} successfully.`;

        return res.status(200).json({
            success: true,
            message,
            outpass: result.outpass,
            ...(emailSent !== undefined ? { emailSent } : {})
        });

    } catch (error) {
        console.error(
            "Update outpass status error:",
            error
        );

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// --------------------------------------------------
// EXPORTS
// --------------------------------------------------

module.exports = {
    applyOutpass,
    getAllOutpasses,
    getPendingOutpasses,
    getStudentOutpasses,
    updateOutpassStatus,
    checkLateOutpassAlerts,
    expireUnusedExitQrTokens,
    buildLateReturnAlerts,
    upsertDidNotExitAlerts,
    upsertLateReturnAlerts
};
