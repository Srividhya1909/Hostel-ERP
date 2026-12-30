
const path = require("path");
const crypto = require("crypto");

const {
    readCSV,
    appendCSV,
    writeCSV
} = require("../services/csvService");

const { withLock } = require("../services/asyncLock");

const {
    GRIEVANCES_CSV,
    grievanceHeaders,
    NOTIFICATIONS_CSV,
    notificationHeaders
} = require("../services/dbInit");

const studentsCsv = path.join(__dirname, "../database/students.csv");

const allowedStatuses = [
    "Pending",
    "In Progress",
    "Resolved"
];

function clean(value) {
    return String(value ?? "").trim();
}

function createId(prefix) {
    return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

// Identify the type of grievance using its generated ID.
function grievanceRole(grievance) {
    const grievanceId = clean(grievance.grievance_id).toUpperCase();

    if (grievanceId.startsWith("WGR-")) return "warden";
    if (grievanceId.startsWith("GRV-")) return "student";

    return "unknown";
}

// Create notifications safely using the existing notification ID format.
async function createNotification(data) {
    await withLock(NOTIFICATIONS_CSV, async () => {
        const notifications = await readCSV(NOTIFICATIONS_CSV);

        notifications.push({
            id: createId("NOT"),
            type: "grievance",
            title: data.title,
            text: data.text,
            time: new Date().toISOString(),
            read: "false",
            roll: data.roll || "",
            audience: data.audience
        });

        await writeCSV(
            NOTIFICATIONS_CSV,
            notificationHeaders,
            notifications
        );
    });
}

// Notify the submitting warden when Admin updates their grievance.
async function createWardenStatusNotification(grievance, status) {
    const wardenId = clean(grievance.submitted_by_id);

    if (!wardenId) {
        throw new Error("Warden grievance has no submitting Warden ID.");
    }

    const grievanceId = clean(grievance.grievance_id);

    const grievanceTitle =
        [
            clean(grievance.issue_category),
            clean(grievance.amenity)
        ].filter(Boolean).join(" - ") ||
        clean(grievance.location_details) ||
        "Hostel issue";

    const statusMessages = {
        Pending: {
            title: "Grievance Status Updated",
            message: "Your grievance is currently Pending."
        },
        "In Progress": {
            title: "Grievance In Progress",
            message: "Your grievance has been reviewed by the Admin and is now In Progress."
        },
        Resolved: {
            title: "Grievance Resolved",
            message: "Your grievance has been marked as Resolved by the Admin."
        }
    };

    const statusMessage = statusMessages[status];

    if (!statusMessage) {
        throw new Error("Invalid warden grievance status.");
    }

    await withLock(NOTIFICATIONS_CSV, async () => {
        const notifications = await readCSV(NOTIFICATIONS_CSV);

        const statusMarker =
            `Grievance ID: ${grievanceId}. Grievance title: ${grievanceTitle}.`;

        const relatedNotifications = notifications.filter(notification =>
            String(notification.audience || "").toLowerCase() === "warden" &&
            String(notification.roll || "").toLowerCase() === wardenId.toLowerCase() &&
            String(notification.text || "").includes(statusMarker)
        );

        const latestNotification = relatedNotifications.reduce(
            (latest, notification) => {
                if (!latest) return notification;

                const latestTime = Date.parse(latest.time || "") || 0;
                const notificationTime = Date.parse(notification.time || "") || 0;

                return notificationTime > latestTime
                    ? notification
                    : latest;
            },
            null
        );

        if (latestNotification?.title === statusMessage.title) {
            return;
        }

        notifications.unshift({
            id: createId("NOT"),
            type: "grievance",
            title: statusMessage.title,
            text: `${statusMessage.message} ${statusMarker}`,
            time: new Date().toISOString(),
            read: "false",
            roll: wardenId,
            audience: "warden"
        });

        await writeCSV(
            NOTIFICATIONS_CSV,
            notificationHeaders,
            notifications
        );
    });
}

// ======================================================
// STUDENT: SUBMIT GRIEVANCE
// POST /api/grievances
// ======================================================

async function submitGrievance(req, res) {
    try {
        const {
            location_type,
            location_details,
            room_no,
            amenity,
            issue_category,
            description,
            severity,
            submitted_by_name,
            submitted_by_id
        } = req.body;

        const studentId = clean(submitted_by_id);
        const studentName = clean(submitted_by_name);
        const issueDescription = clean(description);

        if (
            !studentId ||
            !studentName ||
            !issueDescription ||
            !clean(issue_category) ||
            !clean(severity)
        ) {
            return res.status(400).json({
                success: false,
                message: "Please fill in all required grievance details."
            });
        }

        if (!["room", "common_area"].includes(clean(location_type))) {
            return res.status(400).json({
                success: false,
                message: "Invalid grievance location."
            });
        }

        if (clean(location_type) === "room" && !clean(room_no)) {
            return res.status(400).json({
                success: false,
                message: "Please select your room."
            });
        }

        const grievance = {
            grievance_id: createId("GRV"),
            location_type: clean(location_type),
            location_details: clean(location_details),
            room_no: clean(room_no),
            block: "",
            floor: "",
            amenity: clean(amenity),
            issue_category: clean(issue_category),
            description: issueDescription,
            severity: clean(severity),
            inspection_date: "",
            submitted_by_name: studentName,
            submitted_by_id: studentId,
            submitted_at: new Date().toISOString(),
            status: "Pending"
        };

        await withLock(GRIEVANCES_CSV, () =>
            appendCSV(GRIEVANCES_CSV, grievanceHeaders, grievance)
        );

        await createNotification({
            title: "New Student Grievance",
            text: `${studentName} (${studentId}) submitted a grievance.`,
            audience: "warden"
        });

        return res.status(201).json({
            success: true,
            message: "Grievance submitted successfully.",
            grievance
        });

    } catch (error) {
        console.error("Submit grievance error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to submit grievance."
        });
    }
}

