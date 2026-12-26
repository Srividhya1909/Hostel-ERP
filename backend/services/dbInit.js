
const fs = require("fs");
const path = require("path");
const { readCSV, writeCSV } = require("./csvService");

const dbDir = path.join(__dirname, "../database");

const STUDENTS_CSV = path.join(dbDir, "students.csv");
const REGISTRATIONS_CSV = path.join(dbDir, "registrations.csv");
const LEAVE_CSV = path.join(dbDir, "leave_requests.csv");
const OUTPASS_CSV = path.join(dbDir, "outpass_requests.csv");
const ROOMS_CSV = path.join(dbDir, "rooms.csv");
const NOTIFICATIONS_CSV = path.join(dbDir, "notifications.csv");
const MOVEMENTS_CSV = path.join(dbDir, "movements.csv");
const QR_TOKENS_CSV = path.join(dbDir, "qr_tokens.csv");
const GRIEVANCES_CSV = path.join(dbDir, "grievances.csv");
const ROOM_REMOVALS_CSV = path.join(dbDir, "room_removals.csv");
const ROOM_TRANSFERS_CSV = path.join(dbDir, "room_transfers.csv");
const VACATED_STUDENTS_CSV = path.join(dbDir, "vacated_students.csv");

const BLOCKS_CSV = path.join(dbDir, "blocks.csv");
const DEPARTMENTS_CSV = path.join(dbDir, "departments.csv");
const ROLES_CSV = path.join(dbDir, "roles.csv");
const PERMISSIONS_CSV = path.join(dbDir, "permissions.csv");
const SUPERVISORS_CSV = path.join(dbDir, "supervisors.csv");
const AUDIT_CSV = path.join(dbDir, "audit_logs.csv");
const HOSTEL_CONFIG_JSON = path.join(dbDir, "hostel_config.json");
const SYSTEM_SETTINGS_JSON = path.join(dbDir, "system_settings.json");

const studentHeaders = [
    { id: "roll_no", title: "roll_no" },
    { id: "full_name", title: "full_name" },
    { id: "gender", title: "gender" },
    { id: "email", title: "email" },
    { id: "phone_no", title: "phone_no" },
    { id: "department", title: "department" },
    { id: "year", title: "year" },
    { id: "parents_phone", title: "parents_phone" },
    { id: "password", title: "password" },
    { id: "address", title: "address" },
    { id: "id_proof", title: "id_proof" },
    { id: "passport_photo", title: "passport_photo" },
    { id: "room_no", title: "room_no" },
    { id: "bed", title: "bed" },
    { id: "status", title: "status" },
    { id: "approved_by", title: "approved_by" },
    { id: "approved_date", title: "approved_date" },
    { id: "created_at", title: "created_at" },
    { id: "rejection_reason", title: "rejection_reason" }
];

async function migrateStudentBedColumn() {
    const students = await readCSV(STUDENTS_CSV);
    const registrations = await readCSV(REGISTRATIONS_CSV);

    const roomBeds = new Map();
    const bedByStudent = new Map();

    // Preserve existing valid bed assignments and fill missing beds
    for (const student of students) {
        const room = String(student.room_no || "").trim().toUpperCase();

        if (
            String(student.status || "").trim().toLowerCase() !== "approved" ||
            !room ||
            room === "NOT ALLOCATED"
        ) continue;

        if (!roomBeds.has(room)) roomBeds.set(room, new Set());

        const occupied = roomBeds.get(room);
        let bed = Number(student.bed);

        if (!Number.isInteger(bed) || bed < 1 || bed > 4 || occupied.has(bed)) {
            bed = [1, 2, 3, 4].find(number => !occupied.has(number));
        }

        if (!bed) continue;

        occupied.add(bed);
        student.bed = String(bed);

        const identity = String(student.roll_no || "").trim().toUpperCase();
        if (identity) bedByStudent.set(identity, String(bed));
    }

    // Keep matching registration records in sync
    for (const registration of registrations) {
        const identity = String(registration.roll_no || "").trim().toUpperCase();

        if (bedByStudent.has(identity)) {
            registration.bed = bedByStudent.get(identity);
        }
    }

    await writeCSV(STUDENTS_CSV, studentHeaders, students);
    await writeCSV(REGISTRATIONS_CSV, studentHeaders, registrations);
}

