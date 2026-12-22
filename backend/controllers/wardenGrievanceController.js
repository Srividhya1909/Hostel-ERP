
const path = require("path");
const crypto = require("crypto");

const {
    readCSV,
    appendCSV
} = require("../services/csvService");
const { withLock } = require("../services/asyncLock");

const {
    GRIEVANCES_CSV,
    grievanceHeaders,
    NOTIFICATIONS_CSV,
    notificationHeaders
} = require("../services/dbInit");

const roomsCsv = path.join(__dirname, "../database/rooms.csv");

const allowedSeverities = ["Low", "Medium", "High"];

function clean(value) {
    return value === undefined || value === null
        ? ""
        : String(value).trim();
}

function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

    const date = new Date(`${value}T00:00:00.000Z`);

    return Number.isFinite(date.getTime()) &&
        date.toISOString().slice(0, 10) === value;
}

// Notify Admin about Warden inspection grievance
async function notifyAdmin(grievance) {
    try {
        await withLock(NOTIFICATIONS_CSV, async () => {
            const notifications = await readCSV(NOTIFICATIONS_CSV);

            const nextId = String(
                notifications.reduce(
                    (max, item) => Math.max(max, parseInt(item.id, 10) || 0),
                    0
                ) + 1
            );

            notifications.unshift({
                id: nextId,
                type: "warning",
                title: "New Warden Inspection Grievance",
                text:
                    `${grievance.submitted_by_name} (${grievance.submitted_by_id}) ` +
                    `reported ${grievance.amenity} in Room ${grievance.room_no}. ` +
                    `Issue: ${grievance.issue_category}.`,
                time: new Date().toISOString(),
                read: "false",
                roll: "",
                audience: "admin"
            });

            const { writeCSV } = require("../services/csvService");

            await writeCSV(
                NOTIFICATIONS_CSV,
                notificationHeaders,
                notifications
            );
        });

    } catch (error) {
        console.error("Admin grievance notification error:", error);
    }
}

// GET /api/warden/grievances
async function getWardenGrievances(req, res) {
    try {
        const wardenId = clean(req.warden?.employee_id).toLowerCase();
        if (!wardenId) {
            return res.status(401).json({
                success: false,
                message: "Warden authentication required."
            });
        }

        const grievances = await readCSV(GRIEVANCES_CSV);
        const submittedGrievances = grievances
            .filter(grievance =>
                clean(grievance.grievance_id).toUpperCase().startsWith("WGR-") &&
                clean(grievance.submitted_by_id).toLowerCase() === wardenId
            )
            .sort((a, b) =>
                clean(b.submitted_at).localeCompare(clean(a.submitted_at))
            );

        return res.status(200).json({
            success: true,
            grievances: submittedGrievances
        });
    } catch (error) {
        console.error("Get Warden grievances error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to load Warden grievance history."
        });
    }
}

// POST /api/warden/grievances
async function submitWardenGrievance(req, res) {
    try {
        const body = req.body || {};
        const authenticatedWarden = req.warden || {};

        const roomNo = clean(body.room_no).toUpperCase();
        const block = clean(body.block);
        const floor = clean(body.floor);
        const amenity = clean(body.amenity);
        const issueCategory = clean(body.issue_category);
        const description = clean(body.description);
        const submittedByName = clean(authenticatedWarden.full_name || authenticatedWarden.name);
        const submittedById = clean(authenticatedWarden.employee_id);
        const inspectionDate = clean(body.inspection_date);

        const severity = allowedSeverities.find(
            value =>
                value.toLowerCase() === clean(body.severity).toLowerCase()
        );

        const missing = [];

        if (!roomNo) missing.push("room_no");
        if (!block) missing.push("block");
        if (!floor) missing.push("floor");
        if (!amenity) missing.push("amenity");
        if (!issueCategory) missing.push("issue_category");
        if (!description) missing.push("description");
        if (!severity) missing.push("severity");
        if (!submittedByName) missing.push("submitted_by_name");
        if (!submittedById) missing.push("submitted_by_id");

        if (inspectionDate && !validDate(inspectionDate)) {
            missing.push("inspection_date");
        }

        if (missing.length) {
            return res.status(400).json({
                success: false,
                message: "Missing or invalid fields: " + missing.join(", ")
            });
        }

        const rooms = await readCSV(roomsCsv);

        const room = rooms.find(
            item => clean(item.room_id).toUpperCase() === roomNo
        );

        if (!room) {
            return res.status(404).json({
                success: false,
                message: `Room ${roomNo} was not found.`
            });
        }

        const grievance = {
            grievance_id:
                `WGR-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,

            location_type: "room",
            location_details: `Room ${roomNo} - ${amenity}`,

            room_no: roomNo,
            block: clean(room.block) || block,
            floor: clean(room.floor) || floor,

            amenity,
            issue_category: issueCategory,
            description,
            severity,

            inspection_date: inspectionDate,

            submitted_by_name: submittedByName,
            submitted_by_id: submittedById,

            submitted_at: new Date().toISOString(),
            status: "Pending"
        };

        await withLock(GRIEVANCES_CSV, () =>
            appendCSV(GRIEVANCES_CSV, grievanceHeaders, grievance)
        );

        await notifyAdmin(grievance);

        return res.status(201).json({
            success: true,
            message: "Warden inspection grievance submitted successfully.",
            grievance
        });

    } catch (error) {
        console.error("Warden grievance submission error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to submit warden inspection grievance."
        });
    }
}

module.exports = {
    getWardenGrievances,
    submitWardenGrievance
};
