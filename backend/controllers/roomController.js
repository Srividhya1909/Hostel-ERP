const path = require("path");
const { readCSV, writeCSV } = require("../services/csvService");
const {
    roomHeaders,
    studentHeaders,
    notificationHeaders,
   roomRemovalHeaders,
   ROOM_REMOVALS_CSV,
   vacatedStudentHeaders,
   VACATED_STUDENTS_CSV
} = require("../services/dbInit");
const { sendStudentApprovalEmail } = require("../services/emailService");
const { withLock } = require("../services/asyncLock");

const roomsCsv = path.join(__dirname, "../database/rooms.csv");
const studentsCsv = path.join(__dirname, "../database/students.csv");
const registrationsCsv = path.join(__dirname, "../database/registrations.csv");
const notificationsCsv = path.join(__dirname, "../database/notifications.csv");
const vacatedStudentsCsv = VACATED_STUDENTS_CSV;

function getExpectedRoomBlock(gender) {
    const normalizedGender = String(gender || "").trim().toLowerCase();
    if (normalizedGender === "male") return "A";
    if (normalizedGender === "female") return "B";
    return "";
}

function validateStudentRoomBlock(student, room, operation = "allocated") {
    const gender = String(student.gender || "").trim().toLowerCase();
    const expectedBlock = getExpectedRoomBlock(gender);
    if (!expectedBlock) {
        return "Student gender is missing or invalid; room allocation requires Male or Female.";
    }

    const roomBlock = String(room.block || "").trim().toUpperCase();
    if (!roomBlock) {
        return "The selected room does not have a valid block in the room database.";
    }
    if (roomBlock !== expectedBlock) {
        const genderLabel = gender === "male" ? "Male" : "Female";
        if (operation === "transferred") {
            return `${genderLabel} students can only be transferred within Block ${expectedBlock}.`;
        }
        return `${genderLabel} students can only be allocated to Block ${expectedBlock} rooms.`;
    }
    return "";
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

    // An empty rooms CSV is a valid state after an Admin deletes the final room/block.
    // Never recreate the default room inventory automatically.
    if (!rooms || rooms.length === 0) {
        return { liveRooms: [], students, rooms: [] };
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
            id: s.roll_no || "" ,
            roll: s.roll_no || "",
            name: s.full_name || "",
            dept: s.department || "",
            year: s.year || "",
            phone: s.phone_no || "",
            bed: idx + 1
        }));

        return {
            id: room.room_id,
            room_id: room.room_id,
            block: room.block || "",
            floor: room.floor || "",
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
        const { liveRooms, students } = await getLiveRooms();
        let rooms = liveRooms;

        if (req.wardenAllowedGender) {
            const allowedBlock = getExpectedRoomBlock(req.wardenAllowedGender);
            rooms = rooms.filter(room => String(room.block || "").trim().toUpperCase() === allowedBlock);
            const allowedStudentIds = new Set();
            students.forEach(student => {
                if (String(student.gender || "").trim().toLowerCase() === req.wardenAllowedGender.toLowerCase()) {
                    [student.admission_no, student.roll_no].forEach(identifier => {
                        const normalizedId = String(identifier || "").trim().toLowerCase();
                        if (normalizedId) allowedStudentIds.add(normalizedId);
                    });
                }
            });
            rooms = rooms.map(room => ({
                ...room,
                occupants: room.occupants.filter(occupant =>
                    allowedStudentIds.has(String(occupant.id || "").trim().toLowerCase()) ||
                    allowedStudentIds.has(String(occupant.roll || "").trim().toLowerCase())
                )
            }));
        }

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
        const allowedBlock = req.wardenAllowedGender
            ? getExpectedRoomBlock(req.wardenAllowedGender)
            : "";
        const scopedRooms = allowedBlock
            ? liveRooms.filter(room => String(room.block || "").trim().toUpperCase() === allowedBlock)
            : liveRooms;
        const scopedStudents = req.wardenAllowedGender
            ? students.filter(student =>
                String(student.gender || "").trim().toLowerCase() === req.wardenAllowedGender.toLowerCase()
            )
            : students;

        // Dynamically compute total room capacity from the room records in database
        const totalRooms = scopedRooms.length;
        const totalBeds = scopedRooms.reduce((sum, r) => sum + (parseInt(r.capacity, 10) || 0), 0);

        const occupiedBeds = scopedRooms.reduce((sum, room) => sum + room.occupied, 0);

        const availableBeds = Math.max(0, totalBeds - occupiedBeds);

        const occupiedRooms = scopedRooms.filter(r => r.occupied > 0).length;
        const availableRooms = scopedRooms.filter(r => r.status === "Available").length;
        const partiallyFilledRooms = scopedRooms.filter(r => r.status === "Partially Filled").length;
        const fullRooms = scopedRooms.filter(r => r.status === "Full").length;
        const maintenanceRooms = scopedRooms.filter(r => r.status === "Maintenance").length;

        // Waiting for allocation: students whose room is empty or unallocated and not rejected/inactive
        const waitingStudents = scopedStudents.filter(s =>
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
            (!req.wardenAllowedGender ||
                String(s.gender || "").trim().toLowerCase() === req.wardenAllowedGender.toLowerCase()) &&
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
        if (
            req.wardenAllowedGender &&
            String(currentStudent.gender || "").trim().toLowerCase() !== req.wardenAllowedGender.toLowerCase()
        ) {
            return res.status(403).json({
                success: false,
                message: "You can only manage students assigned to your hostel."
            });
        }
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
        const roomObj = liveRooms.find(r => String(r.room_id || "").toUpperCase() === targetRoom);
        if (roomObj) {
            const blockValidationError = validateStudentRoomBlock(currentStudent, roomObj);
            if (blockValidationError) {
                return res.status(400).json({ success: false, message: blockValidationError });
            }
        }

        const existingRoomIsAvailable = liveRooms.some(room =>
            String(room.room_id || "").trim().toUpperCase() === existingRoom
        );
        const hasActiveApprovedRoom =
            !isPendingRegistration &&
            studentStatus === "approved" &&
            existingRoom &&
            existingRoom !== "NOT ALLOCATED" &&
            existingRoomIsAvailable;

        if (hasActiveApprovedRoom && existingRoom !== targetRoom) {
            return res.status(400).json({
                success: false,
                message: `Student already has an active room allocation (Room ${existingRoom}). Please use Transfer Room instead.`
            });
        }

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

// POST /api/rooms/vacate
// Permanently vacate a student from the hostel.
const vacateRoom = async (req, res) => {
    try {
        const { student_id, admission_no, roll_no, reason } = req.body;

        const targetId = String(
            student_id || roll_no || admission_no || ""
        ).trim().toLowerCase();

        const vacationReason = String(reason || "").trim();

        if (!targetId) {
            return res.status(400).json({
                success: false,
                message: "Student ID is required."
            });
        }

        if (!vacationReason) {
            return res.status(400).json({
                success: false,
                message: "A reason for hostel vacation is required."
            });
        }

        return await withLock("permanent-hostel-vacation", async () => {
            const students = await readCSV(studentsCsv);

            const matches = students
                .map((student, index) => ({ student, index }))
                .filter(({ student }) =>
                    String(student.admission_no || "").trim().toLowerCase() === targetId ||
                    String(student.roll_no || "").trim().toLowerCase() === targetId
                );

            if (matches.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: "Student not found."
                });
            }

            if (matches.length !== 1) {
                return res.status(409).json({
                    success: false,
                    message: "Student identifier matches multiple records."
                });
            }

            const { student, index } = matches[0];

            if (String(student.status || "").trim().toLowerCase() === "vacated") {
                return res.status(409).json({
                    success: false,
                    message: "This student has already vacated the hostel."
                });
            }

            const previousRoom = String(student.room_no || "").trim();
            const vacatedAt = new Date().toISOString();

            const wardenName = String(
                req.warden?.full_name ||
                req.warden?.employee_id ||
                "Hostel Warden"
            ).trim();

            const wardenId = String(
                req.warden?.employee_id || ""
            ).trim();

            const previousStudents = students.map(record => ({ ...record }));
            const previousRegistrations = await readCSV(registrationsCsv);
            const previousRooms = (await readCSV(roomsCsv)).map(record => ({ ...record }));
            const previousVacatedRecords = await readCSV(vacatedStudentsCsv);

            const vacatedRecord = {
                admission_no: student.admission_no || "",
                roll_no: student.roll_no || "",
                full_name: student.full_name || "",
                email: student.email || "",
                department: student.department || "",
                previous_room_no: previousRoom,
                vacated_reason: vacationReason,
                vacated_at: vacatedAt,
                vacated_by_id: wardenId,
                vacated_by_name: wardenName
            };

            students[index].status = "Vacated";
            students[index].room_no = "";

            try {
                await writeCSV(studentsCsv, studentHeaders, students);
                await writeCSV(registrationsCsv, studentHeaders, students);
                await writeCSV(vacatedStudentsCsv, vacatedStudentHeaders, [
                    vacatedRecord,
                    ...previousVacatedRecords
                ]);

                const updatedRooms = (await getLiveRooms()).liveRooms.map(room => ({
                    room_id: room.room_id,
                    block: room.block,
                    floor: room.floor,
                    capacity: String(room.capacity),
                    occupied: String(room.occupied),
                    status: room.status,
                    maintenance: String(room.maintenance),
                    occupants: room.occupants
                        .map(occupant => occupant.roll || occupant.admissionNo)
                        .join(";")
                }));

                await writeCSV(roomsCsv, roomHeaders, updatedRooms);

            } catch (writeError) {
                const rollbackErrors = [];

                try {
                    await writeCSV(studentsCsv, studentHeaders, previousStudents);
                } catch (error) {
                    rollbackErrors.push(error);
                }

                try {
                    await writeCSV(registrationsCsv, studentHeaders, previousRegistrations);
                } catch (error) {
                    rollbackErrors.push(error);
                }

                try {
                    await writeCSV(roomsCsv, roomHeaders, previousRooms);
                } catch (error) {
                    rollbackErrors.push(error);
                }

                try {
                    await writeCSV(vacatedStudentsCsv, vacatedStudentHeaders, previousVacatedRecords);
                } catch (error) {
                    rollbackErrors.push(error);
                }

                if (rollbackErrors.length) {
                    console.error("Hostel vacation rollback errors:", rollbackErrors);
                }

                throw new Error("Permanent hostel vacation could not be completed.");
            }

            const { password, ...safeStudent } = students[index];

            return res.status(200).json({
                success: true,
                message: `${student.full_name} has permanently vacated the hostel.`,
                student: safeStudent,
                previousRoom,
                vacatedAt
            });
        });

    } catch (error) {
        console.error("Permanent hostel vacation error:", error);

        return res.status(500).json({
            success: false,
            message: error.message || "Server Error"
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
        const result = await cancelStudentRoomAllocation(
            req.params.studentId,
            req.params.roomId,
            removedByName,
            reason,
            String(req.warden.employee_id || "").trim()
        );
        return res.status(200).json({
            success: true,
            message: "Room allocation cancelled successfully. The student was notified.",
            ...result
        });
    } catch (error) {
        if (!error.statusCode || error.statusCode >= 500) {
            console.error("Warden room allocation cancellation error:", error);
        }
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.statusCode ? error.message : "Room allocation could not be cancelled."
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
        if (
            req.wardenAllowedGender &&
            String(currentStudent.gender || "").trim().toLowerCase() !== req.wardenAllowedGender.toLowerCase()
        ) {
            return res.status(403).json({
                success: false,
                message: "You can only manage students assigned to your hostel."
            });
        }
        const oldRoom = String(currentStudent.room_no || "").trim().toUpperCase();
        if (String(currentStudent.status || "").trim().toLowerCase() !== "approved" || !oldRoom || oldRoom === "NOT ALLOCATED") {
            return res.status(400).json({ success: false, message: "Only an approved student with an existing room allocation can be transferred." });
        }
        if (oldRoom === targetRoom) {
            return res.status(400).json({ success: false, message: "The student is already allocated to that room." });
        }

        const oldRoomRecord = rooms.find(room =>
            String(room.room_id || "").trim().toUpperCase() === oldRoom
        );
        if (!oldRoomRecord) {
            return res.status(409).json({ success: false, message: `Current room ${oldRoom} was not found in the room database.` });
        }

        const sourceBlockValidationError = validateStudentRoomBlock(currentStudent, oldRoomRecord, "transferred");
        if (sourceBlockValidationError) {
            return res.status(400).json({ success: false, message: sourceBlockValidationError });
        }

        const roomObj = liveRooms.find(r => String(r.room_id || "").toUpperCase() === targetRoom);
        if (!roomObj) {
            return res.status(404).json({ success: false, message: `Room ${targetRoom} not found.` });
        }

        const destinationBlockValidationError = validateStudentRoomBlock(currentStudent, roomObj, "transferred");
        if (destinationBlockValidationError) {
            return res.status(400).json({ success: false, message: destinationBlockValidationError });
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
    transferRoom,
    toggleMaintenance,
    getExpectedRoomBlock,
    validateStudentRoomBlock
};

