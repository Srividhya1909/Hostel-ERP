
/* ============================================================
   gatekeeperController.js
   Gatekeeper QR Movement workflow + Late Outpass Return Alerts
   ============================================================ */

const path = require("path");
const { readCSV, writeCSV } = require("../services/csvService");
const { notificationHeaders, movementHeaders } = require("../services/dbInit");
const { verifyQrPayload } = require("../services/qrService");
const { sendReturnQrEmail } = require("../services/emailService");
const { withLock } = require("../services/asyncLock");
const qrTokenStore = require("../services/qrTokenStore");
const { getAllowedGender } = require("../middleware/wardenHostelAccess");

const studentsCsv = path.join(__dirname, "../database/students.csv");
const leaveCsv = path.join(__dirname, "../database/leave_requests.csv");
const outpassCsv = path.join(__dirname, "../database/outpass_requests.csv");
const notifCsv = path.join(__dirname, "../database/notifications.csv");
const movementsCsv = path.join(__dirname, "../database/movements.csv");
const wardenCsv = path.join(__dirname, "../database/warden.csv");
const gatekeeperCsv = path.join(__dirname, "../database/gatekeeper.csv");

// ------------------------------------------------------------
// NOTIFICATION HELPER
// ------------------------------------------------------------

async function addNotification(type, title, text, roll, audience) {
    try {
        await withLock(notifCsv, async () => {
            const notifs = await readCSV(notifCsv);

            const nextId = String(
                notifs.reduce(
                    (max, n) => Math.max(max, parseInt(n.id || 0, 10) || 0),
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

            await writeCSV(notifCsv, notificationHeaders, notifs);
        });
    } catch (e) {
        console.warn("Could not write notification:", e.message);
    }
}

async function getAuthorizedWardens(student) {
    const gender = String(student.gender || "").trim().toLowerCase();
    const wardens = await readCSV(wardenCsv);
    return wardens.filter(warden =>
        String(warden.status || "active").trim().toLowerCase() === "active" &&
        String(getAllowedGender(warden.department) || "").toLowerCase() === gender &&
        String(warden.employee_id || "").trim()
    );
}

function nextNotificationId(notifications) {
    return String(
        notifications.reduce(
            (max, notification) =>
                Math.max(max, parseInt(notification.id || 0, 10) || 0),
            0
        ) + 1
    );
}

function getStudentHostel(student) {
    const gender = String(student.gender || "").trim().toLowerCase();
    if (gender === "female") return "Girls Hostel";
    if (gender === "male") return "Boys Hostel";
    return "Not available";
}

function getLateDurationMinutes(expectedReturn, actualReturn) {
    const lateMilliseconds =
        actualReturn.getTime() - expectedReturn.getTime();
    return lateMilliseconds > 0
        ? Math.ceil(lateMilliseconds / 60000)
        : 0;
}

async function addOutpassExitNotifications({
    movement,
    request,
    student,
    display
}) {
    const wardens = await getAuthorizedWardens(student);
    const roll = request.roll_no || student.roll_no || movement.roll_no;
    const actualExit = new Date(movement.created_at || Date.now());
    const exitTime = actualExit.toLocaleString("en-IN");
    const movementLine = `Movement ID: ${movement.movement_id}`;
    const requestLine = `Outpass ID: ${request.id}`;
    const studentText = [
        `You have exited the hostel. Actual Exit Time: ${exitTime}`,
        `${display.request_type} · Expected Return: ${display.expected_return_time || "N/A"}`,
        requestLine,
        movementLine
    ].join("\n");
    const wardenText = [
        `Student Name: ${student.full_name || movement.name || "Student"}`,
        `Roll Number: ${roll || "Not available"}`,
        `Gender: ${student.gender || "Not available"}`,
        `Hostel: ${getStudentHostel(student)}`,
        `Room Number: ${movement.room_no || student.room_no || "Not Allocated"}`,
        `Actual Exit Time: ${exitTime}`,
        requestLine,
        movementLine
    ].join("\n");

    await withLock(notifCsv, async () => {
        const notifs = await readCSV(notifCsv);
        const alreadyAdded = (audience, recipient) => notifs.some(notification =>
            String(notification.audience || "").toLowerCase() === audience &&
            String(notification.title || "") === "Student Exited Hostel" &&
            String(notification.text || "").includes(movementLine) &&
            (
                audience === "student" ||
                String(notification.roll || "").trim().toLowerCase() ===
                    String(recipient || "").trim().toLowerCase()
            )
        );

        if (!alreadyAdded("student")) {
            notifs.unshift({
                id: nextNotificationId(notifs),
                type: "info",
                title: "Student Exited Hostel",
                text: studentText,
                time: actualExit.toISOString(),
                read: "false",
                roll: roll || "",
                audience: "student"
            });
        }

        wardens.forEach(warden => {
            const recipient = String(warden.employee_id).trim();
            if (alreadyAdded("warden", recipient)) return;
            notifs.unshift({
                id: nextNotificationId(notifs),
                type: "info",
                title: "Student Exited Hostel",
                text: wardenText,
                time: actualExit.toISOString(),
                read: "false",
                roll: recipient,
                audience: "warden"
            });
        });

        await writeCSV(notifCsv, notificationHeaders, notifs);
    });

    if (!wardens.length) {
        console.error(
            `No active ${getStudentHostel(student)} warden is assigned for outpass ${request.id}.`
        );
    }
}

// ------------------------------------------------------------
// DATE AND TIME HELPERS
// ------------------------------------------------------------

function parseFlexibleDate(value) {
    if (!value) return null;

    const str = String(value).trim();

    const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);

    if (isoMatch) {
        return new Date(
            Number(isoMatch[1]),
            Number(isoMatch[2]) - 1,
            Number(isoMatch[3])
        );
    }

    const dmyMatch = str.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);

    if (dmyMatch) {
        return new Date(
            Number(dmyMatch[3]),
            Number(dmyMatch[2]) - 1,
            Number(dmyMatch[1])
        );
    }

    const fallback = new Date(str);

    return isNaN(fallback.getTime()) ? null : fallback;
}