const leaveHeaders = [
    { id: "id", title: "id" },
    { id: "student_id", title: "student_id" },
    { id: "name", title: "name" },
    { id: "roll_no", title: "roll_no" },
    { id: "room_no", title: "room_no" },
    { id: "from_date", title: "from_date" },
    { id: "to_date", title: "to_date" },
    { id: "reason", title: "reason" },
    { id: "proof", title: "proof" },
    { id: "status", title: "status" },
    { id: "token_no", title: "token_no" },
    { id: "rejection_reason", title: "rejection_reason" },
    { id: "approved_by", title: "approved_by" },
    { id: "approved_at", title: "approved_at" },
    { id: "created_at", title: "created_at" },
    { id: "updated_at", title: "updated_at" },

    // Leave extension workflow fields
    { id: "extension_status", title: "extension_status" },
    { id: "extension_reason", title: "extension_reason" },
    { id: "extension_to_date", title: "extension_to_date" },
    { id: "extension_requested_at", title: "extension_requested_at" },
    { id: "extension_reviewed_at", title: "extension_reviewed_at" },
    { id: "extension_reviewed_by", title: "extension_reviewed_by" },
    { id: "extension_rejection_reason", title: "extension_rejection_reason" }
];

const outpassHeaders = [
    { id: "id", title: "id" },
    { id: "student_id", title: "student_id" },
    { id: "name", title: "name" },
    { id: "roll_no", title: "roll_no" },
    { id: "room_no", title: "room_no" },
    { id: "out_date", title: "out_date" },
    { id: "out_time", title: "out_time" },
    { id: "return_time", title: "return_time" },
    { id: "purpose", title: "purpose" },
    { id: "proof", title: "proof" },
    { id: "status", title: "status" },
    { id: "token_no", title: "token_no" },
    { id: "rejection_reason", title: "rejection_reason" },
    { id: "approved_by", title: "approved_by" },
    { id: "approved_at", title: "approved_at" },
    { id: "created_at", title: "created_at" },
    { id: "updated_at", title: "updated_at" }
];

const roomHeaders = [
    { id: "room_id", title: "room_id" },
    { id: "block", title: "block" },
    { id: "hostel_type", title: "hostel_type" },
    { id: "floor", title: "floor" },
    { id: "capacity", title: "capacity" },
    { id: "occupied", title: "occupied" },
    { id: "status", title: "status" },
    { id: "maintenance", title: "maintenance" },
    { id: "occupants", title: "occupants" }
];

const notificationHeaders = [
    { id: "id", title: "id" },
    { id: "type", title: "type" },
    { id: "title", title: "title" },
    { id: "text", title: "text" },
    { id: "time", title: "time" },
    { id: "read", title: "read" },
    { id: "roll", title: "roll" },
    { id: "audience", title: "audience" }
];

const movementHeaders = [
    { id: "movement_id", title: "movement_id" },
    { id: "student_id", title: "student_id" },
    { id: "roll_no", title: "roll_no" },
    { id: "name", title: "name" },
    { id: "room_no", title: "room_no" },
    { id: "request_id", title: "request_id" },
    { id: "request_type", title: "request_type" },
    { id: "token_no", title: "token_no" },
    { id: "status", title: "status" },
    { id: "expected_return", title: "expected_return" },
    { id: "out_date", title: "out_date" },
    { id: "out_time", title: "out_time" },
    { id: "in_time", title: "in_time" },
    { id: "gatekeeper_out_id", title: "gatekeeper_out_id" },
    { id: "gatekeeper_out_name", title: "gatekeeper_out_name" },
    { id: "gatekeeper_in_id", title: "gatekeeper_in_id" },
    { id: "gatekeeper_in_name", title: "gatekeeper_in_name" },
    { id: "created_at", title: "created_at" },
    { id: "updated_at", title: "updated_at" }
];

