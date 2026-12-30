
const fs = require("fs");
const path = require("path");
const csvService = require("./csvService");
const {
    STUDENTS_CSV,
    REGISTRATIONS_CSV,
    ROOMS_CSV,
    QR_TOKENS_CSV,
    studentHeaders,
    roomHeaders,
    qrTokenHeaders,
    vacatedStudentHeaders
} = require("./dbInit");
const { withLock } = require("./asyncLock");

const databaseDirectory = path.dirname(STUDENTS_CSV);

const files = {
    students: STUDENTS_CSV,
    registrations: REGISTRATIONS_CSV,
    rooms: ROOMS_CSV,
    qrTokens: QR_TOKENS_CSV,
    vacatedHistory: path.join(databaseDirectory, "vacated_students.csv"),
    studentPasswordResets: path.join(databaseDirectory, "student_password_resets.json"),
    passwordResets: path.join(databaseDirectory, "password_resets.json")
};

function normalize(value) {
    return String(value || "").trim().toLowerCase();
}

function readJsonArray(filePath) {
    if (!fs.existsSync(filePath)) return null;

    const records = JSON.parse(fs.readFileSync(filePath, "utf8"));

    if (!Array.isArray(records)) {
        throw new Error(`${path.basename(filePath)} must contain a JSON array.`);
    }

    return records;
}

function updateRoomOccupancy(rooms, students, roomNumber) {
    const targetRoom = normalize(roomNumber);

    if (
        !targetRoom ||
        targetRoom === "not allocated" ||
        !rooms.some(room => normalize(room.room_id) === targetRoom)
    ) {
        return null;
    }

    return rooms.map(room => {
        const roomId = normalize(room.room_id);

        if (roomId !== targetRoom) return room;

        const occupants = students.filter(student =>
            normalize(student.status) === "approved" &&
            normalize(student.room_no) === roomId
        );

        const capacity = parseInt(room.capacity || "4", 10);
        const maintenance = normalize(room.maintenance) === "true";

        return {
            ...room,
            occupied: String(occupants.length),
            status: maintenance
                ? "Maintenance"
                : occupants.length >= capacity
                    ? "Full"
                    : occupants.length > 0
                        ? "Partially Filled"
                        : "Available",
            occupants: occupants.map(student => student.roll_no).join(";")
        };
    });
}

function snapshotFiles(filePaths) {
    return new Map(filePaths.map(filePath => [
        filePath,
        fs.existsSync(filePath) ? fs.readFileSync(filePath) : null
    ]));
}

function restoreFiles(snapshots) {
    const errors = [];

    for (const [filePath, contents] of snapshots) {
        try {
            if (contents === null) {
                if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
            } else {
                fs.writeFileSync(filePath, contents);
            }
        } catch (error) {
            errors.push(error);
        }
    }

    return errors;
}