function parseTimeToMinutes(value) {
    if (!value) return null;

    const str = String(value).trim().toUpperCase();

    const match = str.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/);

    if (!match) return null;

    let hours = Number(match[1]);
    const minutes = Number(match[2]);
    const period = match[3];

    if (minutes > 59 || hours > 23) return null;

    if (period) {
        if (hours < 1 || hours > 12) return null;

        if (period === "AM" && hours === 12) hours = 0;
        if (period === "PM" && hours !== 12) hours += 12;
    }

    return hours * 60 + minutes;
}

function formatTime12Hour(value) {
    const date = value instanceof Date ? value : new Date(value);

    if (isNaN(date.getTime())) return "";

    return date.toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
    });
}

function getExpectedOutpassReturn(request) {
    const outDate = parseFlexibleDate(request.out_date);

    const returnMinutes = parseTimeToMinutes(request.return_time);
    const outMinutes = parseTimeToMinutes(request.out_time);

    if (!outDate || returnMinutes === null) return null;

    const expected = new Date(
        outDate.getFullYear(),
        outDate.getMonth(),
        outDate.getDate(),
        Math.floor(returnMinutes / 60),
        returnMinutes % 60,
        0,
        0
    );

    // If return time is earlier than or equal to exit time,
    // treat the return as being on the following day.
    if (outMinutes !== null && returnMinutes <= outMinutes) {
        expected.setDate(expected.getDate() + 1);
    }

    return expected;
}

// ------------------------------------------------------------
// UPDATE EXISTING LATE OUTPASS ALERT WHEN STUDENT RETURNS
// ------------------------------------------------------------

function markLateReturnAlertAsReturned(
    notification,
    actualReturn,
    lateDuration
) {
    const lines = String(notification.text || "")
        .split(/\r?\n/)
        .filter(line =>
            !/^the student has not returned to the hostel/i.test(line) &&
            !/^actual return time\s*:/i.test(line) &&
            !/^current overdue duration\s*:/i.test(line) &&
            !/^final delay duration\s*:/i.test(line) &&
            !/^late-return status\s*:/i.test(line) &&
            !/^current status\s*:/i.test(line)
        );

    lines.unshift(
        "The student returned to the hostel after the approved expected return time."
    );
    lines.push(
        "Late-return status: Returned Late",
        `Actual Return Time: ${actualReturn.toLocaleString("en-IN")}`,
        `Final Delay Duration: ${lateDuration}`
    );
    notification.text = lines.join("\n");
}

async function updateLateOutpassAlert({
    movement,
    request,
    student,
    actualReturnAt
}) {
    try {
        if (movement.request_type !== "outpass") return;

        const expectedReturn = getExpectedOutpassReturn(request);

        if (!expectedReturn) return;

        const actualReturn = new Date(actualReturnAt);

        if (isNaN(actualReturn.getTime())) return;

        const lateMinutes = getLateDurationMinutes(
            expectedReturn,
            actualReturn
        );
        if (!lateMinutes) return;

        const lateHours = Math.floor(lateMinutes / 60);
        const remainingMinutes = lateMinutes % 60;

        const lateDuration =
            lateHours > 0
                ? `${lateHours} hour(s) ${remainingMinutes} minute(s)`
                : `${remainingMinutes} minute(s)`;

        const roll = request.roll_no || student.roll_no || movement.roll_no;
        const wardens = await getAuthorizedWardens(student);
        const hostel = getStudentHostel(student);

        const alertText = [
            `Student Name: ${student.full_name || movement.name || "Student"}`,
            `Roll Number: ${roll || "Not available"}`,
            `Gender: ${student.gender || "Not available"}`,
            `Hostel: ${hostel}`,
            `Room Number: ${movement.room_no || student.room_no || "Not available"}`,
            `Approved Expected Return Time: ${expectedReturn.toLocaleString("en-IN")}`,
            `Actual Return Time: ${actualReturn.toLocaleString("en-IN")}`,
            `Total Delay Duration: ${lateDuration}`,
            "Current Status: Late Outpass Return - Returned",
            `Outpass ID: ${request.id}`,
            `Movement ID: ${movement.movement_id}`
        ].join("\n");

        await withLock(notifCsv, async () => {
            const notifs = await readCSV(notifCsv);
            let migratedLegacyAlert = false;

            const pendingLateReturnAlert = notifs.find(notification => {
                const text = String(notification.text || "");
                const matchesOutpass = text.split(/\r?\n/).some(line =>
                    line.trim() === `Outpass ID: ${request.id}`
                );

                return (
                    String(notification.audience || "").toLowerCase() ===
                        "warden" &&
                    String(notification.title || "").trim().toLowerCase() ===
                        "student late return alert" &&
                    (
                        matchesOutpass ||
                        text.includes(`Movement ID: ${movement.movement_id}`)
                    )
                );
            });

            if (pendingLateReturnAlert) {
                markLateReturnAlertAsReturned(
                    pendingLateReturnAlert,
                    actualReturn,
                    lateDuration
                );
            }

            wardens.forEach(warden => {
                const recipient = String(warden.employee_id).trim();
                let existingAlert = notifs.find(notification =>
                    String(notification.audience || "").toLowerCase() === "warden" &&
                    String(notification.title || "").toLowerCase().startsWith("late outpass return") &&
                    String(notification.roll || "").trim().toLowerCase() ===
                        recipient.toLowerCase() &&
                    (
                        String(notification.text || "").includes(`Outpass ID: ${request.id}`) ||
                        String(notification.text || "").includes(`Movement ID: ${movement.movement_id}`)
                    )
                );

                if (!existingAlert && !migratedLegacyAlert) {
                    existingAlert = notifs.find(notification =>
                        String(notification.audience || "").toLowerCase() === "warden" &&
                        String(notification.title || "").toLowerCase().startsWith("late outpass return") &&
                        String(notification.roll || "").trim().toLowerCase() ===
                            String(roll || "").trim().toLowerCase() &&
                        (
                            String(notification.text || "").includes(`Outpass ID: ${request.id}`) ||
                            String(notification.text || "").includes(`Movement ID: ${movement.movement_id}`)
                        )
                    );
                    migratedLegacyAlert = Boolean(existingAlert);
                }

                if (existingAlert) {
                    const wasPendingCheckerAlert =
                        !String(existingAlert.title || "").toLowerCase().includes("returned");
                    existingAlert.title = "Late Outpass Return — Returned";
                    existingAlert.text = alertText;
                    existingAlert.time = actualReturn.toISOString();
                    existingAlert.roll = recipient;
                    if (wasPendingCheckerAlert) existingAlert.read = "false";
                    return;
                }

                notifs.unshift({
                    id: nextNotificationId(notifs),
                    type: "warning",
                    title: "Late Outpass Return — Returned",
                    text: alertText,
                    time: actualReturn.toISOString(),
                    read: "false",
                    roll: recipient,
                    audience: "warden"
                });
            });

            await writeCSV(notifCsv, notificationHeaders, notifs);

            if (!wardens.length) {
                console.error(
                    `No active ${hostel} warden is assigned for outpass ${request.id}.`
                );
            }
        });
    } catch (error) {
        console.error("Late outpass alert update error:", error);
        throw error;
    }
}

