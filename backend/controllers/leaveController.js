const {
    sendLeaveApprovalEmail,
    sendLeaveRejectionEmail
} = require("../services/emailService");

const path = require("path");
const { returnedChecker } = require("../services/returnedRequests");
const { readCSV, writeCSV } = require("../services/csvService");
const { leaveHeaders, notificationHeaders } = require("../services/dbInit");
const { withLock } = require("../services/asyncLock");
const { buildQrPayload, generateQrDataUrl } = require("../services/qrService");
const { filterRowsByHostel } = require("../middleware/wardenHostelAccess");

const qrTokenStore = require("../services/qrTokenStore");

const leaveCsv = path.join(__dirname, "../database/leave_requests.csv");
const notifCsv = path.join(__dirname, "../database/notifications.csv");
const studentsCsv = path.join(__dirname, "../database/students.csv");
const movementsCsv = path.join(__dirname, "../database/movements.csv");
const failedLeaveEmailIds = new Set();

function normalizeStudentIdentifiers(values) {
    return new Set(
        (Array.isArray(values) ? values : [values])
            .map(value => String(value || "").trim().toLowerCase())
            .filter(Boolean)
    );
}

function recordMatchesStudent(record, identifiers) {
    return [record.student_id, record.roll_no].some(value =>
        identifiers.has(String(value || "").trim().toLowerCase())
    );
}

async function isStudentOutOnOutpass(studentIdentifiers) {
    const identifiers = normalizeStudentIdentifiers(studentIdentifiers);

    if (identifiers.size === 0) return false;

    const movements = await readCSV(movementsCsv);
    return movements.some(movement =>
        String(movement.request_type || "").trim().toLowerCase() === "outpass" &&
        String(movement.status || "").trim().toUpperCase() === "OUT" &&
        !String(movement.in_time || "").trim() &&
        recordMatchesStudent(movement, identifiers)
    );
}

function parseLeaveDate(value) {
    const raw = String(value || "").trim();
    let match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);

    if (match) {
        return new Date(
            Number(match[1]),
            Number(match[2]) - 1,
            Number(match[3])
        );
    }

    match = raw.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);

    if (match) {
        return new Date(
            Number(match[3]),
            Number(match[2]) - 1,
            Number(match[1])
        );
    }

    return null;
}

function getLocalDateKey(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
}

function getLeaveDays(startDate, endDate) {
    const start = Date.UTC(
        startDate.getFullYear(),
        startDate.getMonth(),
        startDate.getDate()
    );
    const end = Date.UTC(
        endDate.getFullYear(),
        endDate.getMonth(),
        endDate.getDate()
    );
    return Math.round((end - start) / 86400000) + 1;
}

function formatLeaveNotificationTimestamp(value) {
    const date = new Date(value || "");
    return Number.isNaN(date.getTime())
        ? "Not available"
        : date.toLocaleString("en-IN");
}

function isLeaveCurrentlyActive(leave) {
    const startDate = parseLeaveDate(leave.from_date);
    const endDate = parseLeaveDate(leave.to_date);

    if (!startDate || !endDate) return false;

    const today = getLocalDateKey(new Date());
    const start = getLocalDateKey(startDate);
    const end = getLocalDateKey(endDate);

    return start <= today && today <= end;
}

async function isStudentOnActiveLeave(studentIdentifiers) {
    const identifiers = normalizeStudentIdentifiers(studentIdentifiers);
    if (identifiers.size === 0) return false;

    const leaves = await readCSV(leaveCsv);
    return leaves.some(leave =>
        recordMatchesStudent(leave, identifiers) &&
        String(leave.status || "").trim().toLowerCase() === "approved" &&
        isLeaveCurrentlyActive(leave)
    );
}

function hasEarlyReturnNotificationForLeave(notifications, leave) {
    const leaveRoll = String(leave.roll_no || leave.student_id || "").trim().toLowerCase();
    const leaveId = String(leave.id || "").trim();

    return notifications.some(notification => {
        if (
            String(notification.title || "").trim().toLowerCase() !== "early return notification" ||
            String(notification.audience || "").trim().toLowerCase() !== "warden" ||
            String(notification.roll || "").trim().toLowerCase() !== leaveRoll
        ) {
            return false;
        }

        const leaveIdLine = String(notification.text || "")
            .split(/\r?\n/)
            .find(line => /^leave id\s*:/i.test(line));
        return Boolean(leaveIdLine) &&
            leaveIdLine.slice(leaveIdLine.indexOf(":") + 1).trim() === leaveId;
    });
}

