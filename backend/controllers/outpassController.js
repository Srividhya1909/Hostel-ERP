
const {
    sendOutpassApprovalEmail
} = require("../services/emailService");

const path = require("path");

const {
    readCSV,
    writeCSV
} = require("../services/csvService");

const {
    outpassHeaders,
    notificationHeaders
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
const notifCsv = path.join(__dirname, "../database/notifications.csv");
const studentsCsv = path.join(__dirname, "../database/students.csv");
const movementsCsv = path.join(__dirname, "../database/movements.csv");
const qrTokensCsv = path.join(__dirname, "../database/qr_tokens.csv");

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
function getMovementReturnDateTime(movement, outpass) {
    const actualOutDateTime = parseDateTime(
        movement.out_date,
        movement.out_time
    );

    const expectedReturnTime =
        movement.expected_return || outpass.return_time;

    let expectedReturn = parseDateTime(
        movement.out_date,
        expectedReturnTime
    );

    if (!actualOutDateTime || !expectedReturn) {
        return null;
    }

    // Handle overnight outpasses.
    if (expectedReturn <= actualOutDateTime) {
        expectedReturn.setDate(
            expectedReturn.getDate() + 1
        );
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

async function checkLateOutpassAlerts() {
    if (lateOutpassCheckRunning) return;

    lateOutpassCheckRunning = true;

    try {
        const [
            outpasses,
            movements,
            students,
            qrTokens
        ] = await Promise.all([
            readCSV(outpassCsv),
            readCSV(movementsCsv),
            readCSV(studentsCsv),
            readCSV(qrTokensCsv)
        ]);

        // Identify movements that already have a scanned IN entry.
        const entryScannedMovements = new Set(
            qrTokens
                .filter(token =>
                    String(token.request_type || "")
                        .trim()
                        .toLowerCase() === "outpass" &&
                    String(token.status || "")
                        .trim()
                        .toLowerCase() === "used" &&
                    String(token.used_at || "").trim() &&
                    String(token.movement_id || "").trim()
                )
                .map(token => String(token.movement_id).trim())
        );

        const now = new Date();
        const pendingAlerts = [];

        for (const movement of movements) {

            // Only monitor students who have actually left
            // and have not yet scanned IN.
            if (
                String(movement.status || "")
                    .trim()
                    .toUpperCase() !== "OUT"
            ) {
                continue;
            }

            // Only monitor outpass movements.
            if (
                String(movement.request_type || "")
                    .trim()
                    .toLowerCase() !== "outpass"
            ) {
                continue;
            }

            if (!movement.movement_id) continue;

            // Find corresponding approved outpass.
            const outpass = outpasses.find(o =>
                String(o.id || "") ===
                    String(movement.request_id || "") &&
                String(o.status || "")
                    .trim()
                    .toLowerCase() === "approved"
            );

            if (!outpass) continue;

            const expectedReturn = getMovementReturnDateTime(
                movement,
                outpass
            );

            if (
                !expectedReturn ||
                expectedReturn.getTime() >= now.getTime()
            ) {
                continue;
            }

            const movementId = String(movement.movement_id);

            // Ignore movements with an already scanned IN entry.
            if (entryScannedMovements.has(movementId)) {
                continue;
            }

            const studentName =
                movement.name ||
                outpass.name ||
                "Student";

            const studentRoll =
                movement.roll_no ||
                outpass.roll_no ||
                outpass.student_id ||
                "";

            const studentIdentifiers = new Set([
                movement.student_id,
                movement.roll_no,
                outpass.student_id,
                outpass.roll_no
            ]
                .map(value =>
                    String(value || "").trim().toLowerCase()
                )
                .filter(Boolean)
            );

            const student = students.find(record =>
                [
                    record.admission_no,
                    record.student_id,
                    record.roll_no
                ].some(identifier =>
                    studentIdentifiers.has(
                        String(identifier || "").trim().toLowerCase()
                    )
                )
            );

            const alertText = [
                `Student Name: ${studentName}`,
                `Roll Number: ${studentRoll}`,
                `Department: ${student?.department || "Not available"}`,
                `Year: ${student?.year || "Not available"}`,
                `Room Number: ${movement.room_no || outpass.room_no || student?.room_no || "Not available"}`,
                `Expected Return Date and Time: ${expectedReturn.toLocaleString("en-IN")}`,
                `Current Date and Time: ${now.toLocaleString("en-IN")}`,
                `Late Duration: ${formatLateDuration(now.getTime() - expectedReturn.getTime())}`,
                "Current Status: Late Outpass Return",
                `Outpass ID: ${outpass.id}`,
                `Movement ID: ${movementId}`
            ].join("\n");

            pendingAlerts.push({
                movementId,
                studentRoll,
                alertText
            });
        }

        if (pendingAlerts.length) {
            await withLock(notifCsv, async () => {
                const notifs = await readCSV(notifCsv);

                let notificationsChanged = false;

                for (const alert of pendingAlerts) {
                    const existingAlert = notifs.find(n =>
                        String(n.title || "")
                            .startsWith("Late Outpass Return") &&
                        String(n.audience || "")
                            .trim()
                            .toLowerCase() === "warden" &&
                        String(n.text || "").includes(
                            `Movement ID: ${alert.movementId}`
                        )
                    );

                    if (existingAlert) {
                        if (existingAlert.text !== alert.alertText) {
                            existingAlert.text = alert.alertText;
                            notificationsChanged = true;
                        }

                        continue;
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
                        type: "alert",
                        title: "Late Outpass Return",
                        text: alert.alertText,
                        time: now.toISOString(),
                        read: "false",
                        roll: alert.studentRoll,
                        audience: "warden"
                    });

                    notificationsChanged = true;

                    console.log(
                        `Late outpass alert created for movement ${alert.movementId}`
                    );
                }

                if (notificationsChanged) {
                    await writeCSV(
                        notifCsv,
                        notificationHeaders,
                        notifs
                    );

                    console.log(
                        "Late outpass alerts saved successfully."
                    );
                }
            });
        }

    } catch (error) {
        console.error(
            "Late outpass alert check error:",
            error.message
        );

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

                const activeOutpass = outpasses.find(o => {
                    if (!belongsToSameStudent(o, identifiers)) {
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
        await checkLateOutpassAlerts();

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
        await checkLateOutpassAlerts();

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
        await checkLateOutpassAlerts();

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
    checkLateOutpassAlerts
};