// ------------------------------------------------------------
// REQUEST AND STUDENT HELPERS
// ------------------------------------------------------------

async function findRequest(requestType, requestId) {
    if (requestType === "outpass") {
        const rows = await readCSV(outpassCsv);
        const idx = rows.findIndex(
            r => String(r.id) === String(requestId)
        );

        return {
            rows,
            idx,
            csvPath: outpassCsv,
            headers: null,
            kind: "outpass"
        };
    }

    if (requestType === "leave") {
        const rows = await readCSV(leaveCsv);
        const idx = rows.findIndex(
            r => String(r.id) === String(requestId)
        );

        return {
            rows,
            idx,
            csvPath: leaveCsv,
            headers: null,
            kind: "leave"
        };
    }

    return {
        rows: [],
        idx: -1,
        csvPath: null,
        headers: null,
        kind: null
    };
}

async function findStudentByIdOrRoll(studentId, rollNo) {
    const students = await readCSV(studentsCsv);

    return students.find(s =>
        String(s.admission_no || "").trim().toLowerCase() ===
            String(studentId || "").trim().toLowerCase() ||
        String(s.roll_no || "").trim().toLowerCase() ===
            String(rollNo || studentId || "").trim().toLowerCase()
    ) || null;
}

function isWithinValidityWindow(kind, request) {
    const now = new Date();

    const startOfDay = d =>
        new Date(d.getFullYear(), d.getMonth(), d.getDate());

    if (kind === "outpass") {
        const outDate = parseFlexibleDate(request.out_date);

        if (!outDate) return false;

        const expiry = new Date(
            outDate.getFullYear(),
            outDate.getMonth(),
            outDate.getDate(),
            23, 59, 59
        );

        return now >= startOfDay(outDate) && now <= expiry;
    }

    if (kind === "leave") {
        const fromDate = parseFlexibleDate(request.from_date);
        const toDateRaw = parseFlexibleDate(request.to_date);

        if (!fromDate || !toDateRaw) return false;

        const toDate = new Date(
            toDateRaw.getFullYear(),
            toDateRaw.getMonth(),
            toDateRaw.getDate(),
            23, 59, 59
        );

        return now >= startOfDay(fromDate) && now <= toDate;
    }

    return false;
}

function getExitQrDeadline(kind, request) {
    if (kind === "outpass") {
        const outDate = parseFlexibleDate(request.out_date);
        const returnMinutes = parseTimeToMinutes(request.return_time);
        const outMinutes = parseTimeToMinutes(request.out_time);

        if (!outDate || returnMinutes === null) return null;

        const deadline = new Date(outDate);
        deadline.setHours(
            Math.floor(returnMinutes / 60),
            returnMinutes % 60,
            0,
            0
        );
        if (outMinutes !== null && returnMinutes <= outMinutes) {
            deadline.setDate(deadline.getDate() + 1);
        }
        return deadline;
    }

    if (kind === "leave") {
        const returnDate = parseFlexibleDate(request.to_date);
        if (!returnDate) return null;
        return new Date(
            returnDate.getFullYear(),
            returnDate.getMonth(),
            returnDate.getDate() + 1
        );
    }

    return null;
}

function isExitQrWithinValidityWindow(kind, request) {
    const now = new Date();
    const startDate = parseFlexibleDate(
        kind === "outpass" ? request.out_date : request.from_date
    );
    const deadline = getExitQrDeadline(kind, request);

    if (!startDate || !deadline) return false;

    const start = new Date(
        startDate.getFullYear(),
        startDate.getMonth(),
        startDate.getDate()
    );
    return now >= start && now < deadline;
}

// ------------------------------------------------------------
// MOVEMENT HELPERS
// ------------------------------------------------------------

function matchesWhenPresent(left, right, field) {
    const leftValue = String(left[field] || "").trim();
    const rightValue = String(right[field] || "").trim();
    return !leftValue || !rightValue ||
        leftValue.toLowerCase() === rightValue.toLowerCase();
}

function movementMatchesRequest(movement, requestType, request) {
    return (
        String(movement.request_type || "").toLowerCase() ===
            String(requestType || "").toLowerCase() &&
        String(movement.request_id || "") === String(request.id || "") &&
        matchesWhenPresent(movement, request, "student_id") &&
        matchesWhenPresent(movement, request, "roll_no") &&
        matchesWhenPresent(movement, request, "token_no")
    );
}

async function findOpenMovement(requestType, request) {
    const movements = await readCSV(movementsCsv);

    const idx = movements.findIndex(m =>
        movementMatchesRequest(m, requestType, request) &&
        String(m.status || "").toUpperCase() === "OUT"
    );

    return { movements, idx };
}

function findMovementByMovementId(movements, movementId) {
    return movements.findIndex(
        m => String(m.movement_id) === String(movementId)
    );
}

 
// ------------------------------------------------------------
// GET LATEST MOVEMENT FOR EACH STUDENT
// ------------------------------------------------------------

