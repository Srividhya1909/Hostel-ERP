
const path = require("path");
const crypto = require("crypto");

const {
    readCSV,
    appendCSV,
    writeCSV
} = require("../services/csvService");

const {
    GRIEVANCES_CSV,
    grievanceHeaders,
    NOTIFICATIONS_CSV,
    notificationHeaders
} = require("../services/dbInit");

const roomsCsv = path.join(__dirname, "../database/rooms.csv");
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

async function createNotification(data) {
    const notifications = await readCSV(NOTIFICATIONS_CSV);

    const notification = {
        id: createId("NOT"),
        type: "grievance",
        title: data.title,
        text: data.text,
        time: new Date().toISOString(),
        read: "false",
        roll: data.roll || "",
        audience: data.audience
    };

    notifications.push(notification);

    await writeCSV(
    NOTIFICATIONS_CSV,
    notificationHeaders,
    notifications
);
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

        await appendCSV(
    GRIEVANCES_CSV,
    grievanceHeaders,
    grievance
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

// ======================================================
// WARDEN: VIEW STUDENT GRIEVANCES
// GET /api/grievances
// ======================================================

async function getGrievances(req, res) {
    try {
        const grievances = await readCSV(GRIEVANCES_CSV);

        // Student roll numbers should not begin with WRD.
        // Warden inspection entries are excluded.
        const studentGrievances = grievances.filter(item => {
            const submittedById = clean(
                item.submitted_by_id
            ).toUpperCase();

            return (
                submittedById !== "" &&
                !submittedById.startsWith("WRD")
            );
        });

                studentGrievances.sort((a, b) =>
            clean(b.submitted_at).localeCompare(
                clean(a.submitted_at)
            )
        );

        // Restrict Warden to students of their own hostel
        let visibleGrievances = studentGrievances;
        if (req.wardenAllowedGender) {
            const students = await readCSV(studentsCsv);
            const allowed = req.wardenAllowedGender.toLowerCase();
            const allowedIds = new Set();
            students.forEach(s => {
                if (clean(s.gender).toLowerCase() === allowed) {
                    [s.admission_no, s.roll_no].forEach(v => {
                        if (clean(v)) allowedIds.add(clean(v).toLowerCase());
                    });
                }
            });
            visibleGrievances = studentGrievances.filter(g =>
                allowedIds.has(clean(g.submitted_by_id).toLowerCase())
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

        const submittedById = clean(
            grievance.submitted_by_id
        ).toUpperCase();

                // The student must belong to this Warden's hostel
        if (req.wardenAllowedGender) {
            const students = await readCSV(studentsCsv);
            const student = students.find(s =>
                clean(s.admission_no).toLowerCase() === submittedById.toLowerCase() ||
                clean(s.roll_no).toLowerCase() === submittedById.toLowerCase()
            );
            if (!student || clean(student.gender).toLowerCase() !== req.wardenAllowedGender.toLowerCase()) {
                return res.status(403).json({
                    success: false,
                    message: "This grievance does not belong to your hostel."
                });
            }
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
            inspection_date,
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
            inspection_date,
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
            inspection_date: clean(inspection_date),
            submitted_by_name: clean(submitted_by_name),
            submitted_by_id: clean(submitted_by_id),
            submitted_at: new Date().toISOString(),
            status: "Pending"
        };

        await appendCSV(
    GRIEVANCES_CSV,
    grievanceHeaders,
    grievance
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

//======================================================
// ADMIN: VIEW ALL GRIEVANCES (STUDENTS + WARDENS)
// GET /api/admin-management/grievances
// ======================================================

async function getAdminGrievances(req, res) {
    try {
        const grievances = await readCSV(GRIEVANCES_CSV);

        // Admin must see BOTH student and warden records.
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

        grievances[index].status = newStatus;

        await writeCSV(
            GRIEVANCES_CSV,
            grievanceHeaders,
            grievances
        );

        const grievance = grievances[index];

        // Notify student when a student grievance is updated.
        const submittedById = clean(
            grievance.submitted_by_id
        ).toUpperCase();

        if (submittedById && !submittedById.startsWith("WRD")) {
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
            grievance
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
    getGrievances,
    updateGrievanceStatus,
    submitWardenGrievance,
    getAdminGrievances,
    adminUpdateGrievanceStatus
};