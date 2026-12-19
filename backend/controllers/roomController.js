const fs = require("fs");
const path = require("path");
const { readCSV, writeCSV } = require("../services/csvService");
const {
    roomHeaders,
    studentHeaders,
    notificationHeaders,
    leaveHeaders,
    outpassHeaders,
    movementHeaders,
    qrTokenHeaders,
    roomRemovalHeaders,
    STUDENTS_CSV,
    REGISTRATIONS_CSV,
    LEAVE_CSV,
    OUTPASS_CSV,
    ROOMS_CSV,
    NOTIFICATIONS_CSV,
    MOVEMENTS_CSV,
    QR_TOKENS_CSV,
    ROOM_REMOVALS_CSV
} = require("../services/dbInit");
const { sendStudentApprovalEmail } = require("../services/emailService");
const { withLock } = require("../services/asyncLock");

const roomsCsv = ROOMS_CSV;
const studentsCsv = STUDENTS_CSV;
const registrationsCsv = REGISTRATIONS_CSV;
const notificationsCsv = NOTIFICATIONS_CSV;
const leaveCsv = LEAVE_CSV;
const outpassCsv = OUTPASS_CSV;
const movementsCsv = MOVEMENTS_CSV;
const qrTokensCsv = QR_TOKENS_CSV;
const databaseDir = path.dirname(STUDENTS_CSV);
const studentPasswordResetsJson = path.join(databaseDir, "student_password_resets.json");
const studentUploadsDir = path.resolve(databaseDir, "..", "uploads", "students");
const proofUploadsDir = path.resolve(databaseDir, "..", "uploads", "proofs");

function normalizedIdentity(value) {
    return String(value || "").trim().toLowerCase();
}

function csvHeadersFor(records, fallbackHeaders) {
    const fields = new Set(fallbackHeaders.map(header => header.id));
    records.forEach(record => Object.keys(record).forEach(field => fields.add(field)));
    return [...fields].map(field => ({ id: field, title: field }));
}

function matchesStudentIdentity(record, identities, fields) {
    return fields.some(field => {
        const value = normalizedIdentity(record[field]);
        return value && identities.has(value);
    });
}

function buildRoomRecords(rooms, students) {
    return rooms.map(room => {
        const occupants = students.filter(student =>
            String(student.status || "").trim().toLowerCase() === "approved" &&
            String(student.room_no || "").trim().toUpperCase() === String(room.room_id || "").trim().toUpperCase()
        );
        const capacity = parseInt(room.capacity || "4", 10);
        const occupied = occupants.length;
        const maintenance = String(room.maintenance || "").toLowerCase() === "true";
        const status = maintenance
            ? "Maintenance"
            : occupied >= capacity
                ? "Full"
                : occupied > 0
                    ? "Partially Filled"
                    : "Available";
        return {
            ...room,
            capacity: String(capacity),
            occupied: String(occupied),
            status,
            maintenance: String(maintenance),
            occupants: occupants.map(student => student.roll_no || student.admission_no).join(";")
        };
    });
}

function getSafeUploadPath(value, directory) {
    const filename = String(value || "").trim();
    if (!filename || filename === "." || filename === ".." || path.basename(filename) !== filename) {
        return null;
    }
    return path.join(directory, filename);
}

function fileChange(filePath, writeTemp) {
    return { filePath, writeTemp };
}

async function applyStudentRemovalTransaction(changes, uploadPaths) {
    const transactionId = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const staged = [];
    const committed = [];
    const deletedUploads = [];
    const rollbackErrors = [];

    try {
        for (const change of changes) {
            const temporaryPath = `${change.filePath}.${transactionId}.tmp`;
            const exists = fs.existsSync(change.filePath);
            const original = exists ? await fs.promises.readFile(change.filePath) : null;
            staged.push({ ...change, temporaryPath, exists, original });
            await change.writeTemp(temporaryPath);
        }

        for (const item of staged) {
            await fs.promises.rename(item.temporaryPath, item.filePath);
            committed.push(item);
        }

        for (const uploadPath of uploadPaths) {
            try {
                const original = await fs.promises.readFile(uploadPath);
                await fs.promises.unlink(uploadPath);
                deletedUploads.push({ uploadPath, original });
            } catch (error) {
                if (error.code !== "ENOENT") {
                    throw error;
                }
            }
        }
    } catch (error) {
        for (const deleted of deletedUploads.reverse()) {
            try {
                await fs.promises.writeFile(deleted.uploadPath, deleted.original);
            } catch (rollbackError) {
                rollbackErrors.push(rollbackError);
            }
        }
        for (const item of committed.reverse()) {
            try {
                if (item.exists) {
                    await fs.promises.writeFile(item.filePath, item.original);
                } else {
                    await fs.promises.unlink(item.filePath).catch(unlinkError => {
                        if (unlinkError.code !== "ENOENT") throw unlinkError;
                    });
                }
            } catch (rollbackError) {
                rollbackErrors.push(rollbackError);
            }
        }
        if (rollbackErrors.length) {
            error.rollbackErrors = rollbackErrors;
            console.error("Student removal rollback errors:", rollbackErrors);
        }
        throw error;
    } finally {
        for (const item of staged) {
            await fs.promises.unlink(item.temporaryPath).catch(cleanupError => {
                if (cleanupError.code !== "ENOENT") {
                    console.error("Could not remove student-removal temporary file:", cleanupError);
                }
            });
        }
    }
}