// STUDENT: VIEW OWN GRIEVANCE HISTORY
// GET /api/grievances/student/:login_id/history
async function getStudentGrievanceHistory(req, res) {
    const loginId = clean(req.params.login_id).toLowerCase();
    if (!loginId) {
        return res.status(400).json({
            success: false,
            message: "Student login ID is required."
        });
    }

    try {
        const students = await readCSV(studentsCsv);
        const student = students.find(item =>
            clean(item.roll_no).toLowerCase() === loginId ||
            clean(item.email).toLowerCase() === loginId
        );

        if (!student || clean(student.status).toLowerCase() !== "approved") {
            return res.status(404).json({
                success: false,
                message: "Approved student profile not found."
            });
        }

        const studentId = clean(
            student.roll_no || student.admission_no || student.email
        ).toLowerCase();
        const grievances = await readCSV(GRIEVANCES_CSV);
        const studentGrievances = grievances
            .filter(item =>
                grievanceRole(item) === "student" &&
                clean(item.submitted_by_id).toLowerCase() === studentId
            )
            .sort((a, b) =>
                clean(b.submitted_at).localeCompare(clean(a.submitted_at))
            )
            .map(item => ({
                grievance_id: item.grievance_id,
                issue_category: item.issue_category,
                amenity: item.amenity,
                location_details: item.location_details,
                description: item.description,
                submitted_at: item.submitted_at,
                status: item.status
            }));

        return res.status(200).json({
            success: true,
            grievances: studentGrievances
        });
    } catch (error) {
        console.error("Get student grievance history error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to load grievance history."
        });
    }
}

// ======================================================
// WARDEN: VIEW STUDENT GRIEVANCES
// GET /api/grievances
// ======================================================

