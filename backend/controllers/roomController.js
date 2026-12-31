const crypto = require("crypto");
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
    roomTransferHeaders,
    vacatedStudentHeaders,
    STUDENTS_CSV,
    REGISTRATIONS_CSV,
    LEAVE_CSV,
    OUTPASS_CSV,
    ROOMS_CSV,
    NOTIFICATIONS_CSV,
    MOVEMENTS_CSV,
    QR_TOKENS_CSV,
    ROOM_REMOVALS_CSV,
    ROOM_TRANSFERS_CSV,
    VACATED_STUDENTS_CSV,
    BLOCKS_CSV
} = require("../services/dbInit");

const {
    sendStudentApprovalEmail,
    sendStudentPermanentVacateEmail,
    sendStudentTemporaryVacateEmail
} = require("../services/emailService");

const { withLock } = require("../services/asyncLock");

// --------------------------------------------------
// DATABASE PATHS
// --------------------------------------------------

const roomsCsv = ROOMS_CSV;
const blocksCsv = BLOCKS_CSV;
const studentsCsv = STUDENTS_CSV;
const registrationsCsv = REGISTRATIONS_CSV;
const notificationsCsv = NOTIFICATIONS_CSV;
const leaveCsv = LEAVE_CSV;
const outpassCsv = OUTPASS_CSV;
const movementsCsv = MOVEMENTS_CSV;
const qrTokensCsv = QR_TOKENS_CSV;
const vacatedStudentsCsv = VACATED_STUDENTS_CSV;
const roomTransfersCsv = ROOM_TRANSFERS_CSV;
const databaseDir = path.dirname(STUDENTS_CSV);

const studentPasswordResetsJson = path.join(
    databaseDir,
    "student_password_resets.json"
);

const studentUploadsDir = path.resolve(
    databaseDir,
    "..",
    "uploads",
    "students"
);

const proofUploadsDir = path.resolve(
    databaseDir,
    "..",
    "uploads",
    "proofs"
);

// --------------------------------------------------
// COMMON HELPERS
// --------------------------------------------------

function normalizedIdentity(value) {
    return String(value || "").trim().toLowerCase();
}

function csvHeadersFor(records, fallbackHeaders) {
    const fields = new Set(
        fallbackHeaders.map(header => header.id)
    );

    records.forEach(record => {
        Object.keys(record).forEach(field => fields.add(field));
    });

    return [...fields].map(field => ({
        id: field,
        title: field
    }));
}

function matchesStudentIdentity(record, identities, fields) {
    return fields.some(field => {
        const value = normalizedIdentity(record[field]);
        return value && identities.has(value);
    });
}

function getLatestRoomRemovalIndex(removalHistory, student) {
    const identities = new Set(
        [student.roll_no, student.admission_no]
            .map(normalizedIdentity)
            .filter(Boolean)
    );

    if (!identities.size) return -1;

    const matchingRecords = removalHistory
        .map((record, index) => ({ record, index }))
        .filter(({ record }) =>
            matchesStudentIdentity(
                record,
                identities,
                ["roll_no", "student_id"]
            )
        );

    matchingRecords.sort((a, b) => {
        const timeA = Date.parse(a.record.removed_at);
        const timeB = Date.parse(b.record.removed_at);

        const validA = Number.isFinite(timeA);
        const validB = Number.isFinite(timeB);

        if (validA && validB && timeA !== timeB) {
            return timeB - timeA;
        }

        if (validA !== validB) {
            return validA ? -1 : 1;
        }

        // Newer records are normally inserted at the beginning.
        return a.index - b.index;
    });

    return matchingRecords.length
        ? matchingRecords[0].index
        : -1;
}

function getHostelTypeForGender(gender) {
    const normalizedGender = String(gender || "")
        .trim()
        .toLowerCase();

    if (normalizedGender === "male") return "Boys Hostel";
    if (normalizedGender === "female") return "Girls Hostel";

    return "";
}

function validateStudentRoomBlock(
    student,
    room,
    operation = "allocated"
) {
    const gender = String(student.gender || "")
        .trim()
        .toLowerCase();

    const expectedHostelType = getHostelTypeForGender(gender);

    if (!expectedHostelType) {
        return "Student gender is missing or invalid; room allocation requires Male or Female.";
    }

    const roomHostelType = String(room.hostel_type || "")
        .trim()
        .toLowerCase();

    if (!roomHostelType) {
        return "The selected room's block does not have a valid hostel type.";
    }

    if (roomHostelType !== expectedHostelType.toLowerCase()) {
        const genderLabel = gender === "male" ? "Male" : "Female";

        if (operation === "transferred") {
            return `${genderLabel} students can only be transferred within ${expectedHostelType} rooms.`;
        }

        return `${genderLabel} students can only be allocated to ${expectedHostelType} rooms.`;
    }

    return "";
}

function checkWardenStudentAccess(req, student) {
    if (!req.wardenAllowedGender) {
        return true;
    }

    return (
        String(student.gender || "").trim().toLowerCase() ===
        String(req.wardenAllowedGender).trim().toLowerCase()
    );
}

// --------------------------------------------------
// STUDENT AND REGISTRATION SYNC
// --------------------------------------------------

async function writeCsvFilesAtomically(changes) {
    const snapshots = changes.map(({ filePath }) => ({
        filePath,
        contents: fs.existsSync(filePath)
            ? fs.readFileSync(filePath)
            : null
    }));

    try {
        for (const change of changes) {
            await writeCSV(
                change.filePath,
                change.headers,
                change.records
            );
        }
    } catch (error) {
        const rollbackErrors = [];

        for (const snapshot of snapshots.reverse()) {
            try {
                if (snapshot.contents === null) {
                    await fs.promises.unlink(snapshot.filePath).catch(
                        unlinkError => {
                            if (unlinkError.code !== "ENOENT") {
                                throw unlinkError;
                            }
                        }
                    );
                } else {
                    await fs.promises.writeFile(
                        snapshot.filePath,
                        snapshot.contents
                    );
                }
            } catch (rollbackError) {
                rollbackErrors.push(rollbackError);
            }
        }

        if (rollbackErrors.length) {
            error.rollbackErrors = rollbackErrors;
            console.error(
                "Room allocation rollback errors:",
                rollbackErrors
            );
        }

        throw error;
    }
}

async function mergeRegistrationsWithStudents(studentsList) {
    const registrations = await readCSV(registrationsCsv);

    const studentsByRoll = new Map(
        studentsList
            .map(student => [
                String(student.roll_no || "").trim().toLowerCase(),
                student
            ])
            .filter(([roll]) => Boolean(roll))
    );

    const merged = registrations.map(registration => {
        const student = studentsByRoll.get(
            String(registration.roll_no || "").trim().toLowerCase()
        );

        return student
            ? { ...registration, ...student }
            : registration;
    });

    await writeCSV(registrationsCsv, studentHeaders, merged);
}

// --------------------------------------------------
// ROOM RECORD BUILDER
// --------------------------------------------------

function buildRoomRecords(rooms, students) {
    return rooms.map(room => {
        const occupants = students.filter(student =>
            String(student.status || "").trim().toLowerCase() === "approved" &&
            String(student.room_no || "").trim().toUpperCase() ===
                String(room.room_id || "").trim().toUpperCase()
        );

        const capacity = parseInt(room.capacity || "4", 10);
        const occupied = occupants.length;

        const maintenance =
            String(room.maintenance || "").toLowerCase() === "true";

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
            occupants: occupants
                .map(student => student.roll_no || student.admission_no)
                .join(";")
        };
    });
}

// --------------------------------------------------
// SAFE UPLOAD FILE HELPERS
// --------------------------------------------------

function getSafeUploadPath(value, directory) {
    const filename = String(value || "").trim();

    if (
        !filename ||
        filename === "." ||
        filename === ".." ||
        path.basename(filename) !== filename
    ) {
        return null;
    }

    return path.join(directory, filename);
}

function fileChange(filePath, writeTemp) {
    return {
        filePath,
        writeTemp
    };
}

// --------------------------------------------------
// PERMANENT STUDENT REMOVAL TRANSACTION
// --------------------------------------------------