async function removeStudentAccount(studentIdentifier, roomIdentifier, removedBy, reason, removedById) {
    return withLock("room-allocation-cancel", () =>
        withLock("student-password-reset-store", async () => {
            const studentId = normalizedIdentity(studentIdentifier);
            const targetRoom = String(roomIdentifier || "").trim().toUpperCase();
            const removalReason = String(reason || "").trim();
            if (!studentId || !targetRoom) {
                const error = new Error("Student ID and Room Number are required.");
                error.statusCode = 400;
                throw error;
            }
            if (!removalReason) {
                const error = new Error("A reason for removal is required.");
                error.statusCode = 400;
                throw error;
            }

            const [
                students,
                registrations,
                rooms,
                leaves,
                outpasses,
                notifications,
                movements,
                qrTokens,
                removalHistory
            ] = await Promise.all([
                readCSV(studentsCsv),
                readCSV(registrationsCsv),
                readCSV(roomsCsv),
                readCSV(leaveCsv),
                readCSV(outpassCsv),
                readCSV(notificationsCsv),
                readCSV(movementsCsv),
                readCSV(qrTokensCsv),
                readCSV(ROOM_REMOVALS_CSV)
            ]);

            const matchingStudents = students.filter(student =>
                normalizedIdentity(student.admission_no) === studentId ||
                normalizedIdentity(student.roll_no) === studentId
            );
            if (matchingStudents.length === 0) {
                const error = new Error("Student not found.");
                error.statusCode = 404;
                throw error;
            }
            if (matchingStudents.length !== 1) {
                const error = new Error("Student ID matches multiple records; no data was removed.");
                error.statusCode = 409;
                throw error;
            }

            const student = matchingStudents[0];
            const identities = new Set(
                [student.admission_no, student.roll_no, student.email]
                    .map(normalizedIdentity)
                    .filter(Boolean)
            );
            const conflictingStudent = students.find(record =>
                record !== student &&
                matchesStudentIdentity(record, identities, ["admission_no", "roll_no", "email"])
            );
            if (conflictingStudent) {
                const error = new Error("Student identifiers are not unique; no data was removed.");
                error.statusCode = 409;
                throw error;
            }

            const currentRoom = String(student.room_no || "").trim().toUpperCase();
            if (
                String(student.status || "").trim().toLowerCase() !== "approved" ||
                !currentRoom ||
                currentRoom === "NOT ALLOCATED" ||
                currentRoom !== targetRoom
            ) {
                const error = new Error("Student is not currently allocated to this room.");
                error.statusCode = 409;
                throw error;
            }
            if (!rooms.some(room => String(room.room_id || "").trim().toUpperCase() === targetRoom)) {
                const error = new Error("Room not found.");
                error.statusCode = 404;
                throw error;
            }

            const requestIdentityFields = ["student_id", "admission_no", "roll_no", "email"];
            const deletedLeaves = leaves.filter(record =>
                matchesStudentIdentity(record, identities, requestIdentityFields)
            );
            const deletedOutpasses = outpasses.filter(record =>
                matchesStudentIdentity(record, identities, requestIdentityFields)
            );
            const deletedRequestIds = new Set(
                [...deletedLeaves, ...deletedOutpasses]
                    .map(record => normalizedIdentity(record.id))
                    .filter(Boolean)
            );
            const studentMovements = movements.filter(record =>
                matchesStudentIdentity(record, identities, ["student_id", "roll_no", "admission_no"])
            );
            const movementIds = new Set(
                studentMovements.map(record => normalizedIdentity(record.movement_id)).filter(Boolean)
            );
            const nextLeaves = leaves.filter(record => !deletedLeaves.includes(record));
            const nextOutpasses = outpasses.filter(record => !deletedOutpasses.includes(record));
            const nextMovements = movements.map(record => {
                if (!studentMovements.includes(record)) return record;
                return {
                    ...record,
                    request_id: "",
                    status: String(record.status || "").trim().toUpperCase() === "OUT"
                        ? "Removed"
                        : record.status
                };
            });
            const nextNotifications = notifications.filter(record =>
                !matchesStudentIdentity(record, identities, ["roll", "student_id", "admission_no", "email"])
            );
            const nextQrTokens = qrTokens.filter(record =>
                !matchesStudentIdentity(record, identities, ["student_id", "roll_no", "admission_no"]) &&
                !deletedRequestIds.has(normalizedIdentity(record.request_id)) &&
                !movementIds.has(normalizedIdentity(record.movement_id))
            );
            const nextStudents = students.filter(record => record !== student);
            const nextRegistrations = registrations.filter(record =>
                !matchesStudentIdentity(record, identities, ["admission_no", "roll_no", "email"])
            );
            const nextRooms = buildRoomRecords(rooms, nextStudents);
            const removedAt = new Date().toISOString();
            const nextRemovalId = removalHistory.reduce(
                (max, record) => Math.max(max, parseInt(record.removal_id || "0", 10) || 0),
                0
            ) + 1;
            const nextRemovalHistory = [{
                removal_id: String(nextRemovalId),
                student_id: String(student.admission_no || student.roll_no || "").trim(),
                roll_no: String(student.roll_no || student.admission_no || "").trim(),
                student_name: String(student.full_name || "").trim(),
                room_no: targetRoom,
                block: targetRoom[0] || "",
                reason: removalReason,
                removed_by_id: removedById,
                removed_by_name: removedBy,
                removed_at: removedAt,
                status: "Account Removed"
            }, ...removalHistory];

            const passwordResetRecords = fs.existsSync(studentPasswordResetsJson)
                ? JSON.parse(await fs.promises.readFile(studentPasswordResetsJson, "utf8"))
                : [];
            if (!Array.isArray(passwordResetRecords)) {
                throw new Error("Student password reset store must contain an array.");
            }
            const nextPasswordResetRecords = passwordResetRecords.filter(record =>
                normalizedIdentity(record.email) !== normalizedIdentity(student.email)
            );

            const remainingStudentUploads = [
                ...nextStudents.flatMap(record => [record.id_proof, record.passport_photo]),
                ...nextRegistrations.flatMap(record => [record.id_proof, record.passport_photo])
            ];
            const remainingRequestProofs = [
                ...nextLeaves,
                ...nextOutpasses
            ].map(record => record.proof);
            const retainedStudentUploads = new Set(remainingStudentUploads.map(value => String(value || "").trim()).filter(Boolean));
            const retainedRequestProofs = new Set(remainingRequestProofs.map(value => String(value || "").trim()).filter(Boolean));
            const uploadPaths = new Set();
            for (const value of [student.id_proof, student.passport_photo]) {
                if (!retainedStudentUploads.has(String(value || "").trim())) {
                    const uploadPath = getSafeUploadPath(value, studentUploadsDir);
                    if (uploadPath) uploadPaths.add(uploadPath);
                }
            }
            for (const record of [...deletedLeaves, ...deletedOutpasses]) {
                if (!retainedRequestProofs.has(String(record.proof || "").trim())) {
                    const uploadPath = getSafeUploadPath(record.proof, proofUploadsDir);
                    if (uploadPath) uploadPaths.add(uploadPath);
                }
            }

            const changes = [
                fileChange(studentsCsv, temporaryPath =>
                    writeCSV(temporaryPath, csvHeadersFor(students, studentHeaders), nextStudents)),
                fileChange(registrationsCsv, temporaryPath =>
                    writeCSV(temporaryPath, csvHeadersFor(registrations, studentHeaders), nextRegistrations)),
                fileChange(roomsCsv, temporaryPath =>
                    writeCSV(temporaryPath, csvHeadersFor(rooms, roomHeaders), nextRooms))
            ];
            if (fs.existsSync(leaveCsv)) {
                changes.push(fileChange(leaveCsv, temporaryPath =>
                    writeCSV(temporaryPath, csvHeadersFor(leaves, leaveHeaders), nextLeaves)));
            }
            if (fs.existsSync(outpassCsv)) {
                changes.push(fileChange(outpassCsv, temporaryPath =>
                    writeCSV(temporaryPath, csvHeadersFor(outpasses, outpassHeaders), nextOutpasses)));
            }
            if (fs.existsSync(movementsCsv)) {
                changes.push(fileChange(movementsCsv, temporaryPath =>
                    writeCSV(temporaryPath, csvHeadersFor(movements, movementHeaders), nextMovements)));
            }
            if (fs.existsSync(notificationsCsv)) {
                changes.push(fileChange(notificationsCsv, temporaryPath =>
                    writeCSV(temporaryPath, csvHeadersFor(notifications, notificationHeaders), nextNotifications)));
            }
            if (fs.existsSync(qrTokensCsv)) {
                changes.push(fileChange(qrTokensCsv, temporaryPath =>
                    writeCSV(temporaryPath, csvHeadersFor(qrTokens, qrTokenHeaders), nextQrTokens)));
            }
            changes.push(fileChange(ROOM_REMOVALS_CSV, temporaryPath =>
                writeCSV(temporaryPath, csvHeadersFor(removalHistory, roomRemovalHeaders), nextRemovalHistory)));
            if (fs.existsSync(studentPasswordResetsJson)) {
                changes.push(fileChange(studentPasswordResetsJson, temporaryPath =>
                    fs.promises.writeFile(temporaryPath, JSON.stringify(nextPasswordResetRecords, null, 2), "utf8")));
            }

            await applyStudentRemovalTransaction(changes, [...uploadPaths]);
            return {
                room: targetRoom,
                removedAt
            };
        })
    );
}