async function permanentlyRemoveStudentRecord(
    rollNumber,
    dataFiles = files,
    vacatingInfo = {}
) {
    const targetRoll = normalize(rollNumber);
    const reason = String(vacatingInfo.reason || "").trim();

    if (!targetRoll) {
        const error = new Error("Roll number is required.");
        error.statusCode = 400;
        throw error;
    }

    if (!reason || reason.length > 500 || normalize(reason) === "other") {
        const error = new Error("A valid vacating reason of up to 500 characters is required.");
        error.statusCode = 400;
        throw error;
    }

    return withLock("student-password-reset-store", () =>
        withLock("student-permanent-removal", async () => {

            const students = await csvService.readCSV(dataFiles.students);

            const matches = students.filter(student =>
                normalize(student.roll_no) === targetRoll
            );

            if (matches.length === 0) {
                const error = new Error("Student not found.");
                error.statusCode = 404;
                throw error;
            }

            if (matches.length !== 1) {
                const error = new Error("Roll number matches multiple student records.");
                error.statusCode = 409;
                throw error;
            }

            const student = matches[0];
            const vacatedHistory = await csvService.readCSV(dataFiles.vacatedHistory);

            const remainingStudents = students.filter(record =>
                normalize(record.roll_no) !== targetRoll
            );

            const registrationRows = fs.existsSync(dataFiles.registrations)
                ? await csvService.readCSV(dataFiles.registrations)
                : remainingStudents;

            const studentIdentifiers = new Set([
                student.roll_no
            ].map(normalize).filter(Boolean));

            const registrations = registrationRows.filter(record =>
                normalize(record.roll_no) !== targetRoll
            );

            const rooms = fs.existsSync(dataFiles.rooms)
                ? await csvService.readCSV(dataFiles.rooms)
                : null;

            const qrTokens = fs.existsSync(dataFiles.qrTokens)
                ? await csvService.readCSV(dataFiles.qrTokens)
                : null;

            const studentPasswordResets = readJsonArray(dataFiles.studentPasswordResets);
            const passwordResets = readJsonArray(dataFiles.passwordResets);

            const studentEmail = normalize(student.email);

            const updatedQrTokens = qrTokens && qrTokens.filter(token =>
                !studentIdentifiers.has(normalize(token.student_id)) &&
                !studentIdentifiers.has(normalize(token.roll_no))
            );

            const updatedStudentPasswordResets = studentPasswordResets &&
                studentPasswordResets.filter(record =>
                    !studentEmail || normalize(record.email) !== studentEmail
                );

            const updatedPasswordResets = passwordResets &&
                passwordResets.filter(record =>
                    !studentEmail ||
                    normalize(record.email) !== studentEmail ||
                    normalize(record.role || "student") !== "student"
                );

            const updatedRooms = rooms &&
                updateRoomOccupancy(rooms, remainingStudents, student.room_no);
            const roomValue = String(student.room_no || "").trim();
                        let previousRoom = normalize(roomValue) === "not allocated"
                ? ""
                : roomValue;
            let previousBlock = (previousRoom.match(/^([A-Z])/i) || [])[1] || "";

            // No room now: use the last room this student was removed from
            if (!previousRoom) {
                const removalsFile = path.join(
                    path.dirname(dataFiles.students), "room_removals.csv"
                );
                const removals = fs.existsSync(removalsFile)
                    ? await csvService.readCSV(removalsFile)
                    : [];
                const last = removals
                    .filter(row => normalize(row.roll_no) === targetRoll)
                    .sort((a, b) => String(b.removed_at).localeCompare(String(a.removed_at)))[0];
                if (last) {
                    previousRoom = last.room_no || "";
                    previousBlock = last.block || "";
                }
            }
            const vacatedRecord = {
                roll_no: student.roll_no || "",
                admission_no: student.admission_no || "",
                full_name: student.full_name || "",
                gender: student.gender || "",
                email: student.email || "",
                phone_no: student.phone_no || "",
                department: student.department || "",
                year: student.year || "",
                parents_phone: student.parents_phone || "",
                address: student.address || "",
                id_proof: student.id_proof || "",
                passport_photo: student.passport_photo || "",
                previous_block: previousBlock.toUpperCase(),
                previous_room_no: previousRoom,
                previous_bed: student.bed || "",
                vacated_reason: reason,
                vacated_at: new Date().toISOString(),
                vacated_by_id: String(vacatingInfo.wardenId || "").trim(),
                vacated_by_name: String(vacatingInfo.wardenName || "").trim()
            };

            const affectedFiles = [
                dataFiles.vacatedHistory,
                dataFiles.students,
                dataFiles.registrations,
                ...(rooms ? [dataFiles.rooms] : []),
                ...(qrTokens ? [dataFiles.qrTokens] : []),
                ...(studentPasswordResets ? [dataFiles.studentPasswordResets] : []),
                ...(passwordResets ? [dataFiles.passwordResets] : [])
            ];

            const snapshots = snapshotFiles(affectedFiles);

            try {
                await csvService.writeCSV(
                    dataFiles.vacatedHistory,
                    vacatedStudentHeaders,
                    [...vacatedHistory, vacatedRecord]
                );

                await csvService.writeCSV(
                    dataFiles.students,
                    studentHeaders,
                    remainingStudents
                );

                await csvService.writeCSV(
                    dataFiles.registrations,
                    studentHeaders,
                    registrations
                );

                if (updatedRooms) {
                    await csvService.writeCSV(
                        dataFiles.rooms,
                        roomHeaders,
                        updatedRooms
                    );
                }

                if (updatedQrTokens) {
                    await csvService.writeCSV(
                        dataFiles.qrTokens,
                        qrTokenHeaders,
                        updatedQrTokens
                    );
                }

                if (updatedStudentPasswordResets) {
                    fs.writeFileSync(
                        dataFiles.studentPasswordResets,
                        JSON.stringify(updatedStudentPasswordResets, null, 2),
                        "utf8"
                    );
                }

                if (updatedPasswordResets) {
                    fs.writeFileSync(
                        dataFiles.passwordResets,
                        JSON.stringify(updatedPasswordResets, null, 2),
                        "utf8"
                    );
                }

            } catch (writeError) {
                const rollbackErrors = restoreFiles(snapshots);

                if (rollbackErrors.length) {
                    console.error(
                        "Permanent student removal rollback errors:",
                        rollbackErrors
                    );

                    const error = new Error(
                        "Student removal failed and rollback was incomplete. Verify the student data files before retrying."
                    );

                    error.statusCode = 500;
                    error.cause = writeError;
                    throw error;
                }

                throw writeError;
            }

            return {
                roll_no: student.roll_no,
                full_name: student.full_name,
                previous_room_no: previousRoom,
                vacated_reason: reason,
                vacated_at: vacatedRecord.vacated_at
            };
        })
    );
}

module.exports = { permanentlyRemoveStudentRecord };