function getMovementTimestamp(movement) {
    // Prefer the actual last update time.
    const updated = new Date(
        movement.updated_at || movement.created_at || ""
    );

    if (!isNaN(updated.getTime())) {
        return updated.getTime();
    }

    // Fallback for older movement records.
    const date = parseFlexibleDate(movement.out_date);

    if (!date) return 0;

    let minutes = parseTimeToMinutes(
        String(movement.status || "").toUpperCase() === "IN"
            ? movement.in_time
            : movement.out_time
    );

    if (minutes === null) minutes = 0;

    // Handle a return after midnight.
    if (
        String(movement.status || "").toUpperCase() === "IN" &&
        parseTimeToMinutes(movement.out_time) !== null &&
        minutes <= parseTimeToMinutes(movement.out_time)
    ) {
        date.setDate(date.getDate() + 1);
    }

    date.setHours(
        Math.floor(minutes / 60),
        minutes % 60,
        0,
        0
    );

    return date.getTime();
}

function getLatestMovementByStudent(movements) {
    const latestMovements = new Map();

    movements.forEach(movement => {
        const roll = String(movement.roll_no || "").trim().toLowerCase();
        const studentId = String(movement.student_id || "").trim().toLowerCase();

        const key = roll || studentId;

        if (!key) return;

        const existing = latestMovements.get(key);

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
            latestMovements.set(key, movement);
        }
    });

    return latestMovements;
}

// ------------------------------------------------------------
// SHARED STUDENT-IN FUNCTION
// ------------------------------------------------------------

async function finalizeStudentIn({
    movements,
    openIdx,
    gatekeeper_id,
    gatekeeper_name,
    student,
    kind,
    request
}) {
    const now = new Date();

    movements[openIdx].status = "IN";

    movements[openIdx].in_time = now.toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
    });

    movements[openIdx].gatekeeper_in_id = gatekeeper_id || "";
    movements[openIdx].gatekeeper_in_name = gatekeeper_name || "";
    movements[openIdx].updated_at = now.toISOString();

    await writeCSV(movementsCsv, movementHeaders, movements);

    const movement = movements[openIdx];

    // Update the Warden's existing late-return alert, if applicable.
    await updateLateOutpassAlert({
        movement,
        request,
        student,
        actualReturnAt: now
    });

    const roll = request.roll_no || student.roll_no;
    const display = buildDisplayRequest(kind, request);

    const noteBody =
        `${student.full_name} has returned to the hostel. ` +
        `In Time: ${movement.in_time} · ${display.request_type} · ` +
        `Out Time: ${movement.out_time}` +
        (kind === "outpass"
            ? `\nOutpass ID: ${request.id}\nMovement ID: ${movement.movement_id}`
            : "");

    await addNotification(
        "success",
        "Student Returned to Hostel",
        noteBody,
        roll,
        "student"
    );

    await addNotification(
        "success",
        "Student Returned to Hostel",
        `${student.full_name} (${roll}, Room ${movement.room_no}) has returned. ` +
        `In: ${movement.in_time} · Out was: ${movement.out_time}`,
        roll,
        "warden"
    );

    return movement;
}

// ------------------------------------------------------------
// DISPLAY REQUEST
// ------------------------------------------------------------

function buildDisplayRequest(kind, request) {
    if (kind === "outpass") {
        return {
            request_type: "Outpass",
            request_id: request.id,
            approved_by: request.approved_by || "",
            approved_date: request.updated_at || "",
            allowed_out_date: request.out_date || "",
            allowed_out_time: request.out_time || "",
            expected_return_time: request.return_time || "",
            leave_start_date: "",
            leave_end_date: "",
            purpose: request.purpose || "",
            token_no: request.token_no || ""
        };
    }

    return {
        request_type: "Leave",
        request_id: request.id,
        approved_by: request.approved_by || "",
        approved_date: request.updated_at || "",
        allowed_out_date: request.from_date || "",
        allowed_out_time: "",
        expected_return_time: request.to_date || "",
        leave_start_date: request.from_date || "",
        leave_end_date: request.to_date || "",
        purpose: request.reason || "",
        token_no: request.token_no || ""
    };
}

// ------------------------------------------------------------
// RESOLVE SCANNED QR OR TOKEN
// ------------------------------------------------------------

async function resolveScannedValue(rawValue) {
    const value = String(rawValue || "").trim();

    const verification = verifyQrPayload(value);

    if (verification.valid) return verification;
        const returnToken = await qrTokenStore.findReturnTokenByCode(value);
    if (returnToken) {
        return { valid: true, data: { t: "return", tok: returnToken } };
    }

    const token = value.toLowerCase();

    if (!token) return verification;

    const lookups = [
        {
            requestType: "outpass",
            rows: await readCSV(outpassCsv)
        },
        {
            requestType: "leave",
            rows: await readCSV(leaveCsv)
        }
    ];

    for (const { requestType, rows } of lookups) {
        const match = rows.find(
            r => String(r.token_no || "").trim().toLowerCase() === token
        );

        if (match) {
            return {
                valid: true,
                data: {
                    t: "exit",
                    rt: requestType,
                    rid: String(match.id),
                    tk: String(match.token_no)
                },
                source: "token"
            };
        }
    }

    return {
        valid: false,
        reason: "No approved request matches that QR code or token number."
    };
}

// ------------------------------------------------------------
// POST /api/gatekeeper/verify-qr
// ------------------------------------------------------------