// Atomic student sync helper
async function updateStudentsAtomically(studentsList) {
    await writeCSV(studentsCsv, studentHeaders, studentsList);
    try {
        await writeCSV(registrationsCsv, studentHeaders, studentsList);
    } catch (e) {
        console.warn("Could not sync registrations.csv:", e.message);
    }
}

// Helper to compute live room details from students and rooms CSV
async function getLiveRooms() {
    let rooms = await readCSV(roomsCsv);
    const students = await readCSV(studentsCsv);

    // Fallback: If rooms is completely empty, initialize from defaults
    if (!rooms || rooms.length === 0) {
        const blocks = ["A", "B", "C", "D"];
        const floors = [1, 2, 3];
        rooms = [];
        blocks.forEach(b => {
            floors.forEach(f => {
                for (let num = 1; num <= 20; num++) {
                    const padNum = String(num).padStart(2, "0");
                    rooms.push({
                        room_id: `${b}${f}${padNum}`,
                        block: b,
                        floor: String(f),
                        capacity: "4",
                        occupied: "0",
                        status: "Available",
                        maintenance: "false",
                        occupants: ""
                    });
                }
            });
        });
        await writeCSV(roomsCsv, roomHeaders, rooms);
    }

    // Only students who are Approved with a valid room count as actively occupying a bed
    const approvedWithRoom = students.filter(s =>
        String(s.status || "").trim().toLowerCase() === "approved" &&
        s.room_no &&
        String(s.room_no).trim() !== "" &&
        String(s.room_no).trim().toLowerCase() !== "not allocated"
    );

    const liveRooms = rooms.map(room => {
        const matchingStudents = approvedWithRoom.filter(s =>
            String(s.room_no || "").trim().toUpperCase() === String(room.room_id || "").trim().toUpperCase()
        );

        const occupiedCount = matchingStudents.length;
        const capacity = parseInt(room.capacity || 4, 10);
        const isMaintenance = String(room.maintenance || "").toLowerCase() === "true";

        let status = "Available";
        if (isMaintenance) {
            status = "Maintenance";
        } else if (occupiedCount >= capacity) {
            status = "Full";
        } else if (occupiedCount > 0) {
            status = "Partially Filled";
        }

        const occupantsDetails = matchingStudents.map((s, idx) => ({
            id: s.admission_no || s.roll_no,
            roll: s.roll_no || s.admission_no,
            admissionNo: s.admission_no || "",
            name: s.full_name || "",
            dept: s.department || "",
            year: s.year || "",
            phone: s.phone_no || "",
            bed: idx + 1
        }));

        return {
            id: room.room_id,
            room_id: room.room_id,
            block: room.block || room.room_id[0] || "A",
            floor: room.floor || room.room_id[1] || "1",
            capacity: capacity,
            occupied: occupiedCount,
            available: Math.max(0, capacity - occupiedCount),
            status: status,
            maintenance: isMaintenance,
            occupants: occupantsDetails
        };
    });

    return { liveRooms, students, rooms };
}