async function getGrievances(req, res) {
    try {
        const grievances = await readCSV(GRIEVANCES_CSV);

        const studentGrievances = grievances.filter(
            item => grievanceRole(item) === "student"
        );

        studentGrievances.sort((a, b) =>
            clean(b.submitted_at).localeCompare(
                clean(a.submitted_at)
            )
        );

        // Preserve MAIN's warden gender-based access restriction.
        let visibleGrievances = studentGrievances;

        if (req.wardenAllowedGender) {
            const students = await readCSV(studentsCsv);
            const allowedGender = clean(
                req.wardenAllowedGender
            ).toLowerCase();

            const allowedRollNumbers = new Set();

            students.forEach(student => {
                if (
                    clean(student.gender).toLowerCase() === allowedGender
                ) {
                    const rollNumber = clean(student.roll_no).toLowerCase();

                    if (rollNumber) {
                        allowedRollNumbers.add(rollNumber);
                    }
                }
            });

            visibleGrievances = studentGrievances.filter(grievance =>
                allowedRollNumbers.has(
                    clean(grievance.submitted_by_id).toLowerCase()
                )
            );
        }

        return res.status(200).json({
            success: true,
            grievances: visibleGrievances
        });

    } catch (error) {
        console.error("Get grievances error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to load grievances."
        });
    }
}

// ======================================================
// WARDEN: UPDATE STUDENT GRIEVANCE STATUS
// PATCH /api/grievances/:grievance_id/status
// ======================================================

async function updateGrievanceStatus(req, res) {
    try {
        const grievanceId = clean(req.params.grievance_id);
        const newStatus = clean(req.body.status);

        if (!allowedStatuses.includes(newStatus)) {
            return res.status(400).json({
                success: false,
                message: "Invalid grievance status."
            });
        }

        return await withLock(GRIEVANCES_CSV, async () => {
            const grievances = await readCSV(GRIEVANCES_CSV);

            const index = grievances.findIndex(item =>
                clean(item.grievance_id) === grievanceId
            );

            if (index === -1) {
                return res.status(404).json({
                    success: false,
                    message: "Grievance not found."
                });
            }

            const grievance = grievances[index];

            if (grievanceRole(grievance) !== "student") {
                return res.status(403).json({
                    success: false,
                    message: "This is not a student grievance."
                });
            }

            // Preserve MAIN's warden gender authorization.
            if (req.wardenAllowedGender) {
                const students = await readCSV(studentsCsv);

                const student = students.find(item =>
                    clean(item.roll_no).toLowerCase() ===
                    clean(grievance.submitted_by_id).toLowerCase()
                );

                if (
                    !student ||
                    clean(student.gender).toLowerCase() !==
                    clean(req.wardenAllowedGender).toLowerCase()
                ) {
                    return res.status(403).json({
                        success: false,
                        message: "This grievance does not belong to your hostel."
                    });
                }
            }

            if (clean(grievance.status).toLowerCase() === "resolved") {
                return res.status(409).json({
                    success: false,
                    message: "Resolved grievances cannot be changed."
                });
            }

if (newStatus === "Pending") {
    grievances[index].inspection_date = "";
} else if (
    clean(grievance.status) !== newStatus ||
    !clean(grievance.inspection_date)
) {
    grievances[index].inspection_date = new Date().toISOString();
}
            grievances[index].status = newStatus;

            await writeCSV(
                GRIEVANCES_CSV,
                grievanceHeaders,
                grievances
            );

            await createNotification({
                title: "Grievance Status Updated",
                text: `Your grievance ${grievanceId} is now ${newStatus}.`,
                roll: grievance.submitted_by_id,
                audience: "student"
            });

            return res.status(200).json({
                success: true,
                message: "Grievance status updated successfully.",
                grievance: grievances[index]
            });
        });

    } catch (error) {
        console.error("Update grievance status error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to update grievance status."
        });
    }
}

// ======================================================
// WARDEN: SUBMIT INSPECTION GRIEVANCE TO ADMIN
// POST /api/warden/grievances
// ======================================================

