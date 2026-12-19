
const {
    sendOutpassApprovalEmail
} = require("../services/emailService");

const path = require("path");
const fs = require("fs");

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

const qrTokenStore = require("../services/qrTokenStore");
const { filterRowsByHostel } = require("../middleware/wardenHostelAccess");
const outpassCsv = path.join(__dirname, "../database/outpass_requests.csv");
const notifCsv = path.join(__dirname, "../database/notifications.csv");
const studentsCsv = path.join(__dirname, "../database/students.csv");
const movementsCsv = path.join(__dirname, "../database/movements.csv");

// Prevent overlapping checker executions.
let lateOutpassCheckRunning = false;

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

// Calculate deadline using the actual gate OUT movement.
function getMovementReturnDateTime(movement, outpass) {
    const actualOutDateTime = parseDateTime(
        movement.out_date,
        movement.out_time
    );

    // Prefer the expected return time saved in movements.csv.
    // Fall back to the approved outpass return time.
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

async function addNotification(type, title, text, roll, audience) {
    try {
        const notifs = await readCSV(notifCsv);

        const nextId = String(
            notifs.reduce(
                (max, n) => Math.max(
                    max,
                    parseInt(n.id || 0, 10) || 0
                ),
                0
            ) + 1
        );

        const newNotif = {
            id: nextId,
            type: type || "info",
            title: title || "",
            text: text || "",
            time: new Date().toISOString(),
            read: "false",
            roll: roll || "",
            audience: audience || "warden"
        };

        notifs.unshift(newNotif);

        await writeCSV(
            notifCsv,
            notificationHeaders,
            notifs
        );

    } catch (e) {
        console.warn(
            "Could not write notification:",
            e.message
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
        const outpasses = await readCSV(outpassCsv);
        const movements = await readCSV(movementsCsv);
        const notifs = await readCSV(notifCsv);

        const now = new Date();

        let notificationsChanged = false;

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

            // Find the corresponding approved outpass.
            const outpass = outpasses.find(o =>
                String(o.id || "") ===
                    String(movement.request_id || "") &&
                String(o.status || "")
                    .trim()
                    .toLowerCase() === "approved"
            );

            if (!outpass) continue;

            // Calculate expected return deadline.
            const expectedReturn = getMovementReturnDateTime(
                movement,
                outpass
            );

            if (!expectedReturn || expectedReturn > now) {
                continue;
            }

            const movementId = String(movement.movement_id);

            // Prevent duplicate alerts for the same movement.
            const alreadyAlerted = notifs.some(n =>
                String(n.title || "")
                    .startsWith("Late Outpass Return") &&
                String(n.audience || "")
                    .trim()
                    .toLowerCase() === "warden" &&
                String(n.text || "").includes(
                    `Movement ID: ${movementId}`
                )
            );

            if (alreadyAlerted) continue;

            const studentName =
                movement.name ||
                outpass.name ||
                "Student";

            const studentRoll =
                movement.roll_no ||
                outpass.roll_no ||
                outpass.student_id ||
                "";

            const expectedDate =
                expectedReturn.toLocaleDateString("en-IN");

            const expectedTime = formatTime12Hour(
                movement.expected_return ||
                outpass.return_time
            );

            const alertText =
                `${studentName} (${studentRoll}) has not returned to the hostel after the approved outpass deadline. ` +
                `Expected return: ${expectedTime} on ${expectedDate}. ` +
                `Outpass ID: ${outpass.id}. ` +
                `Movement ID: ${movementId}`;

            const nextId = String(
                notifs.reduce(
                    (max, n) => Math.max(
                        max,
                        parseInt(n.id || 0, 10) || 0
                    ),
                    0
                ) + 1
            );

            const newNotif = {
                id: nextId,
                type: "alert",
                title: "Late Outpass Return",
                text: alertText,
                time: now.toISOString(),
                read: "false",
                roll: studentRoll,
                audience: "warden"
            };

            notifs.unshift(newNotif);

            notificationsChanged = true;

            console.log(
                `Late outpass alert created for movement ${movementId}`
            );
        }

        // Save all newly created alerts together.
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

        if (requestedReturnDateTime <= requestedOutDateTime) {
            requestedReturnDateTime.setDate(
                requestedReturnDateTime.getDate() + 1
            );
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
                message: "Expected return time must be after the outpass time."
            });
        }

        const outpasses = await readCSV(outpassCsv);

        let studentName = name || "";
        let studentRoom = room_no || "";
        let studentRoll = roll_no || studentId;
        let studentAdmissionNo = admission_no || studentId;

        const students = await readCSV(studentsCsv);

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

        const pending = outpasses.find(o =>
            belongsToSameStudent(o, identifiers) &&
            String(o.status || "").toLowerCase() === "pending"
        );

        if (pending) {
            return res.status(400).json({
                success: false,
                message: "You already have a pending outpass request awaiting warden review."
            });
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
            return res.status(400).json({
                success: false,
                message: `You can apply for your next outpass only after your previous outpass ends at ${activeOutpass.return_time}.`
            });
        }

        const proofFile =
            req.file?.filename || req.body.proof || "";

        const nextId = String(
            outpasses.reduce(
                (max, o) => Math.max(
                    max,
                    parseInt(o.id || 0, 10) || 0
                ),
                0
            ) + 1
        );

        const newOutpass = {
            id: nextId,
            student_id: studentId,
            admission_no: studentAdmissionNo,
            name: studentName,
            roll_no: studentRoll,
            room_no: studentRoom,
            out_date: out_date,
            out_time: out_time,
            return_time: return_time,
            purpose: purposeText,
            proof: proofFile,
            status: "Pending",
            token_no: "",
            rejection_reason: "",
            approved_by: "",
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };

        outpasses.unshift(newOutpass);

        await writeCSV(
            outpassCsv,
            outpassHeaders,
            outpasses
        );

        await addNotification(
            "info",
            "New Outpass Request Received",
            `${studentName} (${studentRoll}) requested outpass until ${return_time}. Purpose: ${purposeText}`,
            studentRoll,
            "warden"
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
            outpass: newOutpass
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
        outpasses = await filterRowsByHostel(req, outpasses);

        if (status) { outpasses.filter(o =>
                String(o.status || "").toLowerCase() ===
                status.toLowerCase()
            );
        }

        if (student_id) {
            const sid = student_id.toLowerCase();

            outpasses = outpasses.filter(o =>
                String(o.student_id || "").toLowerCase() === sid ||
                String(o.roll_no || "").toLowerCase() === sid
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
            outpasses: outpasses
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

        const outpasses = await filterRowsByHostel(req, await readCSV(outpassCsv));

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
        const {
            id
        } = req.params;

        const {
            status,
            rejection_reason,
            reason,
            approved_by
        } = req.body;

        if (!status) {
            return res.status(400).json({
                success: false,
                message: "Status is required (Approved / Rejected)."
            });
        }

        const outpasses = await readCSV(outpassCsv);

        const idx = outpasses.findIndex(o =>
            String(o.id || "") === String(id)
        );

        if (idx === -1) {
            return res.status(404).json({
                success: false,
                message: "Outpass request not found."
            });
        }

                if (!(await filterRowsByHostel(req, [outpasses[idx]])).length) {
            return res.status(403).json({
                success: false,
                message: "This request does not belong to your hostel."
            });
        }

        const normStatus =
            status.charAt(0).toUpperCase() +
            status.slice(1).toLowerCase();

        outpasses[idx].status = normStatus;

        outpasses[idx].status = normStatus;
        outpasses[idx].approved_by = approved_by || "Warden";
        const decisionAt = new Date().toISOString();
        outpasses[idx].updated_at = decisionAt;

        if (normStatus === "Approved") {
            outpasses[idx].approved_at = decisionAt;

            const dateStr = new Date()
                .toISOString()
                .slice(2, 10)
                .replace(/-/g, "");

            const randomCode = Math.floor(
                100 + Math.random() * 900
            );

            outpasses[idx].token_no =
                `OTP-${dateStr}-${randomCode}`;

            outpasses[idx].rejection_reason = "";

            await addNotification(
                "success",
                "Outpass Approved",
                `Your Outpass Request has been approved by the Warden. Token: ${outpasses[idx].token_no}`,
                outpasses[idx].roll_no || outpasses[idx].student_id,
                "student"
            );

            try {
                const students = await readCSV(studentsCsv);

                const student = students.find(s =>
                    String(s.admission_no || "")
                        .trim()
                        .toLowerCase() ===
                    String(outpasses[idx].student_id || "")
                        .trim()
                        .toLowerCase()
                    ||
                    String(s.roll_no || "")
                        .trim()
                        .toLowerCase() ===
                    String(outpasses[idx].roll_no || "")
                        .trim()
                        .toLowerCase()
                );

                if (student && student.email) {
                    let qrDataUrl = null;

                    try {
                        const qrPayload = buildQrPayload({
                            requestType: "outpass",
                            requestId: outpasses[idx].id,
                            tokenNo: outpasses[idx].token_no
                        });

                        qrDataUrl = await generateQrDataUrl(
                            qrPayload
                        );

                        try {
                            const issuedExit =
                                await qrTokenStore.issueExitToken({
                                    requestType: "outpass",
                                    requestId: outpasses[idx].id,
                                    studentId: student.admission_no,
                                    rollNo: student.roll_no,
                                    tokenNo: outpasses[idx].token_no
                                });

                            qrDataUrl = issuedExit.qrDataUrl;

                        } catch (ledgerError) {
                            console.error(
                                "Could not register single-use exit QR:",
                                ledgerError.message
                            );
                        }

                    } catch (qrError) {
                        console.error(
                            "Could not generate outpass QR code:",
                            qrError.message
                        );
                    }

                    sendOutpassApprovalEmail(
                        student,
                        outpasses[idx],
                        qrDataUrl
                    ).then(() => {
                        console.log(
                            `Outpass approval email sent to ${student.email}`
                        );
                    }).catch(emailError => {
                        console.error(
                            "Could not send outpass approval email:",
                            emailError.message
                        );
                    });

                } else {
                    console.warn(
                        "Student email not found. Outpass email was not sent."
                    );
                }

            } catch (emailError) {
                console.error(
                    "Could not send outpass approval email:",
                    emailError.message
                );
            }

        } else if (normStatus === "Rejected") {

            outpasses[idx].rejection_reason =
                rejection_reason || reason || "Rejected by Warden";

            outpasses[idx].token_no = "";

            await addNotification(
                "alert",
                "Outpass Rejected",
                `Your Outpass Request was rejected: ${outpasses[idx].rejection_reason}`,
                outpasses[idx].roll_no || outpasses[idx].student_id,
                "student"
            );
        }

        await writeCSV(
            outpassCsv,
            outpassHeaders,
            outpasses
        );

        return res.status(200).json({
            success: true,
            message: `Outpass request ${normStatus.toLowerCase()} successfully.`,
            outpass: outpasses[idx]
        });

    } catch (error) {
        console.error("Update outpass status error:", error);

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