async function cancelStudentRoomAllocation(
    studentIdentifier,
    roomIdentifier,
    removedBy = "Hostel Administration",
    reason = "",
    removedById = ""
) {
    return withLock("room-allocation-cancel", async () => {
        const studentId = String(studentIdentifier || "").trim().toLowerCase();
        const targetRoom = String(roomIdentifier || "").trim().toUpperCase();
        const removalReason = String(reason || "").trim();
        if (!studentId || !targetRoom) {
            const error = new Error("Student ID and Room Number are required.");
            error.statusCode = 400;
            throw error;
        }
        if (!removalReason) {
            const error = new Error("A reason for removal is required.");
            error.statusCode = 400;
            throw error;
        }

        const { liveRooms, students, rooms } = await getLiveRooms();
        const matchingStudents = students.map((student, index) => ({ student, index })).filter(({ student }) =>
            String(student.admission_no || "").trim().toLowerCase() === studentId ||
            String(student.roll_no || "").trim().toLowerCase() === studentId
        );

        if (matchingStudents.length === 0) {
            const error = new Error("Student not found.");
            error.statusCode = 404;
            throw error;
        }
        if (matchingStudents.length !== 1) {
            const error = new Error("Student identifier matches multiple records; no allocation was changed.");
            error.statusCode = 409;
            throw error;
        }

        const { student, index } = matchingStudents[0];
        const currentRoom = String(student.room_no || "").trim().toUpperCase();
        if (
            String(student.status || "").trim().toLowerCase() !== "approved" ||
            !currentRoom ||
            currentRoom === "NOT ALLOCATED" ||
            currentRoom !== targetRoom
        ) {
            const error = new Error("Student is not currently allocated to this room.");
            error.statusCode = 409;
            throw error;
        }

        if (!liveRooms.some(room => String(room.room_id || "").trim().toUpperCase() === targetRoom)) {
            const error = new Error("Room not found.");
            error.statusCode = 404;
            throw error;
        }

        const previousStudents = students.map(record => ({ ...record }));
        const previousRegistrations = await readCSV(registrationsCsv);
        const previousRooms = rooms.map(record => ({ ...record }));
        students[index].room_no = "";
        const removedAt = new Date().toISOString();
        const block = targetRoom[0] || "";

        try {
            await writeCSV(studentsCsv, studentHeaders, students);
            await writeCSV(registrationsCsv, studentHeaders, students);

            const updatedRooms = (await getLiveRooms()).liveRooms.map(room => ({
                room_id: room.room_id,
                block: room.block,
                floor: room.floor,
                capacity: String(room.capacity),
                occupied: String(room.occupied),
                status: room.status,
                maintenance: String(room.maintenance),
                occupants: room.occupants.map(occupant => occupant.roll || occupant.admissionNo).join(";")
            }));
            await writeCSV(roomsCsv, roomHeaders, updatedRooms);
        } catch (writeError) {
            const rollbackErrors = [];
            try { await writeCSV(studentsCsv, studentHeaders, previousStudents); } catch (error) { rollbackErrors.push(error); }
            try { await writeCSV(registrationsCsv, studentHeaders, previousRegistrations); } catch (error) { rollbackErrors.push(error); }
            try { await writeCSV(roomsCsv, roomHeaders, previousRooms); } catch (error) { rollbackErrors.push(error); }
            if (rollbackErrors.length) {
                console.error("Room allocation cancellation rollback errors:", rollbackErrors);
            }
            const error = new Error("Room allocation could not be cancelled.");
            error.statusCode = 500;
            error.writeError = writeError;
            throw error;
        }

        let notificationSent = true;
        try {
            const removalHistory = await readCSV(ROOM_REMOVALS_CSV);
            const nextRemovalId = removalHistory.reduce(
                (max, record) => Math.max(max, parseInt(record.removal_id || "0", 10) || 0),
                0
            ) + 1;
            removalHistory.unshift({
                removal_id: String(nextRemovalId),
                student_id: String(student.admission_no || student.roll_no || "").trim(),
                roll_no: String(student.roll_no || student.admission_no || "").trim(),
                student_name: String(student.full_name || "").trim(),
                room_no: targetRoom,
                block,
                reason: removalReason,
                removed_by_id: removedById,
                removed_by_name: removedBy,
                removed_at: removedAt,
                status: "Cancelled"
            });
            await writeCSV(ROOM_REMOVALS_CSV, roomRemovalHeaders, removalHistory);

            const previousNotifications = await readCSV(notificationsCsv);
            const nextNotificationId = previousNotifications.reduce(
                (max, notification) => Math.max(max, parseInt(notification.id || "0", 10) || 0),
                0
            ) + 1;
            const recipientRoll = String(student.roll_no || student.admission_no || "").trim();
            const studentNotification = {
                id: String(nextNotificationId),
                type: "warning",
                title: "Room Allocation Removed",
                text: `Dear Student, your hostel room allocation has been cancelled by the Warden. Previous Room Number: ${targetRoom}. Reason for Removal: ${removalReason}. Date: ${removedAt}.`,
                time: removedAt,
                read: "false",
                roll: recipientRoll,
                audience: "student"
            };
            const adminNotification = {
                id: String(nextNotificationId + 1),
                type: "warning",
                title: "Student Room Allocation Cancelled",
                text: `Student Name: ${student.full_name || ""}. Roll Number: ${recipientRoll}. Previous Room Number: ${targetRoom}. Block: ${block}. Removal Reason: ${removalReason}. Removed By: ${removedBy}. Date and Time: ${removedAt}.`,
                time: removedAt,
                read: "false",
                roll: "",
                audience: "admin"
            };
            await writeCSV(notificationsCsv, notificationHeaders, [
                studentNotification,
                adminNotification,
                ...previousNotifications
            ]);
        } catch (notificationError) {
            notificationSent = false;
            console.error("Room removal succeeded but notification/history integration failed:", notificationError.message);
        }

        const { password, ...safeStudent } = students[index];
        return {
            student: safeStudent,
            room: targetRoom,
            reason: removalReason,
            removedAt,
            removedBy: removedBy,
            notificationSent
        };
    });
}