async function submitWardenGrievance(req, res) {
    try {
        const {
            room_no,
            block,
            floor,
            amenity,
            issue_category,
            description,
            severity,
            submitted_by_name,
            submitted_by_id
        } = req.body;

        const requiredFields = [
            room_no,
            block,
            floor,
            amenity,
            issue_category,
            description,
            severity,
            submitted_by_name,
            submitted_by_id
        ];

        if (requiredFields.some(value => !clean(value))) {
            return res.status(400).json({
                success: false,
                message: "Please fill in all inspection grievance details."
            });
        }

        const wardenId = clean(submitted_by_id).toUpperCase();

        if (!wardenId.startsWith("WRD")) {
            return res.status(400).json({
                success: false,
                message: "Invalid warden employee ID."
            });
        }

        const grievance = {
            grievance_id: createId("WGR"),
            location_type: "room",
            location_details: `${clean(block)} - Room ${clean(room_no)}`,
            room_no: clean(room_no),
            block: clean(block),
            floor: clean(floor),
            amenity: clean(amenity),
            issue_category: clean(issue_category),
            description: clean(description),
            severity: clean(severity),
            inspection_date: "",
            submitted_by_name: clean(submitted_by_name),
            submitted_by_id: clean(submitted_by_id),
            submitted_at: new Date().toISOString(),
            status: "Pending"
        };

        await withLock(GRIEVANCES_CSV, () =>
            appendCSV(GRIEVANCES_CSV, grievanceHeaders, grievance)
        );

        await createNotification({
            title: "New Warden Inspection Grievance",
            text: `${clean(submitted_by_name)} submitted an inspection issue for Room ${clean(room_no)}.`,
            audience: "admin"
        });

        return res.status(201).json({
            success: true,
            message: "Inspection grievance submitted successfully.",
            grievance
        });

    } catch (error) {
        console.error("Warden grievance error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to submit inspection grievance."
        });
    }
}

// ======================================================
// ADMIN: VIEW ALL GRIEVANCES
// GET /api/admin-management/grievances
// ======================================================

async function getAdminGrievances(req, res) {
    try {
        const grievances = await readCSV(GRIEVANCES_CSV);

        grievances.sort((a, b) =>
            clean(b.submitted_at).localeCompare(
                clean(a.submitted_at)
            )
        );

        return res.status(200).json({
            success: true,
            grievances
        });

    } catch (error) {
        console.error("Admin get grievances error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to load grievances."
        });
    }
}

// ======================================================
// ADMIN: UPDATE ANY GRIEVANCE STATUS
// PATCH /api/admin-management/grievances/:grievance_id
// ======================================================

async function adminUpdateGrievanceStatus(req, res) {
    try {
        const grievanceId = clean(req.params.grievance_id);
        const newStatus = clean(req.body.status);

        if (!allowedStatuses.includes(newStatus)) {
            return res.status(400).json({
                success: false,
                message: "Invalid grievance status."
            });
        }

        return await withLock(GRIEVANCES_CSV, async () => {
            const grievances = await readCSV(GRIEVANCES_CSV);

            const index = grievances.findIndex(item =>
                clean(item.grievance_id) === grievanceId
            );

            if (index === -1) {
                return res.status(404).json({
                    success: false,
                    message: "Grievance not found."
                });
            }

            const grievance = grievances[index];
            const role = grievanceRole(grievance);

            if (
                role === "warden" &&
                !clean(grievance.submitted_by_id)
            ) {
                return res.status(409).json({
                    success: false,
                    message: "The Warden grievance has no submitting Warden ID."
                });
            }

            if (clean(grievance.status).toLowerCase() === "resolved") {
                return res.status(409).json({
                    success: false,
                    message: "Resolved grievances cannot be changed."
                });
            }

            grievances[index].status = newStatus;

            await writeCSV(
                GRIEVANCES_CSV,
                grievanceHeaders,
                grievances
            );

            if (role === "warden") {
                await createWardenStatusNotification(
                    grievance,
                    newStatus
                );
            } else if (role === "student") {
                await createNotification({
                    title: "Grievance Status Updated",
                    text: `Your grievance ${grievanceId} is now ${newStatus}.`,
                    roll: grievance.submitted_by_id,
                    audience: "student"
                });
            }

            return res.status(200).json({
                success: true,
                message: "Grievance status updated successfully.",
                grievance: grievances[index]
            });
        });

    } catch (error) {
        console.error("Admin update grievance status error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to update grievance status."
        });
    }
}

// ======================================================
// EXPORTS
// ======================================================

module.exports = {
    submitGrievance,
    getStudentGrievanceHistory,
    getGrievances,
    updateGrievanceStatus,
    submitWardenGrievance,
    getAdminGrievances,
    adminUpdateGrievanceStatus
};