const verifyQr = async (req, res) => {
    try {
        const { qr } = req.body;

        if (!qr) {
            return res.status(400).json({
                success: false,
                message: "QR/token value is required."
            });
        }

        const verification = await resolveScannedValue(qr);

        if (!verification.valid) {
            return res.status(400).json({
                success: false,
                message: verification.reason || "Invalid QR code."
            });
        }

        if (verification.data.t === "return") {
            return await previewReturnQr(
                verification.data.tok,
                qr,
                res
            );
        }

        const {
            rt: requestType,
            rid: requestId,
            tk: tokenNo
        } = verification.data;

        const { rows, idx, kind } = await findRequest(
            requestType,
            requestId
        );

        if (idx === -1) {
            return res.status(404).json({
                success: false,
                message: "Leave/Outpass request not found."
            });
        }

        const request = rows[idx];

        if (String(request.token_no || "") !== String(tokenNo)) {
            return res.status(400).json({
                success: false,
                message: "Invalid QR code."
            });
        }

        if (String(request.status || "").toLowerCase() !== "approved") {
            return res.status(400).json({
                success: false,
                message: "This request has not been approved."
            });
        }

        if (!isExitQrWithinValidityWindow(kind, request)) {
            return res.status(400).json({
                success: false,
                message: "This QR code has expired."
            });
        }

        const student = await findStudentByIdOrRoll(
            request.student_id,
            request.roll_no
        );

        if (!student) {
            return res.status(404).json({
                success: false,
                message: "Student record not found."
            });
        }

        const ledger = await qrTokenStore.previewToken(tokenNo);

        if (ledger.found && ledger.status === "USED") {
            return res.status(400).json({
                success: false,
                message: "QR Code Expired or Already Used."
            });
        }

        if (ledger.found && ledger.status === "EXPIRED") {
            return res.status(400).json({
                success: false,
                message: "QR Code Expired. Please generate a new QR."
            });
        }

        const { idx: openIdx } = await findOpenMovement(
            kind,
            request
        );

        const gateStatus = openIdx !== -1 ? "OUT" : "IN";

        return res.status(200).json({
            success: true,
            gate_status: gateStatus,
            qr_type: "exit",
            student: {
                full_name: student.full_name,
                roll_no: student.roll_no,
                admission_no: student.admission_no,
                room_no: request.room_no || student.room_no || "Not Allocated",
                department: student.department || "",
                parents_phone: student.parents_phone || "",
                phone_no: student.phone_no || "",
                passport_photo: student.passport_photo || ""
            },
            request: buildDisplayRequest(kind, request),
            qr
        });
    } catch (error) {
        console.error("Verify QR error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// ------------------------------------------------------------
// DYNAMIC RETURN QR PREVIEW
// ------------------------------------------------------------

async function previewReturnQr(token, qr, res) {
    const preview = await qrTokenStore.previewToken(token);

    if (!preview.found || preview.status === "USED") {
        return res.status(400).json({
            success: false,
            message: "QR Code Expired or Already Used."
        });
    }

    if (preview.status === "EXPIRED") {
        return res.status(400).json({
            success: false,
            message: "QR Code Expired. Please generate a new QR."
        });
    }

    const row = preview.row;

    const { rows, idx, kind } = await findRequest(
        row.request_type,
        row.request_id
    );

    if (idx === -1) {
        return res.status(404).json({
            success: false,
            message: "Leave/Outpass request not found."
        });
    }

    const request = rows[idx];

    const movements = await readCSV(movementsCsv);
    const movementIndex = findMovementByMovementId(
        movements,
        row.movement_id
    );
    const linkedMovement = movements[movementIndex];
    if (
        movementIndex === -1 ||
        String(linkedMovement.status || "").toUpperCase() !== "OUT" ||
        !movementMatchesRequest(linkedMovement, kind, request) ||
        !matchesWhenPresent(row, request, "student_id") ||
        !matchesWhenPresent(row, request, "roll_no") ||
        !matchesWhenPresent(linkedMovement, row, "student_id") ||
        !matchesWhenPresent(linkedMovement, row, "roll_no")
    ) {
        return res.status(400).json({
            success: false,
            message: "This return QR is not linked to a current OUT movement."
        });
    }

    const student = await findStudentByIdOrRoll(
        row.student_id,
        row.roll_no
    );

    if (!student) {
        return res.status(404).json({
            success: false,
            message: "Student record not found."
        });
    }

    return res.status(200).json({
        success: true,
        gate_status: "OUT",
        qr_type: "return",
        qr_status: "ACTIVE",
        valid_until: row.expires_at || null,
        student: {
            full_name: student.full_name,
            roll_no: student.roll_no,
            admission_no: student.admission_no,
            room_no: request.room_no || student.room_no || "Not Allocated",
            department: student.department || "",
            parents_phone: student.parents_phone || "",
            phone_no: student.phone_no || "",
            passport_photo: student.passport_photo || ""
        },
        request: buildDisplayRequest(kind, request),
        qr
    });
}

// ------------------------------------------------------------
// POST /api/gatekeeper/student-out
// ------------------------------------------------------------

const studentOut = async (req, res) => {
    try {
        const {
            qr,
            gatekeeper_id,
            gatekeeper_name
        } = req.body;

        if (!qr) {
            return res.status(400).json({
                success: false,
                message: "QR/token value is required."
            });
        }

        const verification = await resolveScannedValue(qr);

        if (!verification.valid) {
            return res.status(400).json({
                success: false,
                message: verification.reason || "Invalid QR code."
            });
        }

        if (verification.data.t === "return") {
            return res.status(400).json({
                success: false,
                message: "This is a return QR. Please scan it on your way back in, not on the way out."
            });
        }

        const {
            rt: requestType,
            rid: requestId,
            tk: tokenNo
        } = verification.data;

        const { rows, idx, kind } = await findRequest(
            requestType,
            requestId
        );

        if (idx === -1) {
            return res.status(404).json({
                success: false,
                message: "Leave/Outpass request not found."
            });
        }

        const request = rows[idx];

        if (String(request.token_no || "") !== String(tokenNo)) {
            return res.status(400).json({
                success: false,
                message: "Invalid QR code."
            });
        }

        if (String(request.status || "").toLowerCase() !== "approved") {
            return res.status(400).json({
                success: false,
                message: "This request has not been approved."
            });
        }

        if (!isExitQrWithinValidityWindow(kind, request)) {
            return res.status(400).json({
                success: false,
                message: "This QR code has expired."
            });
        }

        const student = await findStudentByIdOrRoll(
            request.student_id,
            request.roll_no
        );

        if (!student) {
            return res.status(404).json({
                success: false,
                message: "Student record not found."
            });
        }

        const exitToken = await qrTokenStore.previewToken(tokenNo);
        if (exitToken.found && exitToken.status !== "ACTIVE") {
            return res.status(400).json({
                success: false,
                message: "This QR code has already been used."
            });
        }

        const newMovement = await withLock(
            movementsCsv,
            async () => {
                const {
                    movements,
                    idx: openIdx
                } = await findOpenMovement(kind, request);

                if (openIdx !== -1) {
                    return { alreadyOut: true };
                }

                const now = new Date();

                const nextId = String(
                    movements.reduce(
                        (max, m) =>
                            Math.max(max, parseInt(m.movement_id || 0, 10) || 0),
                        0
                    ) + 1
                );

                const display = buildDisplayRequest(kind, request);

                const movement = {
                    movement_id: nextId,
                    student_id: request.student_id || student.admission_no,
                    roll_no: request.roll_no || student.roll_no,
                    name: request.name || student.full_name,
                    room_no: request.room_no || student.room_no || "Not Allocated",
                    request_id: request.id,
                    request_type: kind,
                    token_no: request.token_no,
                    status: "OUT",
                    expected_return: display.expected_return_time,
                    out_date: [
                        now.getFullYear(),
                        String(now.getMonth() + 1).padStart(2, "0"),
                        String(now.getDate()).padStart(2, "0")
                    ].join("-"),
                    out_time: now.toLocaleTimeString("en-IN", {
                        hour: "2-digit",
                        minute: "2-digit",
                        hour12: false
                    }),
                    in_time: "",
                    gatekeeper_out_id: gatekeeper_id || "",
                    gatekeeper_out_name: gatekeeper_name || "",
                    gatekeeper_in_id: "",
                    gatekeeper_in_name: "",
                    created_at: now.toISOString(),
                    updated_at: now.toISOString()
                };

                movements.unshift(movement);

                await writeCSV(
                    movementsCsv,
                    movementHeaders,
                    movements
                );

                await qrTokenStore.issueExitToken({
                    requestType: kind,
                    requestId: request.id,
                    studentId: movement.student_id,
                    rollNo: movement.roll_no,
                    tokenNo: request.token_no
                });

                const bound = await qrTokenStore.bindExitTokenToMovement({
                    token: request.token_no,
                    requestType: kind,
                    requestId: request.id,
                    movementId: movement.movement_id,
                    gatekeeperId: gatekeeper_id,
                    gatekeeperName: gatekeeper_name
                });

                if (!bound.ok) {
                    return {
                        qrLedgerError: true,
                        qrMessage: bound.message
                    };
                }

                const returnQr = await qrTokenStore.issueReturnToken({
                    requestType: kind,
                    requestId: request.id,
                    studentId: movement.student_id,
                    rollNo: movement.roll_no,
                    movementId: movement.movement_id
                });

                return { movement, returnQr };
            }
        );

        if (newMovement.alreadyOut) {
            return res.status(400).json({
                success: false,
                message: "Student is already marked OUT."
            });
        }

        if (newMovement.qrUsed) {
            return res.status(400).json({
                success: false,
                message: newMovement.qrMessage || "This QR code has already been used."
            });
        }

        if (newMovement.qrLedgerError) {
            return res.status(500).json({
                success: false,
                message: newMovement.qrMessage || "Could not prepare the QR movement record."
            });
        }

        const movement = newMovement.movement;
        const display = buildDisplayRequest(kind, request);
        const roll = request.roll_no || student.roll_no;

        if (kind === "outpass") {
            await addOutpassExitNotifications({
                movement,
                request,
                student,
                display
            });
        } else {
            const noteBody =
                `${student.full_name} has exited the hostel. ` +
                `Out Time: ${movement.out_time} · ${display.request_type} · ` +
                `Expected Return: ${display.expected_return_time || "N/A"}`;

            await addNotification(
                "info",
                "Student Exited Hostel",
                noteBody,
                roll,
                "student"
            );

            await addNotification(
                "info",
                "Student Exited Hostel",
                `${student.full_name} (${roll}, Room ${movement.room_no}) has exited the hostel. ` +
                `${display.request_type} · Out: ${movement.out_time} · ` +
                `Expected Return: ${display.expected_return_time || "N/A"}`,
                roll,
                "warden"
            );
        }

        try {
            await sendReturnQrEmail(
                student,
                request,
                movement,
                newMovement.returnQr.qrDataUrl,
                newMovement.returnQr.inCode
            );
        } catch (emailError) {
            console.error("Return QR email error:", emailError);
            return res.status(500).json({
                success: false,
                message: "Student was marked OUT, but the return QR email could not be sent."
            });
        }

        return res.status(200).json({
            success: true,
            message: "Student marked OUT. The return QR was sent to the registered email.",
            movement,
            qr_mode: "email_return_qr"
        });
    } catch (error) {
        console.error("Student out error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// ------------------------------------------------------------
// POST /api/gatekeeper/student-in
// ------------------------------------------------------------

const studentIn = async (req, res) => {
    try {
        const {
            qr,
            gatekeeper_id,
            gatekeeper_name
        } = req.body;

        if (!qr) {
            return res.status(400).json({
                success: false,
                message: "QR/token value is required."
            });
        }

        const verification = await resolveScannedValue(qr);

        if (!verification.valid) {
            return res.status(400).json({
                success: false,
                message: verification.reason || "Invalid QR code."
            });
        }

        // DYNAMIC RETURN QR PATH
        if (verification.data.t === "return") {
            const preview = await qrTokenStore.previewToken(
                verification.data.tok
            );
            if (!preview.found || preview.status !== "ACTIVE") {
                return res.status(400).json({
                    success: false,
                    message: "QR Code Expired or Already Used."
                });
            }

            const tokenRow = preview.row;
            if (!String(tokenRow.movement_id || "").trim()) {
                return res.status(400).json({
                    success: false,
                    message: "This return QR is not linked to a movement."
                });
            }

            const { rows, idx, kind } = await findRequest(
                tokenRow.request_type,
                tokenRow.request_id
            );

            if (idx === -1) {
                return res.status(404).json({
                    success: false,
                    message: "Leave/Outpass request not found."
                });
            }

            const request = rows[idx];

            const student = await findStudentByIdOrRoll(
                tokenRow.student_id,
                tokenRow.roll_no
            );

            if (!student) {
                return res.status(404).json({
                    success: false,
                    message: "Student record not found."
                });
            }

            const movementResult = await withLock(
                movementsCsv,
                async () => {
                    const movements = await readCSV(movementsCsv);

                    const openIdx = findMovementByMovementId(
                        movements,
                        tokenRow.movement_id
                    );

                    if (openIdx === -1) {
                        return { notFound: true };
                    }

                    if (
                        String(movements[openIdx].status || "").toUpperCase() !== "OUT"
                    ) {
                        return { alreadyIn: true };
                    }

                    const currentMovement = movements[openIdx];
                    if (
                        String(currentMovement.request_type || "").toLowerCase() !==
                            String(tokenRow.request_type || "").toLowerCase() ||
                        String(currentMovement.request_id || "") !==
                            String(tokenRow.request_id || "") ||
                        !movementMatchesRequest(currentMovement, kind, request) ||
                        !matchesWhenPresent(tokenRow, request, "student_id") ||
                        !matchesWhenPresent(tokenRow, request, "roll_no") ||
                        (
                            tokenRow.student_id &&
                            currentMovement.student_id &&
                            String(currentMovement.student_id) !==
                                String(tokenRow.student_id)
                        ) ||
                        (
                            tokenRow.roll_no &&
                            currentMovement.roll_no &&
                            String(currentMovement.roll_no) !==
                                String(tokenRow.roll_no)
                        )
                    ) {
                        return { movementMismatch: true };
                    }

                    const redemption = await qrTokenStore.redeemToken({
                        token: verification.data.tok,
                        gatekeeperId: gatekeeper_id,
                        gatekeeperName: gatekeeper_name
                    });
                    if (!redemption.ok) {
                        return {
                            qrError: true,
                            qrMessage: redemption.message
                        };
                    }

                    const movement = await finalizeStudentIn({
                        movements,
                        openIdx,
                        gatekeeper_id,
                        gatekeeper_name,
                        student,
                        kind,
                        request
                    });

                    return { movement };
                }
            );

            if (movementResult.notFound) {
                return res.status(404).json({
                    success: false,
                    message: "Movement record not found."
                });
            }

            if (movementResult.alreadyIn) {
                return res.status(400).json({
                    success: false,
                    message: "Student is already marked IN."
                });
            }

            if (movementResult.movementMismatch) {
                return res.status(400).json({
                    success: false,
                    message: "This return QR is not linked to the current movement."
                });
            }

            if (movementResult.qrError) {
                return res.status(400).json({
                    success: false,
                    message: movementResult.qrMessage ||
                        "QR Code Expired or Already Used."
                });
            }

            return res.status(200).json({
                success: true,
                message: "Entry verified successfully.",
                movement: movementResult.movement
            });
        }

        // LEGACY SAME-QR OUT/IN PATH
        const {
            rt: requestType,
            rid: requestId,
            tk: tokenNo
        } = verification.data;

        const { rows, idx, kind } = await findRequest(
            requestType,
            requestId
        );

        if (idx === -1) {
            return res.status(404).json({
                success: false,
                message: "Leave/Outpass request not found."
            });
        }

        const request = rows[idx];

        if (String(request.token_no || "") !== String(tokenNo)) {
            return res.status(400).json({
                success: false,
                message: "Invalid QR code."
            });
        }

        const student = await findStudentByIdOrRoll(
            request.student_id,
            request.roll_no
        );

        if (!student) {
            return res.status(404).json({
                success: false,
                message: "Student record not found."
            });
        }

        const legacyResult = await withLock(
            movementsCsv,
            async () => {
                const {
                    movements,
                    idx: openIdx
                } = await findOpenMovement(kind, request);

                if (openIdx === -1) {
                    return { alreadyIn: true };
                }

                const movementId = movements[openIdx].movement_id;
                if (
                    await qrTokenStore.hasReturnTokenForMovement(movementId)
                ) {
                    return { dynamicQrRequired: true };
                }

                const consumed = await qrTokenStore.consumeExitTokenAfterIn({
                    token: request.token_no,
                    requestType: kind,
                    requestId: request.id,
                    movementId,
                    gatekeeperId: gatekeeper_id,
                    gatekeeperName: gatekeeper_name
                });

                if (!consumed.ok) {
                    return {
                        qrConsumeError: true,
                        qrMessage: consumed.message
                    };
                }

                const movement = await finalizeStudentIn({
                    movements,
                    openIdx,
                    gatekeeper_id,
                    gatekeeper_name,
                    student,
                    kind,
                    request
                });

                return { movement };
            }
        );

        if (legacyResult.dynamicQrRequired) {
            return res.status(400).json({
                success: false,
                message: "This movement requires its separate return QR."
            });
        }

        if (legacyResult.qrConsumeError) {
            console.error(
                "Could not consume same QR after IN:",
                legacyResult.qrMessage
            );

            return res.status(500).json({
                success: false,
                message: legacyResult.qrMessage ||
                    "Student returned, but QR could not be finalized."
            });
        }

        if (legacyResult.alreadyIn) {
            return res.status(400).json({
                success: false,
                message: "Student is already marked IN."
            });
        }

        return res.status(200).json({
            success: true,
            message: "Student marked IN.",
            movement: legacyResult.movement
        });
    } catch (error) {
        console.error("Student in error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// ------------------------------------------------------------
// GET /api/gatekeeper/student/:roll
// ------------------------------------------------------------


const searchStudent = async (req, res) => {
    try {
        const { roll } = req.params;

        const students = await readCSV(studentsCsv);
        const target = String(roll || "").trim().toLowerCase();

        const matches = students.filter(s =>
            String(s.roll_no || "").toLowerCase().includes(target) ||
            String(s.admission_no || "").toLowerCase().includes(target) ||
            String(s.full_name || "").toLowerCase().includes(target)
        );

        if (matches.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Student record not found."
            });
        }

        const movements = await readCSV(movementsCsv);
        const latestMovements = getLatestMovementByStudent(movements);

        const results = matches.slice(0, 20).map(s => {
            const rollKey = String(s.roll_no || "").trim().toLowerCase();
            const admissionKey = String(s.admission_no || "").trim().toLowerCase();

            const latestMove =
                latestMovements.get(rollKey) ||
                latestMovements.get(admissionKey);

            return {
                full_name: s.full_name,
                roll_no: s.roll_no,
                admission_no: s.admission_no,
                room_no: s.room_no || "Not Allocated",
                department: s.department || "",
                passport_photo: s.passport_photo || "",
                gate_status:
                    latestMove &&
                    String(latestMove.status || "").toUpperCase() === "OUT"
                        ? "OUT"
                        : "IN"
            };
        });

        return res.status(200).json({
            success: true,
            total: results.length,
            students: results
        });

    } catch (error) {
        console.error("Search student error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};


// ------------------------------------------------------------
// GET /api/gatekeeper/history
// ------------------------------------------------------------

const getHistory = async (req, res) => {
    try {
        const { q, roll, action, type, date } = req.query;

        let movements = await readCSV(movementsCsv);

        if (roll) {
            const target = roll.toLowerCase();

            movements = movements.filter(m =>
                String(m.roll_no || "").toLowerCase().includes(target)
            );
        }

        if (q) {
            const query = q.toLowerCase();

            movements = movements.filter(m =>
                String(m.name || "").toLowerCase().includes(query) ||
                String(m.roll_no || "").toLowerCase().includes(query)
            );
        }

        if (action) {
            movements = movements.filter(m =>
                String(m.status || "").toLowerCase() === action.toLowerCase()
            );
        }

        if (type) {
            movements = movements.filter(m =>
                String(m.request_type || "").toLowerCase() === type.toLowerCase()
            );
        }

        if (date) {
            movements = movements.filter(m =>
                String(m.out_date || "") === date
            );
        }

        movements.sort(
            (a, b) =>
                new Date(b.created_at || 0) -
                new Date(a.created_at || 0)
        );

        return res.status(200).json({
            success: true,
            total: movements.length,
            movements
        });
    } catch (error) {
        console.error("Get history error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// ------------------------------------------------------------
// GET /api/gatekeeper/currently-out
// ------------------------------------------------------------


const getCurrentlyOut = async (req, res) => {
    try {
        const movements = await readCSV(movementsCsv);

        const latestMovements = getLatestMovementByStudent(movements);

        const currentlyOut = Array.from(latestMovements.values()).filter(
            movement =>
                String(movement.status || "").toUpperCase() === "OUT"
        );

        currentlyOut.sort(
            (a, b) =>
                getMovementTimestamp(b) - getMovementTimestamp(a)
        );

        return res.status(200).json({
            success: true,
            total: currentlyOut.length,
            movements: currentlyOut
        });

    } catch (error) {
        console.error("Get currently-out error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// ------------------------------------------------------------
// GET /api/gatekeeper/stats
// ------------------------------------------------------------

const getStats = async (req, res) => {
    try {
        const movements = await readCSV(movementsCsv);

        const today = new Date().toISOString().split("T")[0];

     
const latestMovements = getLatestMovementByStudent(movements);

const currentlyOut = Array.from(latestMovements.values()).filter(
    m => String(m.status || "").toUpperCase() === "OUT"
).length;

const currentlyIn = Array.from(latestMovements.values()).filter(
    m => String(m.status || "").toUpperCase() === "IN"
).length;


        const todaysOut = movements.filter(
            m => m.out_date === today
        ).length;

        const todaysIn = movements.filter(
            m => m.out_date === today && m.in_time
        ).length;

        const [leaves, outpasses] = await Promise.all([
            readCSV(leaveCsv),
            readCSV(outpassCsv)
        ]);

        const activeLeave = leaves.filter(
            l =>
                String(l.status).toLowerCase() === "approved" &&
                isWithinValidityWindow("leave", l)
        ).length;

        const activeOutpass = outpasses.filter(
            o =>
                String(o.status).toLowerCase() === "approved" &&
                isWithinValidityWindow("outpass", o)
        ).length;

        return res.status(200).json({
            success: true,
            stats: {
                currently_out: currentlyOut,
                currently_in: currentlyIn,
                todays_out: todaysOut,
                todays_in: todaysIn,
                active_leave: activeLeave,
                active_outpass: activeOutpass
            }
        });
    } catch (error) {
        console.error("Get stats error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// ------------------------------------------------------------
// GET /api/gatekeeper/profile/:gatekeeper_id
// ------------------------------------------------------------

const getGatekeeperProfile = async (req, res) => {
    try {
        const gatekeeperId = String(req.params.gatekeeper_id || "").trim();
        if (!gatekeeperId) {
            return res.status(400).json({
                success: false,
                message: "Gatekeeper ID is required."
            });
        }

        const gatekeepers = await readCSV(gatekeeperCsv);
        const gatekeeper = gatekeepers.find(record =>
            String(record.gatekeeper_id || "").trim().toLowerCase() ===
            gatekeeperId.toLowerCase()
        );

        if (!gatekeeper) {
            return res.status(404).json({
                success: false,
                message: "Gatekeeper profile not found."
            });
        }

        return res.status(200).json({
            success: true,
            gatekeeper: {
                gatekeeper_id: gatekeeper.gatekeeper_id || "",
                full_name: gatekeeper.full_name || "",
                role: gatekeeper.role || "",
                shift: gatekeeper.shift || "",
                gate: gatekeeper.gate || "",
                phone_no: gatekeeper.phone_no || "",
                status: gatekeeper.status || ""
            }
        });
    } catch (error) {
        console.error("Get gatekeeper profile error:", error);
        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// ------------------------------------------------------------
// EXPORTS
// ------------------------------------------------------------

module.exports = {
    getGatekeeperProfile,
    verifyQr,
    studentOut,
    studentIn,
    searchStudent,
    getHistory,
    getCurrentlyOut,
    getStats,
    getLateDurationMinutes,
    markLateReturnAlertAsReturned
};