// GET /api/rooms
const getAllRooms = async (req, res) => {
    try {
        const { block, floor, status, q } = req.query;
        const { liveRooms } = await getLiveRooms();
        let rooms = liveRooms;

        if (block) {
            rooms = rooms.filter(r => String(r.block).toUpperCase() === block.toUpperCase());
        }
        if (floor) {
            rooms = rooms.filter(r => String(r.floor) === String(floor));
        }
        if (status) {
            rooms = rooms.filter(r => String(r.status).toLowerCase() === status.toLowerCase());
        }
        if (q) {
            const query = q.toLowerCase();
            rooms = rooms.filter(r =>
                r.room_id.toLowerCase().includes(query) ||
                r.occupants.some(o => o.name.toLowerCase().includes(query) || (o.roll && o.roll.toLowerCase().includes(query)))
            );
        }

        return res.status(200).json({
            success: true,
            total: rooms.length,
            rooms: rooms
        });
    } catch (error) {
        console.error("Get rooms error:", error);
        return res.status(500).json({ success: false, message: "Server Error" });
    }
};

// GET /api/rooms/stats
const getRoomStats = async (req, res) => {
    try {
        const { liveRooms, students } = await getLiveRooms();

        // Dynamically compute total room capacity from the room records in database
        const totalRooms = liveRooms.length;
        const totalBeds = liveRooms.reduce((sum, r) => sum + (parseInt(r.capacity, 10) || 0), 0);

        // Count only approved students who have a room allocated
        const occupiedBeds = students.filter(s =>
            String(s.status || "").trim().toLowerCase() === "approved" &&
            s.room_no &&
            String(s.room_no).trim() !== "" &&
            String(s.room_no).trim().toLowerCase() !== "not allocated"
        ).length;

        const availableBeds = Math.max(0, totalBeds - occupiedBeds);

        const occupiedRooms = liveRooms.filter(r => r.occupied > 0).length;
        const availableRooms = liveRooms.filter(r => r.status === "Available").length;
        const partiallyFilledRooms = liveRooms.filter(r => r.status === "Partially Filled").length;
        const fullRooms = liveRooms.filter(r => r.status === "Full").length;
        const maintenanceRooms = liveRooms.filter(r => r.status === "Maintenance").length;

        // Waiting for allocation: students whose room is empty or unallocated and not rejected/inactive
        const waitingStudents = students.filter(s =>
            String(s.status || "").trim().toLowerCase() !== "rejected" &&
            String(s.status || "").trim().toLowerCase() !== "inactive" &&
            (!s.room_no || String(s.room_no).trim() === "" || String(s.room_no).trim().toLowerCase() === "not allocated")
        ).length;

        const stats = {
            totalRooms,
            totalBeds,
            occupiedBeds,
            filledBeds: occupiedBeds,
            availableBeds,
            vacantBeds: availableBeds,
            occupiedRooms,
            availableRooms,
            partiallyFilledRooms,
            fullRooms,
            maintenanceRooms,
            waitingStudents
        };

        return res.status(200).json({
            success: true,
            stats: stats
        });
    } catch (error) {
        console.error("Get room stats error:", error);
        return res.status(500).json({ success: false, message: "Server Error" });
    }
};