const qrTokenHeaders = [
    { id: "token_id", title: "token_id" },
    { id: "token", title: "token" },
    { id: "request_type", title: "request_type" },
    { id: "request_id", title: "request_id" },
    { id: "student_id", title: "student_id" },
    { id: "roll_no", title: "roll_no" },
    { id: "movement_id", title: "movement_id" },
    { id: "status", title: "status" },
    { id: "generated_at", title: "generated_at" },
    { id: "expires_at", title: "expires_at" },
    { id: "used_at", title: "used_at" },
    { id: "gatekeeper_in_id", title: "gatekeeper_in_id" },
    { id: "gatekeeper_in_name", title: "gatekeeper_in_name" }
];

// Updated grievance schema for room and common-area complaints
const grievanceHeaders = [
    { id: "grievance_id", title: "grievance_id" },
    { id: "location_type", title: "location_type" },
    { id: "location_details", title: "location_details" },
    { id: "room_no", title: "room_no" },
    { id: "block", title: "block" },
    { id: "floor", title: "floor" },
    { id: "amenity", title: "amenity" },
    { id: "issue_category", title: "issue_category" },
    { id: "description", title: "description" },
    { id: "severity", title: "severity" },
    { id: "inspection_date", title: "inspection_date" },
    { id: "submitted_by_name", title: "submitted_by_name" },
    { id: "submitted_by_id", title: "submitted_by_id" },
    { id: "submitted_at", title: "submitted_at" },
    { id: "status", title: "status" }
];

const roomRemovalHeaders = [
    { id: "removal_id", title: "removal_id" },
    { id: "student_id", title: "student_id" },
    { id: "roll_no", title: "roll_no" },
    { id: "student_name", title: "student_name" },
    { id: "room_no", title: "room_no" },
    { id: "block", title: "block" },
    { id: "reason", title: "reason" },
    { id: "removed_by_id", title: "removed_by_id" },
    { id: "removed_by_name", title: "removed_by_name" },
    { id: "removed_at", title: "removed_at" },
    { id: "status", title: "status" }
];
const roomTransferHeaders = [
    { id: "transfer_id", title: "transfer_id" },
    { id: "student_id", title: "student_id" },
    { id: "roll_no", title: "roll_no" },
    { id: "student_name", title: "student_name" },
    { id: "previous_room", title: "previous_room" },
    { id: "new_room", title: "new_room" },
    { id: "transferred_at", title: "transferred_at" },
    { id: "reason", title: "reason" },
    { id: "transferred_by_id", title: "transferred_by_id" },
    { id: "transferred_by_name", title: "transferred_by_name" }
];
const vacatedStudentHeaders = [
    { id: "roll_no", title: "roll_no" },
    { id: "admission_no", title: "admission_no" },
    { id: "full_name", title: "full_name" },
    { id: "gender", title: "gender" },
    { id: "email", title: "email" },
    { id: "phone_no", title: "phone_no" },
    { id: "department", title: "department" },
    { id: "year", title: "year" },
    { id: "parents_phone", title: "parents_phone" },
    { id: "address", title: "address" },
    { id: "id_proof", title: "id_proof" },
    { id: "passport_photo", title: "passport_photo" },
    { id: "previous_block", title: "previous_block" },
    { id: "previous_room_no", title: "previous_room_no" },
    { id: "previous_bed", title: "previous_bed" },
    { id: "vacated_reason", title: "vacated_reason" },
    { id: "vacated_at", title: "vacated_at" },
    { id: "vacated_by_id", title: "vacated_by_id" },
    { id: "vacated_by_name", title: "vacated_by_name" }
];

async function ensureApprovalTimestampColumn(filePath, fallbackHeaders) {
    if (!fs.existsSync(filePath)) return;

    const firstLine = fs.readFileSync(filePath, "utf8")
        .split(/\r?\n/, 1)[0]
        .replace(/^\uFEFF/, "");
    const columns = firstLine
        .split(",")
        .map(column => column.trim())
        .filter(Boolean);

    if (columns.includes("approved_at")) return;

    const columnIds = columns.length
        ? columns
        : fallbackHeaders.map(header => header.id);
    if (!columnIds.includes("approved_at")) columnIds.push("approved_at");

    const records = await readCSV(filePath);
    records.forEach(record => {
        if (record.approved_at === undefined) record.approved_at = "";
    });

    await writeCSV(
        filePath,
        columnIds.map(id => ({ id, title: id })),
        records
    );
}

