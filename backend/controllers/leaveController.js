
const {
    sendLeaveApprovalEmail,
    sendLeaveRejectionEmail
} = require("../services/emailService");

const path = require("path");
const { readCSV, writeCSV } = require("../services/csvService");
const { leaveHeaders, notificationHeaders } = require("../services/dbInit");

const { buildQrPayload, generateQrDataUrl } = require("../services/qrService");
const qrTokenStore = require("../services/qrTokenStore");
const { filterRowsByHostel } = require("../middleware/wardenHostelAccess");
const leaveCsv = path.join(__dirname, "../database/leave_requests.csv");
const notifCsv = path.join(__dirname, "../database/notifications.csv");
const studentsCsv = path.join(__dirname, "../database/students.csv");


// =====================================================
// NOTIFICATION HELPER
// =====================================================

async function addNotification(type, title, text, roll, audience) {
    try {
        const notifs = await readCSV(notifCsv);

        const nextId = String(
            notifs.reduce(
                (max, n) => Math.max(max, parseInt(n.id || 0)),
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

        await writeCSV(notifCsv, notificationHeaders, notifs);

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

        const leaves = await readCSV(leaveCsv);

        const pending = leaves.find(l =>
            String(l.student_id || l.roll_no || "").trim().toLowerCase() ===
            studentId.trim().toLowerCase() &&
            String(l.status || "").toLowerCase() === "pending"
        );

        if (pending) {
            return res.status(400).json({
                success: false,
                message: "You already have a pending leave request awaiting warden review."
            });
        }

        let studentName = name || "";
        let studentRoom = room_no || "";
        let studentRoll = roll_no || studentId;

        if (!studentName || !studentRoom) {
            const students = await readCSV(studentsCsv);

            const stu = students.find(s =>
                String(s.admission_no || "").trim().toLowerCase() === studentId.trim().toLowerCase() ||
                String(s.roll_no || "").trim().toLowerCase() === studentId.trim().toLowerCase()
            );

            if (stu) {
                studentName = studentName || stu.full_name;
                studentRoom = studentRoom || stu.room_no || "Not Allocated";
                studentRoll = stu.roll_no || stu.admission_no;
            }
        }

        const proofFile = req.file?.filename || req.body.proof || "";

        const nextId = String(
            leaves.reduce(
                (max, l) => Math.max(max, parseInt(l.id || 0)),
                0
            ) + 1
        );

        const newLeave = {
            id: nextId,
            student_id: studentId,
            name: studentName,
            roll_no: studentRoll,
            room_no: studentRoom,
            from_date: from_date || new Date().toISOString().split("T")[0],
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

        await addNotification(
            "info",
            "New Leave Request Received",
            `${studentName} (${studentRoll}) applied for leave until ${to_date}. Reason: ${reason}`,
            studentRoll,
            "warden"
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
        leaves = await filterRowsByHostel(req, leaves);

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
        const leaves = await filterRowsByHostel(req, await readCSV(leaveCsv));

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

        const studentLeaves = leaves.filter(l =>
            String(l.student_id || "").trim().toLowerCase() === targetId ||
            String(l.roll_no || "").trim().toLowerCase() === targetId
        );

        return res.status(200).json({
            success: true,
            total: studentLeaves.length,
            leaves: studentLeaves
        });

    } catch (error) {
        console.error("Get student leaves error:", error);
        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};


// =====================================================
// PATCH /api/leave/:id - APPROVE / REJECT LEAVE
// =====================================================

const updateLeaveStatus = async (req, res) => {
    try {
        const { id } = req.params;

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
        if (!(await filterRowsByHostel(req, [leaves[idx]])).length) {
            return res.status(403).json({
                success: false,
                message: "This request does not belong to your hostel."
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

        leaves[idx].status = normStatus;
        leaves[idx].approved_by = approved_by || "Warden";
        const decisionAt = new Date().toISOString();
        leaves[idx].updated_at = decisionAt;

        // APPROVED

        if (normStatus === "Approved") {
            leaves[idx].approved_at = decisionAt;

            const dateStr = new Date()
                .toISOString()
                .slice(2, 10)
                .replace(/-/g, "");

            const randomCode = Math.floor(100 + Math.random() * 900);

            leaves[idx].token_no = `LEV-${dateStr}-${randomCode}`;
            leaves[idx].rejection_reason = "";

            await addNotification(
                "success",
                "Leave Approved",
                `Your Leave Request has been approved by the Warden. Token: ${leaves[idx].token_no}`,
                leaves[idx].roll_no || leaves[idx].student_id,
                "student"
            );

            try {
                const students = await readCSV(studentsCsv);

                const student = students.find(s =>
                    String(s.admission_no || "").trim().toLowerCase() ===
                    String(leaves[idx].student_id || "").trim().toLowerCase()
                    ||
                    String(s.roll_no || "").trim().toLowerCase() ===
                    String(leaves[idx].roll_no || "").trim().toLowerCase()
                );

                if (student && student.email) {

                    let qrDataUrl = null;

                    try {
                        const qrPayload = buildQrPayload({
                            requestType: "leave",
                            requestId: leaves[idx].id,
                            tokenNo: leaves[idx].token_no
                        });

                        qrDataUrl = await generateQrDataUrl(qrPayload);

                        try {
                            const issuedExit = await qrTokenStore.issueExitToken({
                                requestType: "leave",
                                requestId: leaves[idx].id,
                                studentId: student.admission_no,
                                rollNo: student.roll_no,
                                tokenNo: leaves[idx].token_no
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

                    sendLeaveApprovalEmail(
                        student,
                        leaves[idx],
                        qrDataUrl
                    ).then(() => {
                        console.log(
                            `Leave approval email sent to ${student.email}`
                        );
                    }).catch(emailError => {
                        console.error(
                            "Could not send leave approval email:",
                            emailError.message
                        );
                    });

                } else {
                    console.warn(
                        "Student email not found. Leave approval email was not sent."
                    );
                }

            } catch (emailError) {
                console.error(
                    "Could not send leave approval email:",
                    emailError.message
                );
            }
        }

        // REJECTED

        else if (normStatus === "Rejected") {

            leaves[idx].rejection_reason =
                rejection_reason ||
                reason ||
                "Rejected by Warden";

            leaves[idx].token_no = "";

            await addNotification(
                "alert",
                "Leave Rejected",
                `Your Leave Request was rejected: ${leaves[idx].rejection_reason}`,
                leaves[idx].roll_no || leaves[idx].student_id,
                "student"
            );

            try {
                const students = await readCSV(studentsCsv);

                const student = students.find(s =>
                    String(s.admission_no || "").trim().toLowerCase() ===
                    String(leaves[idx].student_id || "").trim().toLowerCase()
                    ||
                    String(s.roll_no || "").trim().toLowerCase() ===
                    String(leaves[idx].roll_no || "").trim().toLowerCase()
                );

                if (student && student.email) {
                    sendLeaveRejectionEmail(
                        student,
                        leaves[idx]
                    ).then(() => {
                        console.log(
                            `Leave rejection email sent to ${student.email}`
                        );
                    }).catch(emailError => {
                        console.error(
                            "Could not send leave rejection email:",
                            emailError.message
                        );
                    });

                } else {
                    console.warn(
                        "Student email not found. Leave rejection email was not sent."
                    );
                }

            } catch (emailError) {
                console.error(
                    "Could not send leave rejection email:",
                    emailError.message
                );
            }
        }

        await writeCSV(leaveCsv, leaveHeaders, leaves);

        return res.status(200).json({
            success: true,
            message: `Leave request ${normStatus.toLowerCase()} successfully.`,
            leave: leaves[idx]
        });

    } catch (error) {
        console.error("Update leave status error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};


// =====================================================
// POST /api/leave/:id/extension
// STUDENT REQUESTS LEAVE EXTENSION
// =====================================================

const requestLeaveExtension = async (req, res) => {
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

        if (String(leave.status || "").toLowerCase() !== "approved") {
            return res.status(400).json({
                success: false,
                message: "Only approved leave requests can be extended."
            });
        }

        if (String(leave.extension_status || "").toLowerCase() === "pending") {
            return res.status(400).json({
                success: false,
                message: "An extension request is already awaiting Warden review."
            });
        }

        if (new_return_date <= String(leave.to_date || "")) {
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

                if (!(await filterRowsByHostel(req, [leaves[idx]])).length) {
            return res.status(403).json({
                success: false,
                message: "This request does not belong to your hostel."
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
    updateLeaveStatus,
    requestLeaveExtension,
    reviewLeaveExtension
};