// GET /api/rooms/waiting-students
const getStudentsWaitingForAllocation = async (req, res) => {
    try {
        const students = await readCSV(studentsCsv);
        // A waiting student is any student whose room is empty or "Not Allocated" and status is not rejected or inactive
        const waiting = students.filter(s =>
            String(s.status || "").trim().toLowerCase() !== "rejected" &&
            String(s.status || "").trim().toLowerCase() !== "inactive" &&
            (!s.room_no || String(s.room_no).trim() === "" || String(s.room_no).trim().toLowerCase() === "not allocated")
        ).map((s, idx) => {
            const { password, ...safeStudent } = s;
            return {
                id: idx + 1,
                admissionNo: s.admission_no || "",
                roll: s.roll_no || s.admission_no || "",
                name: s.full_name || "",
                email: s.email || "",
                phone: s.phone_no || "",
                dept: s.department || "",
                year: s.year || "",
                parentPhone: s.parents_phone || "",
                address: s.address || "",
                room: s.room_no || "",
                status: s.status || "Pending",
                hostellerType: s.roll_no?.trim() ? "Senior" : "Fresher",
                registeredAt: s.created_at || ""
            };
        });

        return res.status(200).json({
            success: true,
            total: waiting.length,
            students: waiting
        });
    } catch (error) {
        console.error("Get waiting students error:", error);
        return res.status(500).json({ success: false, message: "Server Error", students: [] });
    }
};

// POST /api/rooms/allocate
const allocateRoom = async (req, res) => {
    try {
        const { student_id, admission_no, roll_no, room_no, bed, block, floor, approved_by, registration_status } = req.body;
        const targetId = String(student_id || roll_no || admission_no || "").trim().toLowerCase();
        const targetRoom = String(room_no || "").trim().toUpperCase();

        if (!targetId || !targetRoom) {
            return res.status(400).json({ success: false, message: "Student ID and Room Number are required." });
        }

        const { liveRooms, students } = await getLiveRooms();

        const sIdx = students.findIndex(s =>
            String(s.admission_no || "").trim().toLowerCase() === targetId ||
            String(s.roll_no || "").trim().toLowerCase() === targetId
        );

        if (sIdx === -1) {
            return res.status(404).json({ success: false, message: "Student not found in database." });
        }

        const currentStudent = students[sIdx];
        const existingRoom = String(currentStudent.room_no || "").trim().toUpperCase();

        // A room is an ACTIVE allocation only when the student is already Approved.
        // During a pending registration, room_no may contain stale/old data from a
        // previous attempt. Warden approval must be allowed to replace that value
        // with the newly selected Block/Floor/Room/Bed.
        const studentStatus = String(currentStudent.status || "").trim().toLowerCase();
        const requestStatus = String(registration_status || "").trim().toLowerCase();

        // A pending registration is a NEW allocation request. If an old/stale
        // room number exists on that pending row, it must not block allocation.
        // The frontend sends registration_status explicitly, so this remains true
        // even if the student record contains stale room data.
        const isPendingRegistration = requestStatus === "pending" || studentStatus === "pending";
        const hasActiveApprovedRoom =
            !isPendingRegistration &&
            studentStatus === "approved" &&
            existingRoom &&
            existingRoom !== "NOT ALLOCATED";

        if (hasActiveApprovedRoom && existingRoom !== targetRoom) {
            return res.status(400).json({
                success: false,
                message: `Student already has an active room allocation (Room ${existingRoom}). Please use Transfer Room instead.`
            });
        }

        const roomObj = liveRooms.find(r => String(r.room_id || "").toUpperCase() === targetRoom);
        if (!roomObj) {
            return res.status(404).json({ success: false, message: `Room ${targetRoom} not found in database.` });
        }

        if (roomObj.maintenance) {
            return res.status(400).json({ success: false, message: `Room ${targetRoom} is currently under maintenance.` });
        }

        // Prevent allocation into full room
        if (existingRoom !== targetRoom && roomObj.occupied >= roomObj.capacity) {
            return res.status(400).json({
                success: false,
                message: `Room ${targetRoom} is full (${roomObj.occupied}/${roomObj.capacity} capacity).`
            });
        }

        // Prevent double bed occupancy if bed number is specified
        if (bed) {
            const bedNum = parseInt(bed, 10);
            if (isNaN(bedNum) || bedNum < 1 || bedNum > roomObj.capacity) {
                return res.status(400).json({
                    success: false,
                    message: `Invalid bed number ${bed}. Room ${targetRoom} has beds 1 to ${roomObj.capacity}.`
                });
            }
            const bedOccupied = (roomObj.occupants || []).some(o =>
                parseInt(o.bed, 10) === bedNum &&
                String(o.roll || o.id || "").toLowerCase() !== targetId
            );
            if (bedOccupied) {
                return res.status(400).json({
                    success: false,
                    message: `Bed ${bedNum} in Room ${targetRoom} is already occupied.`
                });
            }
        }

        // Update student record
        students[sIdx].room_no = targetRoom;
        students[sIdx].status = "Approved";
        students[sIdx].approved_date = students[sIdx].approved_date || new Date().toLocaleDateString("en-IN");
        students[sIdx].approved_by = approved_by || students[sIdx].approved_by || "Warden";

        // Save atomically to students.csv and registrations.csv
        await updateStudentsAtomically(students);

        // Sync rooms.csv occupancy records
        const freshRooms = (await getLiveRooms()).liveRooms;
        const updatedRawRooms = freshRooms.map(r => ({
            room_id: r.room_id,
            block: r.block,
            floor: r.floor,
            capacity: String(r.capacity),
            occupied: String(r.occupied),
            status: r.status,
            maintenance: String(r.maintenance),
            occupants: r.occupants.map(o => o.roll || o.admissionNo).join(";")
        }));
        await writeCSV(roomsCsv, roomHeaders, updatedRawRooms);

        const { password, ...safeStudent } = students[sIdx];
        const allocatedRoom = freshRooms.find(r => String(r.room_id).toUpperCase() === targetRoom);

        // Approval email is sent only after the room has been successfully allocated.
        // This keeps registration approval and room allocation as one Warden action.
        sendStudentApprovalEmail({
            ...students[sIdx],
            room_no: targetRoom,
            room_block: allocatedRoom?.block || block || "",
            room_floor: allocatedRoom?.floor || floor || "",
            room_bed: bed || ""
        }).catch(emailError => {
            console.error("Could not send student approval email:", emailError.message);
        });

        return res.status(200).json({
            success: true,
            message: `Room ${targetRoom} allocated successfully to ${students[sIdx].full_name}.`,
            student: safeStudent,
            room: freshRooms.find(r => r.room_id === targetRoom)
        });

    } catch (error) {
        console.error("Allocate room error:", error);
        return res.status(500).json({ success: false, message: "Server Error" });
    }
};