async function initDB() {
    if (!fs.existsSync(dbDir)) {
        fs.mkdirSync(dbDir, { recursive: true });
    }
    await migrateStudentBedColumn();

    // 1. Check students.csv & registrations.csv
    let students = [];

    if (fs.existsSync(STUDENTS_CSV)) {
        students = await readCSV(STUDENTS_CSV);
    } else {
        await writeCSV(STUDENTS_CSV, studentHeaders, []);
    }

    if (!fs.existsSync(REGISTRATIONS_CSV)) {
        await writeCSV(REGISTRATIONS_CSV, studentHeaders, students);
    }

    // 2. Initialize leave_requests.csv if missing
    if (!fs.existsSync(LEAVE_CSV)) {
        const initialLeaves = [
            {
                id: "1",
                student_id: "24AI001",
                name: "Srividhya",
                roll_no: "24AI001",
                room_no: "A102",
                from_date: "2026-08-15",
                to_date: "2026-08-18",
                reason: "Family function in hometown",
                proof: "",
                status: "Approved",
                token_no: "LEV-240815-101",
                rejection_reason: "",
                approved_by: "WRD101",
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                extension_status: "",
                extension_reason: "",
                extension_to_date: "",
                extension_requested_at: "",
                extension_reviewed_at: "",
                extension_reviewed_by: "",
                extension_rejection_reason: ""
            },
            {
                id: "2",
                student_id: "26AI015",
                name: "Lavanya",
                roll_no: "26AI015",
                room_no: "A102",
                from_date: "2026-08-20",
                to_date: "2026-08-23",
                reason: "Sister's wedding ceremony",
                proof: "",
                status: "Pending",
                token_no: "",
                rejection_reason: "",
                approved_by: "",
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                extension_status: "",
                extension_reason: "",
                extension_to_date: "",
                extension_requested_at: "",
                extension_reviewed_at: "",
                extension_reviewed_by: "",
                extension_rejection_reason: ""
            }
        ];

        await writeCSV(LEAVE_CSV, leaveHeaders, initialLeaves);
    }

    // 3. Initialize outpass_requests.csv if missing
    if (!fs.existsSync(OUTPASS_CSV)) {
        const initialOutpasses = [
            {
                id: "1",
                student_id: "24AI001",
                name: "Srividhya",
                roll_no: "24AI001",
                room_no: "A102",
                out_date: "2026-08-14",
                out_time: "17:00",
                return_time: "20:30",
                purpose: "Library & Book Purchase",
                proof: "",
                status: "Approved",
                token_no: "OTP-240814-204",
                rejection_reason: "",
                approved_by: "WRD101",
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString()
            },
            {
                id: "2",
                student_id: "24AI009",
                name: "janu",
                roll_no: "24AI009",
                room_no: "A118",
                out_date: "2026-08-14",
                out_time: "18:00",
                return_time: "21:00",
                purpose: "Medical checkup at clinic",
                proof: "",
                status: "Pending",
                token_no: "",
                rejection_reason: "",
                approved_by: "",
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString()
            }
        ];

        await writeCSV(NOTIFICATIONS_CSV, notificationHeaders, initialNotifs);
    }

    // 4. Initialize rooms.csv if missing
    if (!fs.existsSync(ROOMS_CSV)) {
        const blocks = ["A", "B", "C", "D"];
        const floors = [1, 2, 3];
        const roomsList = [];

        const approvedWithRoom = students.filter(
            s => s.status?.toLowerCase() === "approved" && s.room_no
        );

        blocks.forEach(b => {
            floors.forEach(f => {
                for (let num = 1; num <= 20; num++) {
                    const padNum = String(num).padStart(2, "0");
                    const roomId = `${b}${f}${padNum}`;

                    const occupantsList = approvedWithRoom.filter(
                        s => s.room_no.trim() === roomId
                    );

                    const occupiedCount = occupantsList.length;
                    let status = "Available";

                    if (occupiedCount >= 4) {
                        status = "Full";
                    } else if (occupiedCount > 0) {
                        status = "Partially Filled";
                    }

                    roomsList.push({
                        room_id: roomId,
                        block: b,
                        floor: String(f),
                        capacity: "4",
                        occupied: String(occupiedCount),
                        status,
                        maintenance: "false",
                        occupants: occupantsList
                            .map(o => o.roll_no || o.admission_no)
                            .join(";")
                    });
                }
            });
        });

        await writeCSV(ROOMS_CSV, roomHeaders, roomsList);
    }

    // 5. Initialize notifications.csv if missing
    if (!fs.existsSync(NOTIFICATIONS_CSV)) {
        const initialNotifs = [
            {
                id: "1",
                type: "info",
                title: "Welcome to HostelERP",
                text: "Your hostel management system is fully connected and active.",
                time: new Date().toISOString(),
                read: "false",
                roll: "24AI001",
                audience: "student"
            },
            {
                id: "2",
                type: "success",
                title: "Outpass Approved",
                text: "Your Outpass Request has been approved by the Warden. Token: OTP-240814-204",
                time: new Date().toISOString(),
                read: "false",
                roll: "24AI001",
                audience: "student"
            },
            {
                id: "3",
                type: "info",
                title: "New Outpass Request",
                text: "janu (24AI009) applied for an Outpass.",
                time: new Date().toISOString(),
                read: "false",
                roll: "",
                audience: "warden"
            },
            {
                id: "4",
                type: "info",
                title: "New Leave Request",
                text: "Lavanya (26AI015) applied for a 3-day leave.",
                proof: "",
                status: "Pending",
                token_no: "",
                rejection_reason: "",
                approved_by: "",
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString()
            }
        ];

        await writeCSV(NOTIFICATIONS_CSV, notificationHeaders, initialNotifs);
    }

    // 4. Initialize rooms.csv if missing
    if (!fs.existsSync(ROOMS_CSV)) {
        const blocks = ["A", "B", "C", "D"];
        const floors = [1, 2, 3];
        const roomsList = [];

        const approvedWithRoom = students.filter(
            s => s.status?.toLowerCase() === "approved" && s.room_no
        );

        blocks.forEach(b => {
            floors.forEach(f => {
                for (let num = 1; num <= 20; num++) {
                    const padNum = String(num).padStart(2, "0");
                    const roomId = `${b}${f}${padNum}`;

                    const occupantsList = approvedWithRoom.filter(
                        s => s.room_no.trim() === roomId
                    );

                    const occupiedCount = occupantsList.length;
                    let status = "Available";

                    if (occupiedCount >= 4) {
                        status = "Full";
                    } else if (occupiedCount > 0) {
                        status = "Partially Filled";
                    }

                    roomsList.push({
                        room_id: roomId,
                        block: b,
                        floor: String(f),
                        capacity: "4",
                        occupied: String(occupiedCount),
                        status,
                        maintenance: "false",
                        occupants: occupantsList
                            .map(o => o.roll_no || o.admission_no)
                            .join(";")
                    });
                }
            });
        });

        await writeCSV(ROOMS_CSV, roomHeaders, roomsList);
    }

    // 5. Initialize notifications.csv if missing
    if (!fs.existsSync(NOTIFICATIONS_CSV)) {
        const initialNotifs = [
            {
                id: "1",
                type: "info",
                title: "Welcome to HostelERP",
                text: "Your hostel management system is fully connected and active.",
                time: new Date().toISOString(),
                read: "false",
                roll: "24AI001",
                audience: "student"
            },
            {
                id: "2",
                type: "success",
                title: "Outpass Approved",
                text: "Your Outpass Request has been approved by the Warden. Token: OTP-240814-204",
                time: new Date().toISOString(),
                read: "false",
                roll: "24AI001",
                audience: "student"
            },
            {
                id: "3",
                type: "info",
                title: "New Outpass Request",
                text: "janu (24AI009) applied for an Outpass.",
                time: new Date().toISOString(),
                read: "false",
                roll: "",
                audience: "warden"
            },
            {
                id: "4",
                type: "info",
                title: "New Leave Request",
                text: "Lavanya (26AI015) applied for a 3-day leave.",
                proof: "",
                status: "Pending",
                token_no: "",
                rejection_reason: "",
                approved_by: "",
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString()
            }
        ];

        await writeCSV(OUTPASS_CSV, outpassHeaders, initialOutpasses);
    }

    await ensureApprovalTimestampColumn(LEAVE_CSV, leaveHeaders);
    await ensureApprovalTimestampColumn(OUTPASS_CSV, outpassHeaders);

    // 4. Initialize rooms.csv if missing
    if (!fs.existsSync(ROOMS_CSV)) {
        const blocks = ["A", "B", "C", "D"];
        const floors = [1, 2, 3];
        const roomsList = [];

        const approvedWithRoom = students.filter(
            s => s.status?.toLowerCase() === "approved" && s.room_no
        );

        blocks.forEach(b => {
            floors.forEach(f => {
                for (let num = 1; num <= 20; num++) {
                    const padNum = String(num).padStart(2, "0");
                    const roomId = `${b}${f}${padNum}`;

                    const occupantsList = approvedWithRoom.filter(
                        s => s.room_no.trim() === roomId
                    );

                    const occupiedCount = occupantsList.length;
                    let status = "Available";

                    if (occupiedCount >= 4) {
                        status = "Full";
                    } else if (occupiedCount > 0) {
                        status = "Partially Filled";
                    }

                    roomsList.push({
                        room_id: roomId,
                        block: b,
                        floor: String(f),
                        capacity: "4",
                        occupied: String(occupiedCount),
                        status,
                        maintenance: "false",
                        occupants: occupantsList
                            .map(o => o.roll_no || o.admission_no)
                            .join(";")
                    });
                }
            });
        });

        await writeCSV(ROOMS_CSV, roomHeaders, roomsList);
    }

    // 5. Initialize notifications.csv if missing
    if (!fs.existsSync(NOTIFICATIONS_CSV)) {
        const initialNotifs = [
            {
                id: "1",
                type: "info",
                title: "Welcome to HostelERP",
                text: "Your hostel management system is fully connected and active.",
                time: new Date().toISOString(),
                read: "false",
                roll: "24AI001",
                audience: "student"
            },
            {
                id: "2",
                type: "success",
                title: "Outpass Approved",
                text: "Your Outpass Request has been approved by the Warden. Token: OTP-240814-204",
                time: new Date().toISOString(),
                read: "false",
                roll: "24AI001",
                audience: "student"
            },
            {
                id: "3",
                type: "info",
                title: "New Outpass Request",
                text: "janu (24AI009) applied for an Outpass.",
                time: new Date().toISOString(),
                read: "false",
                roll: "",
                audience: "warden"
            },
            {
                id: "4",
                type: "info",
                title: "New Leave Request",
                text: "Lavanya (26AI015) applied for a 3-day leave.",
                time: new Date().toISOString(),
                read: "false",
                roll: "",
                audience: "warden"
            }
        ];

        await writeCSV(NOTIFICATIONS_CSV, notificationHeaders, initialNotifs);
    }

    // 6. Initialize movements.csv if missing
    if (!fs.existsSync(MOVEMENTS_CSV)) {
        await writeCSV(MOVEMENTS_CSV, movementHeaders, []);
    }

    // 6b. Initialize qr_tokens.csv if missing
    if (!fs.existsSync(QR_TOKENS_CSV)) {
        await writeCSV(QR_TOKENS_CSV, qrTokenHeaders, []);
    }

    // 7. Initialize grievances.csv if missing
    if (!fs.existsSync(GRIEVANCES_CSV)) {
        await writeCSV(GRIEVANCES_CSV, grievanceHeaders, []);
    }

    // 7b. Initialize room removal history if missing
    if (!fs.existsSync(ROOM_REMOVALS_CSV)) {
        await writeCSV(ROOM_REMOVALS_CSV, roomRemovalHeaders, []);
    }
    // 7c. Initialize room transfer history if missing
    if (!fs.existsSync(ROOM_TRANSFERS_CSV)) {
        await writeCSV(ROOM_TRANSFERS_CSV, roomTransferHeaders, []);
    }
    // 7d. Initialize permanent hostel vacation records
    if (!fs.existsSync(VACATED_STUDENTS_CSV)) {
        await writeCSV(VACATED_STUDENTS_CSV, vacatedStudentHeaders, []);
    }

    // 8. Admin management data
    const adminManagementHeaders = {
        blocks: [
            { id: "block_id", title: "block_id" },
            { id: "identifier", title: "identifier" },
            { id: "name", title: "name" },
            { id: "hostel_type", title: "hostel_type" },
            { id: "description", title: "description" },
            { id: "status", title: "status" }
        ],
        departments: [
            { id: "department_name", title: "department_name" },
            { id: "status", title: "status" }
        ],
        roles: [
            { id: "role_id", title: "role_id" },
            { id: "name", title: "name" },
            { id: "description", title: "description" },
            { id: "status", title: "status" }
        ],
        permissions: [
            { id: "permission_id", title: "permission_id" },
            { id: "name", title: "name" },
            { id: "description", title: "description" },
            { id: "status", title: "status" }
        ],
        supervisors: [
            { id: "supervisor_id", title: "supervisor_id" },
            { id: "full_name", title: "full_name" },
            { id: "email", title: "email" },
            { id: "phone_no", title: "phone_no" },
            { id: "department", title: "department" },
            { id: "password", title: "password" },
            { id: "status", title: "status" },
            { id: "created_at", title: "created_at" }
        ],
        audit: [
            { id: "id", title: "id" },
            { id: "admin_id", title: "admin_id" },
            { id: "action", title: "action" },
            { id: "entity", title: "entity" },
            { id: "entity_id", title: "entity_id" },
            { id: "details", title: "details" },
            { id: "created_at", title: "created_at" }
        ]
    };

    const seed = {
        blocks: [
            { block_id: "BLK-A", identifier: "A", name: "Block A", hostel_type: "Boys Hostel", description: "Boys Hostel Block A", status: "Active" },
            { block_id: "BLK-B", identifier: "B", name: "Block B", hostel_type: "Girls Hostel", description: "Girls Hostel Block B", status: "Active" },
            { block_id: "BLK-C", identifier: "C", name: "Block C", hostel_type: "", description: "Girls Hostel Block A", status: "Active" },
            { block_id: "BLK-D", identifier: "D", name: "Block D", hostel_type: "", description: "Girls Hostel Block B", status: "Active" }
        ],
        departments: [],
        roles: [
            { role_id: "ROLE-ADMIN", name: "Admin", description: "Full system management", status: "Active" },
            { role_id: "ROLE-WARDEN", name: "Warden", description: "Hostel and student management", status: "Active" },
            { role_id: "ROLE-SECURITY", name: "Security Staff", description: "Gate QR scanning and gate logs", status: "Active" },
            { role_id: "ROLE-SUPERVISOR", name: "Supervisor", description: "Supervisory hostel operations", status: "Active" }
        ],
        permissions: [
            { permission_id: "P-STUDENTS", name: "Manage Students", description: "Create, edit and activate/deactivate students", status: "Active" },
            { permission_id: "P-STAFF", name: "Manage Staff", description: "Manage wardens, security and supervisors", status: "Active" },
            { permission_id: "P-REPORTS", name: "View Reports", description: "Generate administrative reports", status: "Active" },
            { permission_id: "P-AUDIT", name: "View Audit Logs", description: "Review administrative actions", status: "Active" }
        ],
        supervisors: [],
        audit: []
    };

    for (const key of Object.keys(seed)) {
        const file = {
            blocks: BLOCKS_CSV,
            departments: DEPARTMENTS_CSV,
            roles: ROLES_CSV,
            permissions: PERMISSIONS_CSV,
            supervisors: SUPERVISORS_CSV,
            audit: AUDIT_CSV
        }[key];

        if (!fs.existsSync(file)) {
            await writeCSV(file, adminManagementHeaders[key], seed[key]);
        }
    }

    const departmentRows = await readCSV(DEPARTMENTS_CSV);
    const departmentHeader = fs.readFileSync(DEPARTMENTS_CSV, "utf8")
        .split(/\r?\n/, 1)[0]
        .replace(/^\uFEFF/, "")
        .split(",");
    if (departmentHeader.join(",") !== "department_name,status") {
        await writeCSV(DEPARTMENTS_CSV, adminManagementHeaders.departments, departmentRows.map(row => ({
            department_name: String(row.department_name || row.name || "").trim(),
            status: String(row.status || "Active").trim()
        })));
    }

    // Backward-compatible migration for the existing A/B hostel assignment.
    if (fs.existsSync(BLOCKS_CSV)) {
        const existingBlocks = await readCSV(BLOCKS_CSV);
        let changed = false;
        const migratedBlocks = existingBlocks.map(block => {
            const migrated = { ...block };
            if (!String(migrated.identifier || "").trim()) {
                const blockId = String(migrated.block_id || "").trim().toUpperCase();
                const name = String(migrated.name || "").trim();
                let identifier = blockId.match(/([A-Z0-9_-]+)$/)?.[1] || "";
                if (identifier.startsWith("BLK-")) identifier = identifier.slice(4);
                if (!identifier) identifier = name.match(/([A-Z0-9_-]+)$/)?.[1] || "";
                migrated.identifier = identifier.toUpperCase();
                changed = true;
            }
            if (!String(migrated.hostel_type || "").trim()) {
                const identifier = String(migrated.identifier || "").trim().toUpperCase();
                if (identifier === "A") {
                    migrated.hostel_type = "Boys Hostel";
                    changed = true;
                } else if (identifier === "B") {
                    migrated.hostel_type = "Girls Hostel";
                    changed = true;
                }
            }
            return migrated;
        });
        if (changed) {
            await writeCSV(BLOCKS_CSV, adminManagementHeaders.blocks, migratedBlocks);
        }

        const hostelTypeByBlock = new Map(
            migratedBlocks.map(block => [
                String(block.identifier || block.block_id || "").trim().toUpperCase(),
                String(block.hostel_type || "").trim()
            ])
        );
        const existingRooms = await readCSV(ROOMS_CSV);
        const migratedRooms = existingRooms.map(room => ({
            ...room,
            hostel_type: hostelTypeByBlock.get(
                String(room.block || "").trim().toUpperCase()
            ) || ""
        }));
        await writeCSV(ROOMS_CSV, roomHeaders, migratedRooms);
    }

    if (!fs.existsSync(HOSTEL_CONFIG_JSON)) {
        fs.writeFileSync(
            HOSTEL_CONFIG_JSON,
            JSON.stringify({
                name: "HostelERP",
                capacityPerRoom: 4,
                totalBlocks: 4,
                qrValidityMinutes: 120
            }, null, 2)
        );
    }

    if (!fs.existsSync(SYSTEM_SETTINGS_JSON)) {
        fs.writeFileSync(
            SYSTEM_SETTINGS_JSON,
            JSON.stringify({
                maintenanceMode: false,
                allowStudentRegistration: true,
                allowWardenRegistration: true,
                requireApproval: true
            }, null, 2)
        );
    }

    console.log("HostelERP Database initialized successfully.");
}

module.exports = {
    initDB,
    STUDENTS_CSV,
    REGISTRATIONS_CSV,
    LEAVE_CSV,
    OUTPASS_CSV,
    ROOMS_CSV,
    NOTIFICATIONS_CSV,
    MOVEMENTS_CSV,
    QR_TOKENS_CSV,
    studentHeaders,
    leaveHeaders,
    outpassHeaders,
    roomHeaders,
    notificationHeaders,
    movementHeaders,
    qrTokenHeaders,
    GRIEVANCES_CSV,
    grievanceHeaders,
    ROOM_REMOVALS_CSV,
    roomRemovalHeaders,
    ROOM_TRANSFERS_CSV,
    roomTransferHeaders,
    VACATED_STUDENTS_CSV,
    vacatedStudentHeaders,
    BLOCKS_CSV,
    DEPARTMENTS_CSV,
    ROLES_CSV,
    PERMISSIONS_CSV,
    SUPERVISORS_CSV,
    AUDIT_CSV,
    HOSTEL_CONFIG_JSON,
    SYSTEM_SETTINGS_JSON
};