// =====================================================
// NOTIFICATION HELPER
// =====================================================

async function addNotification(type, title, text, roll, audience, applicationId) {
    try {
        await withLock(notifCsv, async () => {
            const notifs = await readCSV(notifCsv);
            if (
                applicationId &&
                notifs.some(notification =>
                    String(notification.audience || "").toLowerCase() === "warden" &&
                    String(notification.title || "") === title &&
                    String(notification.text || "").includes(`Application ID: ${applicationId}`)
                )
            ) {
                return;
            }

            const nextId = String(
                notifs.reduce(
                    (max, n) => Math.max(max, parseInt(n.id || 0)),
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


// =====================================================
// POST /api/leave - APPLY LEAVE
// =====================================================

const applyLeave = async (req, res) => {
    try {
        const {
            student_id,
            admission_no,
            roll_no,
            name,
            room_no,
            from_date,
            to_date,
            reason
        } = req.body;

        const studentId = student_id || roll_no || admission_no || "";

        if (!studentId || !reason || !to_date) {
            return res.status(400).json({
                success: false,
                message: "Student ID, To Date, and Reason are required."
            });
        }

        if (await isStudentOutOnOutpass([studentId, roll_no, admission_no])) {
            return res.status(403).json({
                success: false,
                message: "Leave applications are unavailable while you are outside the hostel. A Gatekeeper must scan your return QR code before you can apply."
            });
        }

        const applicationFromDate = from_date || new Date().toISOString().split("T")[0];
        const requestedStart = parseLeaveDate(applicationFromDate);
        const requestedEnd = parseLeaveDate(to_date);

        if (!requestedStart || !requestedEnd || requestedEnd < requestedStart) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid leave date range."
            });
        }

        let studentName = name || "";
        let studentRoom = room_no || "";
        let studentRoll = roll_no || studentId;

        const students = await readCSV(studentsCsv);
        const stu = students.find(s =>
            String(s.admission_no || "").trim().toLowerCase() === studentId.trim().toLowerCase() ||
            String(s.roll_no || "").trim().toLowerCase() === studentId.trim().toLowerCase()
        );

        if (stu && (!studentName || !studentRoom)) {
            studentName = studentName || stu.full_name;
            studentRoom = studentRoom || stu.room_no || "Not Allocated";
            studentRoll = stu.roll_no || stu.admission_no;
        }

        const proofFile = req.file?.filename || req.body.proof || "";
        const identifiers = normalizeStudentIdentifiers([studentId, roll_no, admission_no]);
        const result = await withLock(leaveCsv, async () => {
            const leaves = await readCSV(leaveCsv);
            const pending = leaves.find(leave =>
                recordMatchesStudent(leave, identifiers) &&
                String(leave.status || "").trim().toLowerCase() === "pending"
            );

            if (pending) {
                return {
                    status: 400,
                    message: "You already have a pending leave request awaiting warden review."
                };
            }

            const isReturned = await returnedChecker("leave");

            const activeLeave = leaves.find(leave =>
                !isReturned(leave) &&
                recordMatchesStudent(leave, identifiers) &&
                String(leave.status || "").trim().toLowerCase() === "approved" &&
                isLeaveCurrentlyActive(leave)
            );

            if (activeLeave) {
                return {
                    status: 409,
                    message: "You already have an active approved leave."
                };
            }

            const overlappingLeave = leaves.find(leave => {
                if (
                    isReturned(leave) ||
                    !recordMatchesStudent(leave, identifiers) ||
                    String(leave.status || "").trim().toLowerCase() !== "approved"
                ) {
                    return false;
                }

                const existingStart = parseLeaveDate(leave.from_date);
                const existingEnd = parseLeaveDate(leave.to_date);
                return existingStart && existingEnd &&
                    requestedStart <= existingEnd && existingStart <= requestedEnd;
            });

            if (overlappingLeave) {
                return {
                    status: 409,
                    message: "Your requested dates overlap an existing approved leave."
                };
            }

            const nextId = String(
                leaves.reduce(
                    (max, leave) => Math.max(max, parseInt(leave.id || 0)),
                    0
                ) + 1
            );

            const newLeave = {
                id: nextId,
                student_id: studentId,
                name: studentName,
                roll_no: studentRoll,
                room_no: studentRoom,
                from_date: applicationFromDate,
                to_date,
                reason,
                proof: proofFile,
                status: "Pending",
                token_no: "",
                rejection_reason: "",
                approved_by: "",
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString()
            };

            leaves.unshift(newLeave);
            await writeCSV(leaveCsv, leaveHeaders, leaves);
            return { leave: newLeave };
        });

        if (result.status) {
            return res.status(result.status).json({
                success: false,
                message: result.message
            });
        }

        const newLeave = result.leave;

        const wardenNotificationText = [
            `Application ID: ${newLeave.id}`,
            `Student Name: ${studentName || "Not available"}`,
            `Roll Number: ${studentRoll || "Not available"}`,
            `Department: ${stu?.department || "Not available"}`,
            `Year: ${stu?.year || "Not available"}`,
            `Room Number: ${studentRoom || "Not available"}`,
            `Leave Start Date: ${requestedStart.toLocaleDateString("en-IN")}`,
            `Leave End Date: ${requestedEnd.toLocaleDateString("en-IN")}`,
            `Number of Leave Days: ${getLeaveDays(requestedStart, requestedEnd)}`,
            `Reason for Leave: ${reason}`,
            `Application Submission Date and Time: ${formatLeaveNotificationTimestamp(newLeave.created_at)}`
        ].join("\n");

        await addNotification(
            "info",
            "New Leave Application",
            wardenNotificationText,
            studentRoll,
            "warden",
            newLeave.id
        );

        await addNotification(
            "info",
            "Leave Submitted",
            "Your leave request has been submitted and is awaiting warden approval.",
            studentRoll,
            "student"
        );

        return res.status(201).json({
            success: true,
            message: "Leave application submitted successfully.",
            leave: newLeave
        });

    } catch (error) {
        console.error("Apply leave error:", error);
        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};


// =====================================================
// GET /api/leave - GET ALL LEAVES
// =====================================================

const getAllLeaves = async (req, res) => {
    try {
        const { status, student_id, q } = req.query;

        let leaves = await readCSV(leaveCsv);

        if (status) {
            leaves = leaves.filter(l =>
                String(l.status || "").toLowerCase() === status.toLowerCase()
            );
        }

        if (student_id) {
            const sid = student_id.toLowerCase();

            leaves = leaves.filter(l =>
                String(l.student_id || "").toLowerCase() === sid ||
                String(l.roll_no || "").toLowerCase() === sid
            );
        }

        if (q) {
            const query = q.toLowerCase();

            leaves = leaves.filter(l =>
                String(l.name || "").toLowerCase().includes(query) ||
                String(l.roll_no || "").toLowerCase().includes(query) ||
                String(l.reason || "").toLowerCase().includes(query)
            );
        }

        return res.status(200).json({
            success: true,
            total: leaves.length,
            leaves
        });

    } catch (error) {
        console.error("Get all leaves error:", error);
        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};


// =====================================================
// GET /api/leave/pending
// =====================================================

const getPendingLeaves = async (req, res) => {
    try {
        const leaves = await readCSV(leaveCsv);

        const pending = leaves.filter(l =>
            String(l.status || "").toLowerCase() === "pending"
        );

        return res.status(200).json({
            success: true,
            total: pending.length,
            leaves: pending
        });

    } catch (error) {
        console.error("Get pending leaves error:", error);
        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};


// =====================================================
// GET /api/leave/student/:id
// =====================================================

const getStudentLeaves = async (req, res) => {
    try {
        const { id } = req.params;

        const targetId = String(id || "").trim().toLowerCase();

        const leaves = await readCSV(leaveCsv);

        const identifiers = normalizeStudentIdentifiers(targetId);
        const studentLeaves = leaves.filter(leave =>
            recordMatchesStudent(leave, identifiers)
        );
        const notifications = await readCSV(notifCsv);
        const isReturned = await returnedChecker("leave");
        const leavesWithNotificationStatus = studentLeaves.map(leave => ({
            ...leave,
            returned: isReturned(leave),
            early_return_submitted: hasEarlyReturnNotificationForLeave(notifications, leave)
        }));

        return res.status(200).json({
            success: true,
            total: leavesWithNotificationStatus.length,
            leaves: leavesWithNotificationStatus
        });

    } catch (error) {
        console.error("Get student leaves error:", error);
        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

const getStudentLeaveAccess = async (req, res) => {
    try {
        const studentId = String(req.params.id || "").trim();
        if (!studentId) {
            return res.status(400).json({
                success: false,
                message: "Student ID is required."
            });
        }

        const identifiers = normalizeStudentIdentifiers(studentId);
        const leaves = await readCSV(leaveCsv);
        const studentLeaves = leaves.filter(leave =>
            recordMatchesStudent(leave, identifiers)
        );
        const activeOutpass = await isStudentOutOnOutpass(studentId);
        const isReturned = await returnedChecker("leave");
        const activeLeave = studentLeaves.some(leave =>
            !isReturned(leave) &&
            String(leave.status || "").trim().toLowerCase() === "approved" &&
            isLeaveCurrentlyActive(leave)
        );
        const pendingLeave = studentLeaves.some(leave =>
            String(leave.status || "").trim().toLowerCase() === "pending"
        );
        return res.status(200).json({
            success: true,
            activeOutpass,
            activeLeave,
            pendingLeave
        });
    } catch (error) {
        console.error("Get student leave access error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to verify the student's hostel entry status."
        });
    }
};


// =====================================================
// PATCH /api/leave/:id - APPROVE / REJECT LEAVE
// =====================================================

const updateLeaveStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { status, rejection_reason, reason, approved_by } = req.body;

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
                message: "Invalid status."
            });
        }

        const result = await withLock(leaveCsv, async () => {
            const leaves = await readCSV(leaveCsv);

            const idx = leaves.findIndex(
                leave => String(leave.id || "") === String(id)
            );

            if (idx === -1) {
                return { notFound: true };
            }

            // Preserve MAIN hostel-based authorization.
            if (!(await filterRowsByHostel(req, [leaves[idx]])).length) {
                return { forbidden: true };
            }

            const leave = leaves[idx];

            const previousStatus = String(leave.status || "")
                .trim()
                .toLowerCase();

            const transitioned =
                previousStatus !== normStatus.toLowerCase();

            leave.status = normStatus;
            leave.approved_by = approved_by || "Warden";
            leave.updated_at = new Date().toISOString();

            if (normStatus === "Approved") {
                if (transitioned) {
                    const decisionAt = new Date().toISOString();
                    leave.approved_at = decisionAt;

                    const dateStr = decisionAt
                        .slice(2, 10)
                        .replace(/-/g, "");

                    const randomCode = Math.floor(
                        100 + Math.random() * 900
                    );

                    leave.token_no = `LEV-${dateStr}-${randomCode}`;
                    leave.rejection_reason = "";

                    await addNotification(
                        "success",
                        "Leave Approved",
                        `Your Leave Request has been approved by the Warden. Token: ${leave.token_no}`,
                        leave.roll_no || leave.student_id,
                        "student"
                    );
                }
            } else {
                leave.rejection_reason =
                    rejection_reason ||
                    reason ||
                    "Rejected by Warden";

                leave.token_no = "";

                if (transitioned) {
                    await addNotification(
                        "alert",
                        "Leave Rejected",
                        `Your Leave Request was rejected: ${leave.rejection_reason}`,
                        leave.roll_no || leave.student_id,
                        "student"
                    );
                }
            }

            await writeCSV(leaveCsv, leaveHeaders, leaves);

            const emailKey = `${id}:${normStatus}`;

            return {
                leave: { ...leave },
                sendEmail:
                    transitioned || failedLeaveEmailIds.has(emailKey),
                emailKey
            };
        });

        if (result.notFound) {
            return res.status(404).json({
                success: false,
                message: "Leave request not found."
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

        if (result.sendEmail) {
            try {
                const students = await readCSV(studentsCsv);

                const student = students.find(record =>
                    String(record.admission_no || "")
                        .trim()
                        .toLowerCase() ===
                        String(result.leave.student_id || "")
                            .trim()
                            .toLowerCase() ||
                    String(record.roll_no || "")
                        .trim()
                        .toLowerCase() ===
                        String(result.leave.roll_no || "")
                            .trim()
                            .toLowerCase()
                );

                if (!student || !student.email) {
                    throw new Error("Student email is missing.");
                }

                if (normStatus === "Approved") {
                    let qrDataUrl = null;

                    // Preserve MAIN QR generation and fallback workflow.
                    try {
                        const qrPayload = buildQrPayload({
                            requestType: "leave",
                            requestId: result.leave.id,
                            tokenNo: result.leave.token_no
                        });

                        qrDataUrl = await generateQrDataUrl(qrPayload);

                        try {
                            const issuedExit =
                                await qrTokenStore.issueExitToken({
                                    requestType: "leave",
                                    requestId: result.leave.id,
                                    studentId: student.admission_no,
                                    rollNo: student.roll_no,
                                    tokenNo: result.leave.token_no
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
                            "Could not generate leave QR code:",
                            qrError.message
                        );
                    }

                    await sendLeaveApprovalEmail(
                        student,
                        result.leave,
                        qrDataUrl
                    );

                } else {
                    await sendLeaveRejectionEmail(
                        student,
                        result.leave
                    );
                }

                failedLeaveEmailIds.delete(result.emailKey);
                emailSent = true;

            } catch (emailError) {
                failedLeaveEmailIds.add(result.emailKey);

                console.error(
                    "Could not send leave status email:",
                    {
                        code: emailError.code || null,
                        command: emailError.command || null,
                        responseCode: emailError.responseCode || null
                    }
                );

                emailSent = false;

                emailErrorMessage =
                    emailError.code === "EAUTH"
                        ? "Gmail rejected the configured credentials."
                        : "The status email or its QR code could not be delivered.";
            }
        }

        const message = emailSent === false
            ? `Leave request ${normStatus.toLowerCase()} successfully, but ${emailErrorMessage} Check email settings and retry the status request.`
            : `Leave request ${normStatus.toLowerCase()} successfully.`;

        return res.status(200).json({
            success: true,
            message,
            leave: result.leave,
            ...(emailSent !== undefined ? { emailSent } : {})
        });

    } catch (error) {
        console.error("Update leave status error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

const requestLeaveExtension = async (req, res) => {
    return withLock(leaveCsv, async () => {
    try {
        const { id } = req.params;

        const {
            student_id,
            reason,
            new_return_date
        } = req.body;

        if (!student_id || !reason || !new_return_date) {
            return res.status(400).json({
                success: false,
                message: "Student ID, extension reason and new return date are required."
            });
        }

        // Validate date format and actual date

        if (!/^\d{4}-\d{2}-\d{2}$/.test(new_return_date)) {
            return res.status(400).json({
                success: false,
                message: "Invalid date format. Use YYYY-MM-DD."
            });
        }

       const [year, month, day] = new_return_date.split("-").map(Number);

const parsedDate = new Date(year, month - 1, day);

if (
    parsedDate.getFullYear() !== year ||
    parsedDate.getMonth() !== month - 1 ||
    parsedDate.getDate() !== day
) {
    return res.status(400).json({
        success: false,
        message: "Please provide a valid return date."
    });
}

        const leaves = await readCSV(leaveCsv);

        const idx = leaves.findIndex(l =>
            String(l.id || "") === String(id)
        );

        if (idx === -1) {
            return res.status(404).json({
                success: false,
                message: "Leave request not found."
            });
        }

        const leave = leaves[idx];

        const requestedStudent = String(student_id).trim().toLowerCase();

        const leaveStudent = String(leave.student_id || "").trim().toLowerCase();
        const leaveRoll = String(leave.roll_no || "").trim().toLowerCase();

        if (
            requestedStudent !== leaveStudent &&
            requestedStudent !== leaveRoll
        ) {
            return res.status(403).json({
                success: false,
                message: "You are not authorized to extend this leave."
            });
        }

        if (await isStudentOutOnOutpass([student_id, leave.student_id, leave.roll_no])) {
            return res.status(403).json({
                success: false,
                message: "Leave changes are unavailable while you are outside the hostel. A Gatekeeper must scan your return QR code first."
            });
        }

        if (String(leave.status || "").toLowerCase() !== "approved") {
            return res.status(400).json({
                success: false,
                message: "Only approved leave requests can be extended."
            });
        }
 

        const isReturned = await returnedChecker("leave");
        if (isReturned(leave)) {
            return res.status(400).json({
                success: false,
                message: "You have already returned from this leave, so it cannot be extended."
            });
        }

        if (!isLeaveCurrentlyActive(leave)) {
            return res.status(400).json({
                success: false,
                message: "Leave extension is available only during the approved leave period."
            });
        }

        if (
            String(leave.extension_requested_at || "").trim() ||
            String(leave.extension_status || "").trim()
        ) {
            return res.status(409).json({
                success: false,
                message: "Only one extension request is allowed for each leave."
            });
        }

      const currentReturnDate = parseLeaveDate(leave.to_date);
const requestedReturnDate = parseLeaveDate(new_return_date);

if (
    !currentReturnDate ||
    !requestedReturnDate ||
    requestedReturnDate <= currentReturnDate
) {
    return res.status(400).json({
        success: false,
        message: "The new return date must be later than the current return date."
    });
}

        leave.extension_status = "Pending";
        leave.extension_reason = String(reason).trim();
        leave.extension_to_date = new_return_date;
        leave.extension_requested_at = new Date().toISOString();
        leave.extension_reviewed_at = "";
        leave.extension_reviewed_by = "";
        leave.extension_rejection_reason = "";
        leave.updated_at = new Date().toISOString();

        await writeCSV(leaveCsv, leaveHeaders, leaves);

        await addNotification(
            "info",
            "Leave Extension Request",
            `${leave.name || student_id} (${leave.roll_no || student_id}) requested a leave extension until ${new_return_date}. Reason: ${reason}`,
            "",
            "warden"
        );

        await addNotification(
            "info",
            "Extension Request Submitted",
            `Your leave extension request until ${new_return_date} has been sent to the Warden.`,
            leave.roll_no || leave.student_id,
            "student"
        );

        return res.status(200).json({
            success: true,
            message: "Leave extension request submitted successfully.",
            leave
        });

    } catch (error) {
        console.error("Request leave extension error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
    });
};


// =====================================================
// PATCH /api/leave/:id/extension
// WARDEN APPROVES / REJECTS EXTENSION
// =====================================================

const reviewLeaveExtension = async (req, res) => {
    try {
        const { id } = req.params;

        const {
            status,
            rejection_reason,
            reviewed_by
        } = req.body;

        if (!status) {
            return res.status(400).json({
                success: false,
                message: "Status is required (Approved / Rejected)."
            });
        }

        const normStatus =
            String(status).charAt(0).toUpperCase() +
            String(status).slice(1).toLowerCase();

        if (!["Approved", "Rejected"].includes(normStatus)) {
            return res.status(400).json({
                success: false,
                message: "Status must be Approved or Rejected."
            });
        }

        const leaves = await readCSV(leaveCsv);

        const idx = leaves.findIndex(
            l => String(l.id || "") === String(id)
        );

        if (idx === -1) {
            return res.status(404).json({
                success: false,
                message: "Leave request not found."
            });
        }

        const leave = leaves[idx];

        if (String(leave.extension_status || "").toLowerCase() !== "pending") {
            return res.status(400).json({
                success: false,
                message: "No pending extension request found for this leave."
            });
        }

        leave.extension_status = normStatus;
        leave.extension_reviewed_at = new Date().toISOString();
        leave.extension_reviewed_by = reviewed_by || "Warden";
        leave.updated_at = new Date().toISOString();

        if (normStatus === "Approved") {

            // Update the actual leave return date only after approval

            leave.to_date = leave.extension_to_date;
            leave.extension_rejection_reason = "";

            await addNotification(
                "success",
                "Leave Extension Approved",
                `Your leave extension has been approved. Your new return date is ${leave.to_date}.`,
                leave.roll_no || leave.student_id,
                "student"
            );

        } else {

            leave.extension_rejection_reason =
                rejection_reason || "Rejected by Warden";

            await addNotification(
                "alert",
                "Leave Extension Rejected",
                `Your leave extension request was rejected. Reason: ${leave.extension_rejection_reason}. Your original return date remains ${leave.to_date}.`,
                leave.roll_no || leave.student_id,
                "student"
            );
        }

        await writeCSV(leaveCsv, leaveHeaders, leaves);

        return res.status(200).json({
            success: true,
            message: `Leave extension ${normStatus.toLowerCase()} successfully.`,
            leave
        });

    } catch (error) {
        console.error("Review leave extension error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};


// =====================================================
// EXPORT CONTROLLERS
// =====================================================

module.exports = {
    applyLeave,
    getAllLeaves,
    getPendingLeaves,
    getStudentLeaves,
    getStudentLeaveAccess,
    updateLeaveStatus,
    requestLeaveExtension,
    reviewLeaveExtension,
    isStudentOutOnOutpass,
    isStudentOnActiveLeave,
    hasEarlyReturnNotificationForLeave
};