// POST /api/rooms/vacate
const vacateRoom = async (req, res) => {
    try {
        const { student_id, admission_no, roll_no, reason } = req.body;
        const targetId = String(student_id || roll_no || admission_no || "").trim().toLowerCase();
        const removalReason = String(reason || "").trim();

        if (!targetId) {
            return res.status(400).json({ success: false, message: "Student ID is required." });
        }
        if (!removalReason) {
            return res.status(400).json({ success: false, message: "A reason for removal is required." });
        }

        const { students } = await getLiveRooms();
        const matches = students.filter(s =>
            String(s.admission_no || "").trim().toLowerCase() === targetId ||
            String(s.roll_no || "").trim().toLowerCase() === targetId
        );

        if (matches.length === 0) {
            return res.status(404).json({ success: false, message: "Student not found in database." });
        }
        if (matches.length !== 1) {
            return res.status(409).json({ success: false, message: "Student identifier matches multiple records." });
        }

        const oldRoom = String(matches[0].room_no || "").trim();
        if (!oldRoom || oldRoom.toLowerCase() === "not allocated") {
            return res.status(409).json({ success: false, message: "Student is not currently allocated to a room." });
        }
        const removedByName = String(req.warden?.full_name || req.warden?.employee_id || "Hostel Warden").trim();
        const result = await cancelStudentRoomAllocation(
            targetId,
            oldRoom,
            removedByName,
            removalReason,
            String(req.warden?.employee_id || "").trim()
        );

        return res.status(200).json({
            success: true,
            message: `Student ${result.student.full_name} vacated from Room ${oldRoom}.`,
            oldRoom,
            notificationSent: result.notificationSent
        });
    } catch (error) {
        console.error("Vacate room error:", error);
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.statusCode ? error.message : "Server Error"
        });
    }
};

const cancelStudentRoomAllocationByWarden = async (req, res) => {
    try {
        const reason = String(req.body?.reason || "").trim();
        if (!reason) {
            return res.status(400).json({
                success: false,
                message: "A reason for removal is required."
            });
        }
        const removedByName = String(
            req.warden.full_name ||
            req.warden.employee_id ||
            "Hostel Warden"
        ).trim();
        const result = await removeStudentAccount(
            req.params.studentId,
            req.params.roomId,
            removedByName,
            reason,
            String(req.warden.employee_id || "").trim()
        );
        return res.status(200).json({
            success: true,
            message: "Student account and associated records were removed successfully. The room is available.",
            ...result
        });
    } catch (error) {
        if (!error.statusCode || error.statusCode >= 500) {
            console.error("Warden room allocation cancellation error:", error);
        }
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.statusCode
                ? error.message
                : error.rollbackErrors?.length
                    ? "Student removal failed and rollback was incomplete. Contact support to verify the records."
                    : "Student removal failed. All changes were rolled back."
        });
    }
};