async function applyStudentRemovalTransaction(changes, uploadPaths) {
    const transactionId =
        `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;

    const staged = [];
    const committed = [];
    const deletedUploads = [];
    const rollbackErrors = [];

    try {
        // Prepare all replacement files before changing original files.
        for (const change of changes) {
            const temporaryPath =
                `${change.filePath}.${transactionId}.tmp`;

            const exists = fs.existsSync(change.filePath);

            const original = exists
                ? await fs.promises.readFile(change.filePath)
                : null;

            staged.push({
                ...change,
                temporaryPath,
                exists,
                original
            });

            await change.writeTemp(temporaryPath);
        }

        // Commit database changes.
        for (const item of staged) {
            await fs.promises.rename(
                item.temporaryPath,
                item.filePath
            );

            committed.push(item);
        }

        // Delete uploaded files only after database changes succeed.
        for (const uploadPath of uploadPaths) {
            try {
                const original = await fs.promises.readFile(uploadPath);

                await fs.promises.unlink(uploadPath);

                deletedUploads.push({
                    uploadPath,
                    original
                });
            } catch (error) {
                if (error.code !== "ENOENT") {
                    throw error;
                }
            }
        }
    } catch (error) {
        // Restore uploads already deleted.
        for (const deleted of deletedUploads.reverse()) {
            try {
                await fs.promises.writeFile(
                    deleted.uploadPath,
                    deleted.original
                );
            } catch (rollbackError) {
                rollbackErrors.push(rollbackError);
            }
        }

        // Restore database files already committed.
        for (const item of committed.reverse()) {
            try {
                if (item.exists) {
                    await fs.promises.writeFile(
                        item.filePath,
                        item.original
                    );
                } else {
                    await fs.promises.unlink(item.filePath).catch(
                        unlinkError => {
                            if (unlinkError.code !== "ENOENT") {
                                throw unlinkError;
                            }
                        }
                    );
                }
            } catch (rollbackError) {
                rollbackErrors.push(rollbackError);
            }
        }

        if (rollbackErrors.length) {
            error.rollbackErrors = rollbackErrors;

            console.error(
                "Student removal rollback errors:",
                rollbackErrors
            );
        }

        throw error;
    } finally {
        // Remove temporary files.
        for (const item of staged) {
            await fs.promises.unlink(item.temporaryPath).catch(
                cleanupError => {
                    if (cleanupError.code !== "ENOENT") {
                        console.error(
                            "Could not remove temporary file:",
                            cleanupError
                        );
                    }
                }
            );
        }
    }
}

// --------------------------------------------------
// PERMANENT REMOVE STUDENT ACCOUNT
// --------------------------------------------------

async function removeStudentAccount(
    studentIdentifier,
    roomIdentifier,
    removedBy,
    reason,
    removedById,
    allowedGender = ""
) {
    return withLock("room-allocation-cancel", () =>
        withLock("student-password-reset-store", async () => {
            const studentId = normalizedIdentity(studentIdentifier);

            const targetRoom = String(roomIdentifier || "")
                .trim()
                .toUpperCase();

            const removalReason = String(reason || "").trim();

            if (!studentId || !targetRoom) {
                const error = new Error(
                    "Student ID and Room Number are required."
                );
                error.statusCode = 400;
                throw error;
            }

            if (!removalReason) {
                const error = new Error(
                    "A reason for permanent removal is required."
                );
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

            // Find the student.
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
                const error = new Error(
                    "Student ID matches multiple records; no data was removed."
                );
                error.statusCode = 409;
                throw error;
            }

            const student = matchingStudents[0];

            // Prevent removal of another hostel's student.
            if (
                allowedGender &&
                normalizedIdentity(student.gender) !== normalizedIdentity(allowedGender)
            ) {
                const error = new Error(
                    "You can only manage students assigned to your hostel."
                );
                error.statusCode = 403;
                throw error;
            }

            // Check identity uniqueness.
            const identities = new Set(
                [
                    student.admission_no,
                    student.roll_no,
                    student.email
                ]
                    .map(normalizedIdentity)
                    .filter(Boolean)
            );

            const conflictingStudent = students.find(record =>
                record !== student &&
                matchesStudentIdentity(
                    record,
                    identities,
                    ["admission_no", "roll_no", "email"]
                )
            );

            if (conflictingStudent) {
                const error = new Error(
                    "Student identifiers are not unique; no data was removed."
                );
                error.statusCode = 409;
                throw error;
            }

            const currentRoom = String(student.room_no || "")
                .trim()
                .toUpperCase();

            if (
                String(student.status || "").trim().toLowerCase() !== "approved" ||
                !currentRoom ||
                currentRoom === "NOT ALLOCATED" ||
                currentRoom !== targetRoom
            ) {
                const error = new Error(
                    "Student is not currently allocated to this room."
                );
                error.statusCode = 409;
                throw error;
            }

            if (
                !rooms.some(room =>
                    String(room.room_id || "").trim().toUpperCase() === targetRoom
                )
            ) {
                const error = new Error("Room not found.");
                error.statusCode = 404;
                throw error;
            }

            // Match all student-related application records.
            const requestIdentityFields = [
                "student_id",
                "admission_no",
                "roll_no",
                "email"
            ];

            const deletedLeaves = leaves.filter(record =>
                matchesStudentIdentity(
                    record,
                    identities,
                    requestIdentityFields
                )
            );

            const deletedOutpasses = outpasses.filter(record =>
                matchesStudentIdentity(
                    record,
                    identities,
                    requestIdentityFields
                )
            );

            const deletedRequestIds = new Set(
                [...deletedLeaves, ...deletedOutpasses]
                    .map(record => normalizedIdentity(record.id))
                    .filter(Boolean)
            );

            // Remove this student's movement history.
            const nextMovements = movements.filter(record =>
                !matchesStudentIdentity(
                    record,
                    identities,
                    [
                        "student_id",
                        "roll_no",
                        "admission_no",
                        "email"
                    ]
                )
            );

            const studentMovements = movements.filter(record =>
                matchesStudentIdentity(
                    record,
                    identities,
                    [
                        "student_id",
                        "roll_no",
                        "admission_no",
                        "email"
                    ]
                )
            );

            const movementIds = new Set(
                studentMovements
                    .map(record => normalizedIdentity(record.movement_id))
                    .filter(Boolean)
            );

            // Remove student-specific notifications.
            const nextNotifications = notifications.filter(record =>
                !matchesStudentIdentity(
                    record,
                    identities,
                    [
                        "roll",
                        "student_id",
                        "admission_no",
                        "email"
                    ]
                )
            );

            // Remove student QR tokens and tokens linked to deleted applications.
            const nextQrTokens = qrTokens.filter(record =>
                !matchesStudentIdentity(
                    record,
                    identities,
                    [
                        "student_id",
                        "roll_no",
                        "admission_no",
                        "email"
                    ]
                ) &&
                !deletedRequestIds.has(
                    normalizedIdentity(record.request_id)
                ) &&
                !movementIds.has(
                    normalizedIdentity(record.movement_id)
                )
            );

            // Remove the student from both account databases.
            const nextStudents = students.filter(record =>
                record !== student
            );

            const nextRegistrations = registrations.filter(record =>
                !matchesStudentIdentity(
                    record,
                    identities,
                    [
                        "admission_no",
                        "roll_no",
                        "email"
                    ]
                )
            );

            // Recalculate room occupancy without recreating empty inventory.
            const nextRooms = buildRoomRecords(
                rooms,
                nextStudents
            );

            const removedAt = new Date().toISOString();

            // Keep a minimal audit record of the permanent removal.
            // Do not retain the removed student's personal identifiers.
            const removalMovement = {
                movement_id: `REM-${crypto.randomUUID()}`,
                student_id: "",
                roll_no: "",
                name: "",
                room_no: targetRoom,
                request_id: "",
                request_type: "REMOVAL",
                token_no: "",
                status: "Removed",
                expected_return: "",
                out_date: "",
                out_time: "",
                in_time: "",
                gatekeeper_out_id: "",
                gatekeeper_out_name: "",
                gatekeeper_in_id: "",
                gatekeeper_in_name: "",
                created_at: removedAt,
                updated_at: removedAt
            };

            const nextRemovalId = removalHistory.reduce(
                (max, record) =>
                    Math.max(
                        max,
                        parseInt(record.removal_id || "0", 10) || 0
                    ),
                0
            ) + 1;

            const nextRemovalHistory = [
                {
                    removal_id: String(nextRemovalId),
                    student_id: "",
                    roll_no: "",
                    student_name: "",
                    room_no: targetRoom,
                    block: targetRoom[0] || "",
                    reason: removalReason,
                    removed_by_id: removedById,
                    removed_by_name: removedBy,
                    removed_at: removedAt,
                    status: "Account Removed"
                },
                ...removalHistory
            ];

            // Read password reset records.
            const passwordResetRecords =
                fs.existsSync(studentPasswordResetsJson)
                    ? JSON.parse(
                        await fs.promises.readFile(
                            studentPasswordResetsJson,
                            "utf8"
                        )
                    )
                    : [];

            if (!Array.isArray(passwordResetRecords)) {
                throw new Error(
                    "Student password reset store must contain an array."
                );
            }

            const nextPasswordResetRecords =
                passwordResetRecords.filter(record =>
                    normalizedIdentity(record.email) !==
                    normalizedIdentity(student.email)
                );

            // Determine which uploads are still referenced by other records.
            const remainingStudentUploads = [
                ...nextStudents.flatMap(record => [
                    record.id_proof,
                    record.passport_photo
                ]),
                ...nextRegistrations.flatMap(record => [
                    record.id_proof,
                    record.passport_photo
                ])
            ];

            const remainingRequestProofs = [
                ...leaves.filter(record => !deletedLeaves.includes(record)),
                ...outpasses.filter(record => !deletedOutpasses.includes(record))
            ].map(record => record.proof);

            const retainedStudentUploads = new Set(
                remainingStudentUploads
                    .map(value => String(value || "").trim())
                    .filter(Boolean)
            );

            const retainedRequestProofs = new Set(
                remainingRequestProofs
                    .map(value => String(value || "").trim())
                    .filter(Boolean)
            );

            const uploadPaths = new Set();

            for (const value of [
                student.id_proof,
                student.passport_photo
            ]) {
                if (
                    !retainedStudentUploads.has(
                        String(value || "").trim()
                    )
                ) {
                    const uploadPath = getSafeUploadPath(
                        value,
                        studentUploadsDir
                    );

                    if (uploadPath) {
                        uploadPaths.add(uploadPath);
                    }
                }
            }

            for (const record of [
                ...deletedLeaves,
                ...deletedOutpasses
            ]) {
                if (
                    !retainedRequestProofs.has(
                        String(record.proof || "").trim()
                    )
                ) {
                    const uploadPath = getSafeUploadPath(
                        record.proof,
                        proofUploadsDir
                    );

                    if (uploadPath) {
                        uploadPaths.add(uploadPath);
                    }
                }
            }

            // Prepare database changes.
            const changes = [
                fileChange(studentsCsv, temporaryPath =>
                    writeCSV(
                        temporaryPath,
                        csvHeadersFor(students, studentHeaders),
                        nextStudents
                    )
                ),

                fileChange(registrationsCsv, temporaryPath =>
                    writeCSV(
                        temporaryPath,
                        csvHeadersFor(registrations, studentHeaders),
                        nextRegistrations
                    )
                ),

                fileChange(roomsCsv, temporaryPath =>
                    writeCSV(
                        temporaryPath,
                        csvHeadersFor(rooms, roomHeaders),
                        nextRooms
                    )
                )
            ];

            if (fs.existsSync(leaveCsv)) {
                changes.push(
                    fileChange(leaveCsv, temporaryPath =>
                        writeCSV(
                            temporaryPath,
                            csvHeadersFor(leaves, leaveHeaders),
                            leaves.filter(record => !deletedLeaves.includes(record))
                        )
                    )
                );
            }

            if (fs.existsSync(outpassCsv)) {
                changes.push(
                    fileChange(outpassCsv, temporaryPath =>
                        writeCSV(
                            temporaryPath,
                            csvHeadersFor(outpasses, outpassHeaders),
                            outpasses.filter(record => !deletedOutpasses.includes(record))
                        )
                    )
                );
            }

            if (fs.existsSync(movementsCsv)) {
                changes.push(
                    fileChange(movementsCsv, temporaryPath =>
                        writeCSV(
                            temporaryPath,
                            csvHeadersFor(movements, movementHeaders),
                            [removalMovement, ...nextMovements]
                        )
                    )
                );
            }

            if (fs.existsSync(notificationsCsv)) {
                changes.push(
                    fileChange(notificationsCsv, temporaryPath =>
                        writeCSV(
                            temporaryPath,
                            csvHeadersFor(notifications, notificationHeaders),
                            nextNotifications
                        )
                    )
                );
            }

            if (fs.existsSync(qrTokensCsv)) {
                changes.push(
                    fileChange(qrTokensCsv, temporaryPath =>
                        writeCSV(
                            temporaryPath,
                            csvHeadersFor(qrTokens, qrTokenHeaders),
                            nextQrTokens
                        )
                    )
                );
            }

            changes.push(
                fileChange(ROOM_REMOVALS_CSV, temporaryPath =>
                    writeCSV(
                        temporaryPath,
                        csvHeadersFor(removalHistory, roomRemovalHeaders),
                        nextRemovalHistory
                    )
                )
            );

            if (fs.existsSync(studentPasswordResetsJson)) {
                changes.push(
                    fileChange(studentPasswordResetsJson, temporaryPath =>
                        fs.promises.writeFile(
                            temporaryPath,
                            JSON.stringify(
                                nextPasswordResetRecords,
                                null,
                                2
                            ),
                            "utf8"
                        )
                    )
                );
            }

            // Apply all changes with rollback support.
            await applyStudentRemovalTransaction(
                changes,
                [...uploadPaths]
            );

            // Send email only after permanent removal succeeds.
            if (String(student.email || "").trim()) {
                try {
                    await sendStudentPermanentVacateEmail({
                        name: student.full_name,
                        email: student.email,
                        rollNo: student.roll_no,
                        room: targetRoom,
                        reason: removalReason,
                        removedBy,
                        removedAt
                    });

                    console.log(
                        "Permanent vacation email sent:",
                        student.email
                    );
                } catch (emailError) {
                    console.error(
                        "Permanent vacation email failed:",
                        emailError
                    );
                }
            } else {
                console.warn(
                    "Permanent vacation email skipped: student email missing."
                );
            }

            return {
                room: targetRoom,
                removedAt
            };
        })
    );
}

// --------------------------------------------------
// LIVE ROOM DETAILS
// --------------------------------------------------

async function getLiveRooms() {
    const rooms = await readCSV(roomsCsv);
    const blocks = await readCSV(blocksCsv);
    const students = await readCSV(studentsCsv);

    // An empty rooms CSV is valid.
    // Never recreate default room inventory automatically.
    if (!rooms || rooms.length === 0) {
        return {
            liveRooms: [],
            students,
            rooms: [],
            blocks
        };
    }

    const approvedWithRoom = students.filter(student =>
        String(student.status || "").trim().toLowerCase() === "approved" &&
        student.room_no &&
        String(student.room_no).trim() !== "" &&
        String(student.room_no).trim().toLowerCase() !== "not allocated"
    );

    const liveRooms = rooms.map(room => {
        const roomBlock = String(room.block || "").trim().toUpperCase();

        const parentBlock = blocks.find(block =>
            String(block.identifier || "").trim().toUpperCase() === roomBlock ||
            String(block.block_id || "").trim().toUpperCase() === roomBlock
        );

        const hostelType = String(parentBlock?.hostel_type || "").trim();

        const matchingStudents = approvedWithRoom.filter(student =>
            String(student.room_no || "").trim().toUpperCase() ===
            String(room.room_id || "").trim().toUpperCase()
        );

        const occupiedCount = matchingStudents.length;
        const capacity = parseInt(room.capacity || "4", 10);

        const isMaintenance =
            String(room.maintenance || "").toLowerCase() === "true";

        let status = "Available";

        if (isMaintenance) {
            status = "Maintenance";
        } else if (occupiedCount >= capacity) {
            status = "Full";
        } else if (occupiedCount > 0) {
            status = "Partially Filled";
        }

        const occupantsDetails = matchingStudents.map(student => ({
            id: student.admission_no || student.roll_no || "",
            roll: student.roll_no || student.admission_no || "",
            name: student.full_name || "",
            dept: student.department || "",
            year: student.year || "",
            phone: student.phone_no || "",
            bed: student.bed || ""
        }));

        return {
            id: room.room_id,
            room_id: room.room_id,
            block: room.block || "",
            hostel_type: hostelType,
            floor: room.floor || "",
            capacity,
            occupied: occupiedCount,
            available: Math.max(0, capacity - occupiedCount),
            status,
            maintenance: isMaintenance,
            occupants: occupantsDetails
        };
    });

    return {
        liveRooms,
        students,
        rooms,
        blocks
    };
}

// --------------------------------------------------
// ALLOCATION-ONLY CANCELLATION HELPER
// This does NOT delete the student's account.
// --------------------------------------------------

async function cancelStudentRoomAllocation(
    studentIdentifier,
    roomIdentifier,
    removedBy = "Hostel Administration",
    reason = "",
    removedById = ""
) {
    return withLock("room-allocation-cancel", async () => {
        const studentId = normalizedIdentity(studentIdentifier);

        const targetRoom = String(roomIdentifier || "")
            .trim()
            .toUpperCase();

        const removalReason = String(reason || "").trim();

        if (!studentId || !targetRoom) {
            const error = new Error(
                "Student ID and Room Number are required."
            );
            error.statusCode = 400;
            throw error;
        }

        if (!removalReason) {
            const error = new Error(
                "A reason for removal is required."
            );
            error.statusCode = 400;
            throw error;
        }

        const { liveRooms, students, rooms } = await getLiveRooms();

        const matchingStudents = students
            .map((student, index) => ({ student, index }))
            .filter(({ student }) =>
                normalizedIdentity(student.admission_no) === studentId ||
                normalizedIdentity(student.roll_no) === studentId
            );

        if (matchingStudents.length === 0) {
            const error = new Error("Student not found.");
            error.statusCode = 404;
            throw error;
        }

        if (matchingStudents.length !== 1) {
            const error = new Error(
                "Student identifier matches multiple records; no allocation was changed."
            );
            error.statusCode = 409;
            throw error;
        }

        const { student, index } = matchingStudents[0];

        const currentRoom = String(student.room_no || "")
            .trim()
            .toUpperCase();

        if (
            normalizedIdentity(student.status) !== "approved" ||
            !currentRoom ||
            currentRoom === "NOT ALLOCATED" ||
            currentRoom !== targetRoom
        ) {
            const error = new Error(
                "Student is not currently allocated to this room."
            );
            error.statusCode = 409;
            throw error;
        }

        if (
            !liveRooms.some(room =>
                String(room.room_id || "").trim().toUpperCase() === targetRoom
            )
        ) {
            const error = new Error("Room not found.");
            error.statusCode = 404;
            throw error;
        }

        const previousRegistrations = await readCSV(registrationsCsv);
        const removalHistory = await readCSV(ROOM_REMOVALS_CSV);

        const removedAt = new Date().toISOString();
        const block = targetRoom[0] || "";

        try {
            await writeCSV(
                studentsCsv,
                studentHeaders,
                students
            );

            await mergeRegistrationsWithStudents(students);

            const updatedRooms = (await getLiveRooms()).liveRooms.map(room => ({
                room_id: room.room_id,
                block: room.block,
                hostel_type: room.hostel_type,
                floor: room.floor,
                capacity: String(room.capacity),
                occupied: String(room.occupied),
                status: room.status,
                maintenance: String(room.maintenance),
                occupants: room.occupants
                    .map(occupant => occupant.roll || occupant.admissionNo)
                    .join(";")
            }));

            await writeCSV(
                roomsCsv,
                roomHeaders,
                updatedRooms
            );
        } catch (writeError) {
            const rollbackErrors = [];

            try {
                await writeCSV(
                    studentsCsv,
                    studentHeaders,
                    previousStudents
                );
            } catch (error) {
                rollbackErrors.push(error);
            }

            try {
                await writeCSV(
                    registrationsCsv,
                    studentHeaders,
                    previousRegistrations
                );
            } catch (error) {
                rollbackErrors.push(error);
            }

            try {
                await writeCSV(
                    roomsCsv,
                    roomHeaders,
                    previousRooms
                );
            } catch (error) {
                rollbackErrors.push(error);
            }

            if (rollbackErrors.length) {
                console.error(
                    "Room allocation cancellation rollback errors:",
                    rollbackErrors
                );
            }

            const error = new Error(
                "Room allocation could not be cancelled."
            );

            error.statusCode = 500;
            error.writeError = writeError;

            throw error;
        }

        let notificationSent = true;

        try {
            const removalHistory = await readCSV(ROOM_REMOVALS_CSV);

        const nextRemovalId = removalHistory.reduce(
            (max, record) =>
                Math.max(
                    max,
                    parseInt(record.removal_id || "0", 10) || 0
                ),
            0
        ) + 1;

        const nextRemovalHistory = [
            {
                removal_id: String(nextRemovalId),
                student_id: String(
                    student.admission_no || student.roll_no || ""
                ).trim(),
                roll_no: String(
                    student.roll_no || student.admission_no || ""
                ).trim(),
                student_name: String(student.full_name || "").trim(),
                room_no: targetRoom,
                block,
                reason: removalReason,
                removed_by_id: removedById,
                removed_by_name: removedBy,
                removed_at: removedAt,
                status: "Cancelled"
            },
            ...removalHistory
        ];

        const updatedRooms = buildRoomRecords(rooms, students);

        // Save allocation removal and its history as one transaction.
        await writeCsvFilesAtomically([
            {
                filePath: studentsCsv,
                headers: csvHeadersFor(students, studentHeaders),
                records: students
            },
            {
                filePath: registrationsCsv,
                headers: csvHeadersFor(previousRegistrations, studentHeaders),
                records: previousRegistrations.map(registration => {
                   const matches =
    (
        Boolean(student.roll_no) &&
        normalizedIdentity(registration.roll_no) ===
            normalizedIdentity(student.roll_no)
    ) ||
    (
        Boolean(student.admission_no) &&
        normalizedIdentity(registration.admission_no) ===
            normalizedIdentity(student.admission_no)
    );
                    return matches
                        ? { ...registration, ...students[index] }
                        : registration;
                })
            },
            {
                filePath: roomsCsv,
                headers: csvHeadersFor(updatedRooms, roomHeaders),
                records: updatedRooms
            },
            {
                filePath: ROOM_REMOVALS_CSV,
                headers: csvHeadersFor(removalHistory, roomRemovalHeaders),
                records: nextRemovalHistory
            }
        ]);

        let notificationSent = true;

        try {
            const previousNotifications = await readCSV(notificationsCsv);

            const nextNotificationId = previousNotifications.reduce(
                (max, notification) =>
                    Math.max(
                        max,
                        parseInt(notification.id || "0", 10) || 0
                    ),
                0
            ) + 1;

            const recipientRoll = String(
                student.roll_no || student.admission_no || ""
            ).trim();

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

            await writeCSV(
                notificationsCsv,
                notificationHeaders,
                [
                    studentNotification,
                    adminNotification,
                    ...previousNotifications
                ]
            );
        } catch (notificationError) {
            notificationSent = false;

            console.error(
                "Room allocation succeeded but notification failed:",
                notificationError.message
            );
        }

        const { password, ...safeStudent } = students[index];

        return {
            student: safeStudent,
            room: targetRoom,
            reason: removalReason,
            removedAt,
            removedBy,
            notificationSent
        };
    });
}

// --------------------------------------------------
// GET ALL ROOMS
// --------------------------------------------------

const getAllRooms = async (req, res) => {
    try {
        const { block, floor, status, q } = req.query;

        const {
            liveRooms,
            students,
            blocks: storedBlocks
        } = await getLiveRooms();

        let rooms = liveRooms;

        const allowedHostelType = req.wardenAllowedGender
            ? getHostelTypeForGender(req.wardenAllowedGender)
            : "";

        const blocks = storedBlocks
            .filter(block => {
                const hostelType = normalizedIdentity(block.hostel_type);

                return hostelType &&
                    (!allowedHostelType ||
                        hostelType === normalizedIdentity(allowedHostelType));
            })
            .map(block => ({
                block_id: block.block_id || "",
                identifier: block.identifier || block.block_id || "",
                name: block.name || "",
                hostel_type: block.hostel_type
            }));

        // Preserve MAIN warden hostel access restrictions.
        if (req.wardenAllowedGender) {
            rooms = rooms.filter(room =>
                normalizedIdentity(room.hostel_type) ===
                normalizedIdentity(allowedHostelType)
            );

            const allowedStudentIds = new Set();

            students.forEach(student => {
                if (
                    normalizedIdentity(student.gender) ===
                    normalizedIdentity(req.wardenAllowedGender)
                ) {
                    [
                        student.admission_no,
                        student.roll_no
                    ].forEach(identifier => {
                        const normalizedId = normalizedIdentity(identifier);

                        if (normalizedId) {
                            allowedStudentIds.add(normalizedId);
                        }
                    });
                }
            });

            rooms = rooms.map(room => ({
                ...room,
                occupants: room.occupants.map(occupant => {
                    const isAllowed =
                        allowedStudentIds.has(normalizedIdentity(occupant.id)) ||
                        allowedStudentIds.has(normalizedIdentity(occupant.roll));

                    if (isAllowed) {
                        return occupant;
                    }

                    return {
                        bed: occupant.bed,
                        name: "",
                        roll: "",
                        id: "",
                        admissionNo: "",
                        dept: "",
                        year: "",
                        phone: ""
                    };
                })
            }));
        }

        if (block) {
            rooms = rooms.filter(room =>
                String(room.block).toUpperCase() === block.toUpperCase()
            );
        }

        if (floor) {
            rooms = rooms.filter(room =>
                String(room.floor) === String(floor)
            );
        }

        if (status) {
            rooms = rooms.filter(room =>
                String(room.status).toLowerCase() === status.toLowerCase()
            );
        }

        if (q) {
            const query = q.toLowerCase();

            rooms = rooms.filter(room =>
                String(room.room_id || "").toLowerCase().includes(query) ||
                room.occupants.some(occupant =>
                    String(occupant.name || "").toLowerCase().includes(query) ||
                    String(occupant.roll || "").toLowerCase().includes(query)
                )
            );
        }

        return res.status(200).json({
            success: true,
            total: rooms.length,
            blocks,
            rooms
        });
    } catch (error) {
        console.error("Get rooms error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// --------------------------------------------------
// GET ROOM STATISTICS
// --------------------------------------------------

const getRoomStats = async (req, res) => {
    try {
        const { liveRooms, students } = await getLiveRooms();

const removalHistory = await readCSV(ROOM_REMOVALS_CSV);

        const allowedHostelType = req.wardenAllowedGender
            ? getHostelTypeForGender(req.wardenAllowedGender)
            : "";

        const scopedRooms = allowedHostelType
            ? liveRooms.filter(room =>
                normalizedIdentity(room.hostel_type) ===
                normalizedIdentity(allowedHostelType)
            )
            : liveRooms;

        const scopedStudents = req.wardenAllowedGender
            ? students.filter(student =>
                normalizedIdentity(student.gender) ===
                normalizedIdentity(req.wardenAllowedGender)
            )
            : students;

        const totalRooms = scopedRooms.length;

        const totalBeds = scopedRooms.reduce(
            (sum, room) =>
                sum + (parseInt(room.capacity, 10) || 0),
            0
        );

        const occupiedBeds = scopedRooms.reduce(
            (sum, room) => sum + room.occupied,
            0
        );

        const availableBeds = Math.max(
            0,
            totalBeds - occupiedBeds
        );

        const occupiedRooms = scopedRooms.filter(
            room => room.occupied > 0
        ).length;

        const availableRooms = scopedRooms.filter(
            room => room.status === "Available"
        ).length;

        const partiallyFilledRooms = scopedRooms.filter(
            room => room.status === "Partially Filled"
        ).length;

        const fullRooms = scopedRooms.filter(
            room => room.status === "Full"
        ).length;

        const maintenanceRooms = scopedRooms.filter(
            room => room.status === "Maintenance"
        ).length;

        // Only approved students without a room are waiting for allocation.
       const waitingStudents = scopedStudents.filter(student => {
    const hasNoRoom =
        !student.room_no ||
        String(student.room_no).trim() === "" ||
        normalizedIdentity(student.room_no) === "not allocated";

    if (
        normalizedIdentity(student.status) !== "approved" ||
        !hasNoRoom
    ) {
        return false;
    }

    const latestRemovalIndex = getLatestRoomRemovalIndex(
        removalHistory,
        student
    );

    return (
        latestRemovalIndex !== -1 &&
        normalizedIdentity(removalHistory[latestRemovalIndex].status) ===
            "cancelled"
    );
}).length;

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
            stats
        });
    } catch (error) {
        console.error("Get room stats error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error"
        });
    }
};

// --------------------------------------------------
// GET STUDENTS WAITING FOR ROOM ALLOCATION
// --------------------------------------------------

const getStudentsWaitingForAllocation = async (req, res) => {
    try {
        const [students, removalHistory] = await Promise.all([
            readCSV(studentsCsv),
            readCSV(ROOM_REMOVALS_CSV)
        ]);

        const waiting = students.filter(student => {
            const hasCorrectGender =
                !req.wardenAllowedGender ||
                normalizedIdentity(student.gender) ===
                    normalizedIdentity(req.wardenAllowedGender);

            const hasNoRoom =
                !student.room_no ||
                String(student.room_no).trim() === "" ||
                normalizedIdentity(student.room_no) === "not allocated";

            if (
                !hasCorrectGender ||
                normalizedIdentity(student.status) !== "approved" ||
                !hasNoRoom
            ) {
                return false;
            }

            const latestRemovalIndex = getLatestRoomRemovalIndex(
                removalHistory,
                student
            );

            return (
                latestRemovalIndex !== -1 &&
                normalizedIdentity(removalHistory[latestRemovalIndex].status) ===
                    "cancelled"
            );
        }).map((student, index) => {
            const { password, ...safeStudent } = student;

            return {
                id: index + 1,
                admissionNo: student.admission_no || "",
                roll: student.roll_no || student.admission_no || "",
                name: student.full_name || "",
                email: student.email || "",
                phone: student.phone_no || "",
                dept: student.department || "",
                year: student.year || "",
                parentPhone: student.parents_phone || "",
                address: student.address || "",
                room: student.room_no || "",
                status: student.status || "Approved",
                registeredAt: student.created_at || ""
            };
        });

        return res.status(200).json({
            success: true,
            total: waiting.length,
            students: waiting
        });
    } catch (error) {
        console.error("Get waiting students error:", error);

        return res.status(500).json({
            success: false,
            message: "Server Error",
            students: []
        });
    }
};

// --------------------------------------------------
// ALLOCATE ROOM
// --------------------------------------------------

const allocateRoom = async (req, res) => {
    try {
        return await withLock("room-allocation-cancel", () =>
            withLock("student-registration-csv", async () => {
                const {
                    student_id,
                    admission_no,
                    roll_no,
                    room_no,
                    bed,
                    approved_by
                } = req.body;

                const targetId = normalizedIdentity(
                    student_id || roll_no || admission_no
                );

                const targetRoom = String(room_no || "")
                    .trim()
                    .toUpperCase();

                if (!targetId || !targetRoom) {
                    return res.status(400).json({
                        success: false,
                        message: "Student ID and Room Number are required."
                    });
                }

                const [
                    { liveRooms, students, rooms },
                    registrations,
                    removalHistory
                ] = await Promise.all([
                    getLiveRooms(),
                    readCSV(registrationsCsv),
                    readCSV(ROOM_REMOVALS_CSV)
                ]);

                const matchesStudent = student =>
                    normalizedIdentity(student.admission_no) === targetId ||
                    normalizedIdentity(student.roll_no) === targetId;

                const matchingStudents = students
                    .map((student, index) => ({ student, index }))
                    .filter(({ student }) => matchesStudent(student));

                const matchingRegistrations = registrations
                    .map((registration, index) => ({ registration, index }))
                    .filter(({ registration }) => matchesStudent(registration));

                if (
                    matchingStudents.length > 1 ||
                    matchingRegistrations.length > 1
                ) {
                    return res.status(409).json({
                        success: false,
                        message: "Student identifier matches multiple records."
                    });
                }

                const studentMatch = matchingStudents[0] || null;
                const registrationMatch = matchingRegistrations[0] || null;

                if (!studentMatch && !registrationMatch) {
                    return res.status(404).json({
                        success: false,
                        message: "Student not found in database."
                    });
                }

                const registration = registrationMatch?.registration;

                if (
                    registration &&
                    ["rejected", "inactive"].includes(
                        normalizedIdentity(registration.status)
                    )
                ) {
                    return res.status(409).json({
                        success: false,
                        message: "This registration cannot be approved."
                    });
                }

                const primaryStudent =
                    registration &&
                    (!studentMatch ||
                        normalizedIdentity(studentMatch.student.status) === "pending")
                        ? registration
                        : studentMatch.student;

                const fallbackStudent =
                    studentMatch && primaryStudent !== studentMatch.student
                        ? studentMatch.student
                        : registration;

                const currentStudent = {
                    ...(fallbackStudent || {}),
                    ...primaryStudent
                };

                Object.keys(fallbackStudent || {}).forEach(field => {
                    if (
                        !String(currentStudent[field] || "").trim() &&
                        String(fallbackStudent[field] || "").trim()
                    ) {
                        currentStudent[field] = fallbackStudent[field];
                    }
                });

                if (!checkWardenStudentAccess(req, currentStudent)) {
                    return res.status(403).json({
                        success: false,
                        message: "You can only manage students assigned to your hostel."
                    });
                }

                const existingRoom = String(currentStudent.room_no || "")
                    .trim()
                    .toUpperCase();

                const roomObj = liveRooms.find(room =>
                    String(room.room_id || "").trim().toUpperCase() === targetRoom
                );

                if (roomObj) {
                    const blockValidationError = validateStudentRoomBlock(
                        currentStudent,
                        roomObj
                    );

                    if (blockValidationError) {
                        return res.status(400).json({
                            success: false,
                            message: blockValidationError
                        });
                    }
                }

                if (
                    normalizedIdentity(currentStudent.status) === "approved" &&
                    existingRoom &&
                    existingRoom !== "NOT ALLOCATED"
                ) {
                    return res.status(400).json({
                        success: false,
                        message: `Student already has an active room allocation (Room ${existingRoom}). Please use Transfer Room instead.`
                    });
                }

                if (!roomObj) {
                    return res.status(404).json({
                        success: false,
                        message: `Room ${targetRoom} not found in database.`
                    });
                }

                if (roomObj.maintenance) {
                    return res.status(400).json({
                        success: false,
                        message: `Room ${targetRoom} is currently under maintenance.`
                    });
                }

                if (roomObj.occupied >= roomObj.capacity) {
                    return res.status(400).json({
                        success: false,
                        message: `Room ${targetRoom} is full (${roomObj.occupied}/${roomObj.capacity} capacity).`
                    });
                }

                const bedNum = Number.parseInt(bed, 10);

                if (
                    !Number.isInteger(bedNum) ||
                    bedNum < 1 ||
                    bedNum > roomObj.capacity
                ) {
                    return res.status(400).json({
                        success: false,
                        message: "Please select a valid bed number."
                    });
                }

                const occupiedBeds = students
                    .filter(student =>
                        normalizedIdentity(student.status) === "approved" &&
                        String(student.room_no || "").trim().toUpperCase() === targetRoom &&
                        !matchesStudent(student)
                    )
                    .map(student => Number.parseInt(student.bed, 10))
                    .filter(number => Number.isInteger(number));

                if (occupiedBeds.includes(bedNum)) {
                    return res.status(400).json({
                        success: false,
                        message: `Bed ${bedNum} in Room ${targetRoom} is already occupied.`
                    });
                }

                const allocatedStudent = {
                    ...currentStudent,
                    room_no: targetRoom,
                    bed: String(bedNum),
                    status: "Approved",
                    approved_date:
                        currentStudent.approved_date ||
                        new Date().toLocaleDateString("en-IN"),
                    approved_by:
                        approved_by ||
                        currentStudent.approved_by ||
                        "Warden",
                    rejection_reason: ""
                };

                const nextStudents = studentMatch
                    ? students.map((student, index) =>
                        index === studentMatch.index
                            ? allocatedStudent
                            : student
                    )
                    : [...students, allocatedStudent];

                const nextRegistrations = registrationMatch
                    ? registrations.map((record, index) =>
                        index === registrationMatch.index
                            ? { ...record, ...allocatedStudent }
                            : record
                    )
                    : registrations;

                const freshRooms = liveRooms.map(room => {
                    const occupants = nextStudents.filter(student =>
                        normalizedIdentity(student.status) === "approved" &&
                        String(student.room_no || "").trim().toUpperCase() ===
                            String(room.room_id || "").trim().toUpperCase()
                    );

                    const occupied = occupants.length;

                    const status = room.maintenance
                        ? "Maintenance"
                        : occupied >= room.capacity
                            ? "Full"
                            : occupied > 0
                                ? "Partially Filled"
                                : "Available";

                    return {
                        ...room,
                        occupied,
                        available: Math.max(0, room.capacity - occupied),
                        status,
                        occupants: occupants.map(student => ({
                            id: student.admission_no || student.roll_no || "",
                            roll: student.roll_no || student.admission_no || "",
                            admissionNo: student.admission_no || "",
                            name: student.full_name || "",
                            dept: student.department || "",
                            year: student.year || "",
                            phone: student.phone_no || "",
                            bed: student.bed || ""
                        }))
                    };
                });

                const updatedRawRooms = rooms.map(room => {
                    const updatedRoom = freshRooms.find(item =>
                        String(item.room_id || "").trim().toUpperCase() ===
                        String(room.room_id || "").trim().toUpperCase()
                    );

                    return updatedRoom
                        ? {
                            ...room,
                            occupied: String(updatedRoom.occupied),
                            status: updatedRoom.status,
                            occupants: updatedRoom.occupants
                                .map(occupant =>
                                    occupant.roll || occupant.admissionNo
                                )
                                .join(";")
                        }
                        : room;
                });

                // Update the latest cancellation record after reallocation.
                const nextRemovalHistory = [...removalHistory];

                const latestRemovalIndex = getLatestRoomRemovalIndex(
                    nextRemovalHistory,
                    allocatedStudent
                );

                if (
                    latestRemovalIndex !== -1 &&
                    normalizedIdentity(
                        nextRemovalHistory[latestRemovalIndex].status
                    ) === "cancelled"
                ) {
                    nextRemovalHistory[latestRemovalIndex] = {
                        ...nextRemovalHistory[latestRemovalIndex],
                        status: "Reallocated"
                    };
                }

                // Save student, registration, room and removal history together.
                await writeCsvFilesAtomically([
                    {
                        filePath: studentsCsv,
                        headers: csvHeadersFor(nextStudents, studentHeaders),
                        records: nextStudents
                    },
                    {
                        filePath: registrationsCsv,
                        headers: csvHeadersFor(nextRegistrations, studentHeaders),
                        records: nextRegistrations
                    },
                    {
                        filePath: roomsCsv,
                        headers: csvHeadersFor(updatedRawRooms, roomHeaders),
                        records: updatedRawRooms
                    },
                    {
                        filePath: ROOM_REMOVALS_CSV,
                        headers: csvHeadersFor(
                            nextRemovalHistory,
                            roomRemovalHeaders
                        ),
                        records: nextRemovalHistory
                    }
                ]);

                const { password, ...safeStudent } = allocatedStudent;

                const allocatedRoom = freshRooms.find(room =>
                    String(room.room_id || "").toUpperCase() === targetRoom
                );

                sendStudentApprovalEmail({
                    ...allocatedStudent,
                    room_block: allocatedRoom?.block || "",
                    room_floor: allocatedRoom?.floor || "",
                    room_bed: String(bedNum)
                }).catch(emailError => {
                    console.error(
                        "Could not send student approval email:",
                        emailError.message
                    );
                });

                return res.status(200).json({
                    success: true,
                    message: `Room ${targetRoom} allocated successfully to ${allocatedStudent.full_name}.`,
                    student: safeStudent,
                    room: allocatedRoom
                });
            })
        );
    } catch (error) {
        console.error("Allocate room error:", error);

        return res.status(500).json({
            success: false,
            message: error.rollbackErrors
                ? "Room allocation failed and rollback was incomplete. Please verify the student, registration, and room CSV records."
                : "Server Error"
        });
    }
};

// --------------------------------------------------
// VACATE ROOM
// TEMPORARY VACATION - ACCOUNT AND LOGIN PRESERVED
// --------------------------------------------------

const vacateRoom = async (req, res) => {
    try {
        const {
            student_id,
            admission_no,
            roll_no,
            reason
        } = req.body;

        const targetId = normalizedIdentity(
            student_id || roll_no || admission_no
        );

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
                message: "A reason for temporary vacation is required."
            });
        }

        return await withLock(
            "permanent-hostel-vacation",
            async () => {
                const students = await readCSV(studentsCsv);

                const matches = students
                    .map((student, index) => ({ student, index }))
                    .filter(({ student }) =>
                        normalizedIdentity(student.admission_no) === targetId ||
                        normalizedIdentity(student.roll_no) === targetId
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

                if (!checkWardenStudentAccess(req, student)) {
                    return res.status(403).json({
                        success: false,
                        message: "You can only manage students assigned to your hostel."
                    });
                }

                if (
                    normalizedIdentity(student.status) !== "approved" ||
                    !String(student.room_no || "").trim() ||
                    normalizedIdentity(student.room_no) === "not allocated"
                ) {
                    return res.status(409).json({
                        success: false,
                        message: "Only an approved student with an active room allocation can temporarily vacate."
                    });
                }

                const previousRoom = String(student.room_no || "")
                    .trim()
                    .toUpperCase();

                const currentRooms = await readCSV(roomsCsv);

                if (!currentRooms.some(room =>
                    String(room.room_id || "").trim().toUpperCase() === previousRoom
                )) {
                    return res.status(409).json({
                        success: false,
                        message: "The student's current room was not found."
                    });
                }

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
                const previousRooms = currentRooms.map(record => ({ ...record }));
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

                // Temporary vacation: retain account and credentials.
                students[index].status = "Vacated";
                students[index].room_no = "";
                students[index].bed = "";

                try {
                    await writeCSV(
                        studentsCsv,
                        studentHeaders,
                        students
                    );

                    await mergeRegistrationsWithStudents(students);

                    await writeCSV(
                        vacatedStudentsCsv,
                        vacatedStudentHeaders,
                        [
                            vacatedRecord,
                            ...previousVacatedRecords
                        ]
                    );

                    const updatedRooms = (await getLiveRooms()).liveRooms.map(room => ({
                        room_id: room.room_id,
                        block: room.block,
                        hostel_type: room.hostel_type,
                        floor: room.floor,
                        capacity: String(room.capacity),
                        occupied: String(room.occupied),
                        status: room.status,
                        maintenance: String(room.maintenance),
                        occupants: room.occupants
                            .map(occupant => occupant.roll || occupant.admissionNo)
                            .join(";")
                    }));

                    await writeCSV(
                        roomsCsv,
                        roomHeaders,
                        updatedRooms
                    );
                } catch (writeError) {
                    const rollbackErrors = [];

                    try {
                        await writeCSV(
                            studentsCsv,
                            studentHeaders,
                            previousStudents
                        );
                    } catch (error) {
                        rollbackErrors.push(error);
                    }

                    try {
                        await writeCSV(
                            registrationsCsv,
                            studentHeaders,
                            previousRegistrations
                        );
                    } catch (error) {
                        rollbackErrors.push(error);
                    }

                    try {
                        await writeCSV(
                            roomsCsv,
                            roomHeaders,
                            previousRooms
                        );
                    } catch (error) {
                        rollbackErrors.push(error);
                    }

                    try {
                        await writeCSV(
                            vacatedStudentsCsv,
                            vacatedStudentHeaders,
                            previousVacatedRecords
                        );
                    } catch (error) {
                        rollbackErrors.push(error);
                    }

                    if (rollbackErrors.length) {
                        console.error(
                            "Temporary vacation rollback errors:",
                            rollbackErrors
                        );
                    }

                    const error = new Error(
                        "Temporary room vacation could not be completed."
                    );

                    error.statusCode = 500;
                    error.rollbackErrors = rollbackErrors;

                    throw error;
                }

                // Send email only after temporary vacation succeeds.
                if (String(student.email || "").trim()) {
                    try {
                        await sendStudentTemporaryVacateEmail({
                            name: student.full_name,
                            email: student.email,
                            rollNo: student.roll_no,
                            room: previousRoom,
                            reason: vacationReason,
                            vacatedBy: wardenName,
                            vacatedAt
                        });

                        console.log(
                            "Temporary vacation email sent:",
                            student.email
                        );
                    } catch (emailError) {
                        console.error(
                            "Temporary vacation email failed:",
                            emailError
                        );
                    }
                } else {
                    console.warn(
                        "Temporary vacation email skipped: student email missing."
                    );
                }

                const { password, ...safeStudent } = students[index];

                return res.status(200).json({
                    success: true,
                    message: `${student.full_name} has been temporarily vacated from the hostel. Their account remains active.`,
                    student: safeStudent,
                    previousRoom,
                    reason: vacationReason,
                    vacatedAt
                });
            }
        );
    } catch (error) {
        console.error("Temporary room vacation error:", error);

        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.message || "Server Error"
        });
    }
};

// --------------------------------------------------
// PERMANENT REMOVE STUDENT
// ACCOUNT AND ASSOCIATED RECORDS REMOVED
// --------------------------------------------------

const cancelStudentRoomAllocationByWarden = async (req, res) => {
    try {
        const reason = String(req.body?.reason || "").trim();

        if (!reason) {
            return res.status(400).json({
                success: false,
                message: "A reason for permanent student removal is required."
            });
        }

        const removedByName = String(
            req.warden?.full_name ||
            req.warden?.employee_id ||
            "Hostel Warden"
        ).trim();

        const result = await removeStudentAccount(
            req.params.studentId,
            req.params.roomId,
            removedByName,
            reason,
            String(req.warden?.employee_id || "").trim(),
            req.wardenAllowedGender || ""
        );

        return res.status(200).json({
            success: true,
            message: "Student account and associated records were permanently removed. The room is available.",
            ...result
        });
    } catch (error) {
        if (!error.statusCode || error.statusCode >= 500) {
            console.error(
                "Permanent student removal error:",
                error
            );
        }

        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.statusCode
                ? error.message
                : error.rollbackErrors?.length
                    ? "Student removal failed and rollback was incomplete. Please verify the records."
                    : "Student removal failed. All changes were rolled back."
        });
    }
};

// --------------------------------------------------
// TRANSFER ROOM
// --------------------------------------------------

const transferRoom = async (req, res) => {
    let rollbackFailed = false;

    try {
        const {
            student_id,
            admission_no,
            roll_no,
            new_room_no,
            new_bed,
            reason
        } = req.body;

        const targetId = normalizedIdentity(
            student_id || roll_no || admission_no
        );

        const targetRoom = String(new_room_no || "")
            .trim()
            .toUpperCase();

        const targetBed = String(new_bed || "").trim();

        if (!targetId || !targetRoom) {
            return res.status(400).json({
                success: false,
                message: "Student ID and New Room Number are required."
            });
        }

        const {
            liveRooms,
            students,
            rooms
        } = await getLiveRooms();

        const matchingStudents = students
            .map((student, index) => ({ student, index }))
            .filter(({ student }) =>
                normalizedIdentity(student.admission_no) === targetId ||
                normalizedIdentity(student.roll_no) === targetId
            );

        if (matchingStudents.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Student not found."
            });
        }

        if (matchingStudents.length !== 1) {
            return res.status(409).json({
                success: false,
                message: "Student identifier matches multiple records; no room was changed."
            });
        }

        const sIdx = matchingStudents[0].index;
        const currentStudent = students[sIdx];

        if (!checkWardenStudentAccess(req, currentStudent)) {
            return res.status(403).json({
                success: false,
                message: "You can only manage students assigned to your hostel."
            });
        }

        const oldRoom = String(currentStudent.room_no || "")
            .trim()
            .toUpperCase();

        if (
            normalizedIdentity(currentStudent.status) !== "approved" ||
            !oldRoom ||
            oldRoom === "NOT ALLOCATED"
        ) {
            return res.status(400).json({
                success: false,
                message: "Only an approved student with an existing room allocation can be transferred."
            });
        }

        if (oldRoom === targetRoom) {
            return res.status(400).json({
                success: false,
                message: "The student is already allocated to that room."
            });
        }

        const oldRoomRecord = rooms.find(room =>
            String(room.room_id || "").trim().toUpperCase() === oldRoom
        );

        if (!oldRoomRecord) {
            return res.status(409).json({
                success: false,
                message: `Current room ${oldRoom} was not found in the room database.`
            });
        }

        const sourceBlockValidationError = validateStudentRoomBlock(
            currentStudent,
            oldRoomRecord,
            "transferred"
        );

        if (sourceBlockValidationError) {
            return res.status(400).json({
                success: false,
                message: sourceBlockValidationError
            });
        }

        const roomObj = liveRooms.find(room =>
            String(room.room_id || "").trim().toUpperCase() === targetRoom
        );

        if (!roomObj) {
            return res.status(404).json({
                success: false,
                message: `Room ${targetRoom} not found.`
            });
        }

        const destinationBlockValidationError = validateStudentRoomBlock(
            currentStudent,
            roomObj,
            "transferred"
        );

        if (destinationBlockValidationError) {
            return res.status(400).json({
                success: false,
                message: destinationBlockValidationError
            });
        }

        if (roomObj.maintenance) {
            return res.status(400).json({
                success: false,
                message: `Room ${targetRoom} is under maintenance.`
            });
        }

        if (
            !Number.isFinite(roomObj.capacity) ||
            roomObj.capacity < 1 ||
            roomObj.occupied >= roomObj.capacity
        ) {
            return res.status(400).json({
                success: false,
                message: `Room ${targetRoom} is full.`
            });
        }

        if (targetBed) {
            const bedNumber = Number.parseInt(targetBed, 10);

            if (
                !/^\d+$/.test(targetBed) ||
                !Number.isInteger(bedNumber) ||
                bedNumber < 1 ||
                bedNumber > roomObj.capacity
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Please select a valid bed number."
                });
            }

            const occupiedBeds = (roomObj.occupants || [])
                .map(occupant => Number.parseInt(occupant.bed, 10))
                .filter(Number.isInteger);

            if (occupiedBeds.includes(bedNumber)) {
                return res.status(400).json({
                    success: false,
                    message: `Bed ${bedNumber} in Room ${targetRoom} is already occupied.`
                });
            }
        }

        const previousStudents = students.map(student => ({ ...student }));
        const previousRegistrations = await readCSV(registrationsCsv);
        const previousRooms = rooms.map(room => ({ ...room }));
        const previousRoomTransfers = await readCSV(roomTransfersCsv);

        const transferRecord = {
            transfer_id: `TRF-${crypto.randomUUID()}`,
            student_id: String(
                currentStudent.admission_no ||
                currentStudent.student_id ||
                currentStudent.roll_no ||
                ""
            ).trim(),
            roll_no: String(
                currentStudent.roll_no ||
                currentStudent.admission_no ||
                ""
            ).trim(),
            student_name: String(
                currentStudent.full_name ||
                currentStudent.name ||
                ""
            ).trim(),
            previous_room: oldRoom,
            new_room: targetRoom,
            transferred_at: new Date().toISOString(),
            reason: String(reason || "Room transfer by warden").trim(),
            transferred_by_id: String(
                req.warden?.employee_id || ""
            ).trim(),
            transferred_by_name: String(
                req.warden?.full_name ||
                req.warden?.employee_id ||
                "Hostel Warden"
            ).trim()
        };

        students[sIdx].room_no = targetRoom;

        if (targetBed) {
            students[sIdx].bed = targetBed;
        }

        try {
            await writeCSV(
                studentsCsv,
                studentHeaders,
                students
            );

            await mergeRegistrationsWithStudents(students);

            const refreshedRooms = (await getLiveRooms()).liveRooms;

            const roomRecords = refreshedRooms.map(room => ({
                room_id: room.room_id,
                block: room.block,
                hostel_type: room.hostel_type,
                floor: room.floor,
                capacity: String(room.capacity),
                occupied: String(room.occupied),
                status: room.status,
                maintenance: String(room.maintenance),
                occupants: room.occupants
                    .map(occupant => occupant.roll || occupant.admissionNo)
                    .join(";")
            }));

            await writeCSV(
                roomsCsv,
                roomHeaders,
                roomRecords
            );

            await writeCSV(
                roomTransfersCsv,
                roomTransferHeaders,
                [...previousRoomTransfers, transferRecord]
            );
        } catch (writeError) {
            const rollbackErrors = [];

            try {
                await writeCSV(
                    studentsCsv,
                    studentHeaders,
                    previousStudents
                );
            } catch (error) {
                rollbackErrors.push(error);
            }

            try {
                await writeCSV(
                    registrationsCsv,
                    studentHeaders,
                    previousRegistrations
                );
            } catch (error) {
                rollbackErrors.push(error);
            }

            try {
                await writeCSV(
                    roomsCsv,
                    roomHeaders,
                    previousRooms
                );
            } catch (error) {
                rollbackErrors.push(error);
            }

            try {
                await writeCSV(
                    roomTransfersCsv,
                    roomTransferHeaders,
                    previousRoomTransfers
                );
            } catch (error) {
                rollbackErrors.push(error);
            }

            if (rollbackErrors.length) {
                rollbackFailed = true;

                console.error(
                    "Room transfer rollback errors:",
                    rollbackErrors
                );
            }

            throw writeError;
        }

        return res.status(200).json({
            success: true,
            message: `Student ${currentStudent.full_name} transferred from Room ${oldRoom} to Room ${targetRoom}.`,
            oldRoom,
            newRoom: targetRoom,
            newBed: targetBed || currentStudent.bed || ""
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

// --------------------------------------------------
// ROOM MAINTENANCE
// --------------------------------------------------

const toggleMaintenance = async (req, res) => {
    try {
        const { room_id, maintenance } = req.body;

        if (!room_id) {
            return res.status(400).json({
                success: false,
                message: "Room ID is required."
            });
        }

        const rooms = await readCSV(roomsCsv);

        const idx = rooms.findIndex(room =>
            String(room.room_id || "").trim().toUpperCase() ===
            String(room_id).trim().toUpperCase()
        );

        if (idx === -1) {
            return res.status(404).json({
                success: false,
                message: `Room ${room_id} was not found.`
            });
        }

        rooms[idx].maintenance = String(
            maintenance === undefined
                ? rooms[idx].maintenance !== "true"
                : maintenance
        );

        await writeCSV(
            roomsCsv,
            roomHeaders,
            rooms
        );

        return res.status(200).json({
            success: true,
            message: `Maintenance status updated for room ${room_id}.`
        });
    } catch (error) {
        console.error("Toggle maintenance error:", error);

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
    getAllRooms,
    getRoomStats,
    getStudentsWaitingForAllocation,
    allocateRoom,

    // Temporary vacation.
    vacateRoom,

    // Permanent student account removal.
    cancelStudentRoomAllocationByWarden,
    removeStudentAccount,

    // Allocation-only helper retained separately.
    cancelStudentRoomAllocation,

    transferRoom,
    toggleMaintenance,

    getHostelTypeForGender,
    validateStudentRoomBlock
};