// POST /api/rooms/transfer
const transferRoom = async (req, res) => {
    let rollbackFailed = false;
    try {
        const { student_id, admission_no, roll_no, new_room_no } = req.body;
        const targetId = String(student_id || roll_no || admission_no || "").trim().toLowerCase();
        const targetRoom = String(new_room_no || "").trim().toUpperCase();

        if (!targetId || !targetRoom) {
            return res.status(400).json({ success: false, message: "Student ID and New Room Number are required." });
        }

        const { liveRooms, students, rooms } = await getLiveRooms();
        const matchingStudents = students.map((student, index) => ({ student, index })).filter(({ student }) =>
            String(student.admission_no || "").trim().toLowerCase() === targetId ||
            String(student.roll_no || "").trim().toLowerCase() === targetId
        );

        if (matchingStudents.length === 0) {
            return res.status(404).json({ success: false, message: "Student not found." });
        }

        if (matchingStudents.length !== 1) {
            return res.status(409).json({ success: false, message: "Student identifier matches multiple records; no room was changed." });
        }

        const sIdx = matchingStudents[0].index;
        const currentStudent = students[sIdx];
        const oldRoom = String(currentStudent.room_no || "").trim().toUpperCase();
        if (String(currentStudent.status || "").trim().toLowerCase() !== "approved" || !oldRoom || oldRoom === "NOT ALLOCATED") {
            return res.status(400).json({ success: false, message: "Only an approved student with an existing room allocation can be transferred." });
        }
        if (oldRoom === targetRoom) {
            return res.status(400).json({ success: false, message: "The student is already allocated to that room." });
        }

        const roomObj = liveRooms.find(r => String(r.room_id || "").toUpperCase() === targetRoom);
        if (!roomObj) {
            return res.status(404).json({ success: false, message: `Room ${targetRoom} not found.` });
        }

        if (roomObj.maintenance) {
            return res.status(400).json({ success: false, message: `Room ${targetRoom} is under maintenance.` });
        }

        if (!Number.isFinite(roomObj.capacity) || roomObj.capacity < 1 || roomObj.occupied >= roomObj.capacity) {
            return res.status(400).json({ success: false, message: `Room ${targetRoom} is full.` });
        }

        const previousStudents = students.map(student => ({ ...student }));
        const previousRegistrations = await readCSV(registrationsCsv);
        const previousRooms = rooms.map(room => ({ ...room }));
        students[sIdx].room_no = targetRoom;

        try {
            await writeCSV(studentsCsv, studentHeaders, students);
            await writeCSV(registrationsCsv, studentHeaders, students);

            const refreshedRooms = (await getLiveRooms()).liveRooms;
            const roomRecords = refreshedRooms.map(room => ({
                room_id: room.room_id,
                block: room.block,
                floor: room.floor,
                capacity: String(room.capacity),
                occupied: String(room.occupied),
                status: room.status,
                maintenance: String(room.maintenance),
                occupants: room.occupants.map(occupant => occupant.roll || occupant.admissionNo).join(";")
            }));
            await writeCSV(roomsCsv, roomHeaders, roomRecords);
        } catch (writeError) {
            const rollbackErrors = [];
            try { await writeCSV(studentsCsv, studentHeaders, previousStudents); } catch (error) { rollbackErrors.push(error); }
            try { await writeCSV(registrationsCsv, studentHeaders, previousRegistrations); } catch (error) { rollbackErrors.push(error); }
            try { await writeCSV(roomsCsv, roomHeaders, previousRooms); } catch (error) { rollbackErrors.push(error); }
            if (rollbackErrors.length) {
                rollbackFailed = true;
                console.error("Room transfer rollback errors:", rollbackErrors);
            }
            throw writeError;
        }

        return res.status(200).json({
            success: true,
            message: `Student ${currentStudent.full_name} transferred from Room ${oldRoom} to Room ${targetRoom}.`,
            oldRoom,
            newRoom: targetRoom
        });
    } catch (error) {
        console.error("Transfer room error:", error);
        return res.status(500).json({
            success: false,
            message: rollbackFailed
                ? "Room transfer failed and rollback was incomplete. Please verify the room allocation CSV records."
                : "Room transfer failed; the previous allocation was restored."
        });
    }
};

// POST /api/rooms/maintenance
const toggleMaintenance = async (req, res) => {
    try {
        const { room_id, maintenance } = req.body;
        if (!room_id) {
            return res.status(400).json({ success: false, message: "Room ID is required." });
        }

        const rooms = await readCSV(roomsCsv);
        const idx = rooms.findIndex(r => String(r.room_id || "").trim().toUpperCase() === String(room_id).trim().toUpperCase());

        if (idx !== -1) {
            rooms[idx].maintenance = String(maintenance === undefined ? (rooms[idx].maintenance !== "true") : maintenance);
            await writeCSV(roomsCsv, roomHeaders, rooms);
        }

        return res.status(200).json({
            success: true,
            message: `Maintenance status updated for room ${room_id}.`
        });
    } catch (error) {
        console.error("Toggle maintenance error:", error);
        return res.status(500).json({ success: false, message: "Server Error" });
    }
};

module.exports = {
    getAllRooms,
    getRoomStats,
    getStudentsWaitingForAllocation,
    allocateRoom,
    vacateRoom,
    cancelStudentRoomAllocationByWarden,
    cancelStudentRoomAllocation,
    removeStudentAccount,
    transferRoom,
    toggleMaintenance
};

