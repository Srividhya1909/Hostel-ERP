const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { test } = require("node:test");

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function dateText(date) {
    return [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")
    ].join("-");
}

function timeText(date) {
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function createFixture({ expired = false } = {}) {
    const now = new Date();
    const soon = new Date(now.getTime() + 60 * 60 * 1000);
    const earlier = new Date(now.getTime() - 60 * 60 * 1000);
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const requests = {
        leave: {
            id: "L-1",
            student_id: "ADM-L",
            roll_no: "ROLL-L",
            name: "Leave Student",
            room_no: "A-101",
            from_date: expired ? dateText(yesterday) : dateText(now),
            to_date: expired ? dateText(yesterday) : dateText(now),
            reason: "Family visit",
            status: "Approved",
            token_no: "EXIT-L"
        },
        outpass: {
            id: "O-1",
            student_id: "ADM-O",
            roll_no: "ROLL-O",
            name: "Outpass Student",
            room_no: "A-102",
            out_date: expired ? dateText(yesterday) : dateText(now),
            out_time: expired ? "00:00" : timeText(earlier),
            return_time: expired ? "00:01" : timeText(soon),
            purpose: "Personal visit",
            status: "Approved",
            token_no: "EXIT-O"
        }
    };
    const movements = [];
    const files = new Map(Object.entries({
        "leave_requests.csv": [requests.leave],
        "outpass_requests.csv": [requests.outpass],
        "students.csv": [
            {
                admission_no: "ADM-L",
                roll_no: "ROLL-L",
                full_name: "Leave Student",
                email: "leave@example.test",
                gender: "Male",
                room_no: "A-101"
            },
            {
                admission_no: "ADM-O",
                roll_no: "ROLL-O",
                full_name: "Outpass Student",
                email: "outpass@example.test",
                gender: "Male",
                room_no: "A-102"
            }
        ],
        "movements.csv": movements,
        "notifications.csv": [],
        "warden.csv": [{
            employee_id: "WARDEN-1",
            department: "Boys Hostel",
            status: "active"
        }]
    }));
    const tokens = new Map();
    const emailCalls = [];
    let redeemCalls = 0;
    const readCSV = async file => clone(files.get(path.basename(file)) || []);
    const writeCSV = async (file, _headers, rows) =>
        files.set(path.basename(file), clone(rows));
    const qrTokenStore = {
        issueExitToken: async ({ tokenNo, requestType, requestId }) => {
            if (!tokens.has(tokenNo)) {
                tokens.set(tokenNo, {
                    token_id: `EXT-${requestId}`,
                    token: tokenNo,
                    request_type: requestType,
                    request_id: requestId,
                    movement_id: "",
                    status: "ACTIVE"
                });
            }
            return {};
        },
        bindExitTokenToMovement: async ({ token, movementId }) => {
            const row = tokens.get(token);
            row.movement_id = String(movementId);
            row.status = "USED";
            return { ok: true };
        },
        issueReturnToken: async ({ requestType, requestId, studentId, rollNo, movementId }) => {
            const token = `RETURN-${movementId}`;
            tokens.set(token, {
                token_id: `RTN-${movementId}`,
                token,
                request_type: requestType,
                request_id: requestId,
                student_id: studentId,
                roll_no: rollNo,
                movement_id: movementId,
                status: "ACTIVE",
                expires_at: ""
            });
            return {
                qrString: `SIGNED-RETURN-${token}`,
                qrDataUrl: "data:image/png;base64,fixture",
                generatedAt: new Date().toISOString(),
                expiresAt: ""
            };
        },
        previewToken: async token => {
            const row = tokens.get(token);
            return row
                ? { found: true, status: row.status, row: clone(row) }
                : { found: false, status: "UNKNOWN" };
        },
        redeemToken: async ({ token }) => {
            redeemCalls += 1;
            const row = tokens.get(token);
            if (!row || row.status !== "ACTIVE") {
                return { ok: false, message: "QR Code Expired or Already Used." };
            }
            row.status = "USED";
            row.used_at = new Date().toISOString();
            return { ok: true, row: clone(row) };
        },
        hasReturnTokenForMovement: async movementId =>
            Array.from(tokens.values()).some(row =>
                row.movement_id === String(movementId)
            ),
        consumeExitTokenAfterIn: async () => ({ ok: true })
    };

    const controllerPath = require.resolve("../controllers/gatekeeperController");
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (parent && parent.filename === controllerPath) {
            if (request === "../services/csvService") {
                return { readCSV, writeCSV };
            }
            if (request === "../services/dbInit") {
                return { notificationHeaders: [], movementHeaders: [] };
            }
            if (request === "../services/qrService") {
                return {
                    verifyQrPayload: value => {
                        const parts = String(value).split(":");
                        if (parts[0] === "EXIT") {
                            return {
                                valid: true,
                                data: {
                                    t: "exit",
                                    rt: parts[1],
                                    rid: parts[2],
                                    tk: parts[3]
                                }
                            };
                        }
                        if (parts[0] === "RETURN") {
                            return {
                                valid: true,
                                data: { t: "return", tok: parts[1] }
                            };
                        }
                        return { valid: false, reason: "Invalid QR code." };
                    }
                };
            }
            if (request === "../services/qrTokenStore") return qrTokenStore;
            if (request === "../services/emailService") {
                return {
                    sendReturnQrEmail: async (...args) => emailCalls.push(args)
                };
            }
            if (request === "../middleware/wardenHostelAccess") {
                return { getAllowedGender: () => "Male" };
            }
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    delete require.cache[controllerPath];
    const controller = require(controllerPath);
    delete require.cache[controllerPath];
    Module._load = originalLoad;

    return {
        controller,
        files,
        requests,
        tokens,
        emailCalls,
        get redeemCalls() {
            return redeemCalls;
        }
    };
}

function loadTokenStore(initialRows = []) {
    const storePath = require.resolve("../services/qrTokenStore");
    const rows = clone(initialRows);
    const originalLoad = Module._load;
    let tokenNumber = 0;
    const state = {
        rows,
        readCSV: async () => clone(state.rows),
        writeCSV: async (_file, _headers, updatedRows) => {
            state.rows = clone(updatedRows);
        }
    };

    Module._load = function (request, parent, isMain) {
        if (parent && parent.filename === storePath) {
            if (request === "./csvService") {
                return {
                    readCSV: state.readCSV,
                    writeCSV: state.writeCSV
                };
            }
            if (request === "./dbInit") {
                return {
                    QR_TOKENS_CSV: "fixture-qr-tokens.csv",
                    qrTokenHeaders: []
                };
            }
            if (request === "./qrService") {
                return {
                    generateSecureToken: () => `secure-${++tokenNumber}`,
                    buildReturnQrPayload: ({ token }) => `return:${token}`,
                    buildQrPayload: ({ tokenNo }) => `exit:${tokenNo}`,
                    generateQrDataUrl: async () => "data:image/png;base64,fixture"
                };
            }
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    delete require.cache[storePath];
    const store = require(storePath);
    delete require.cache[storePath];
    Module._load = originalLoad;
    return { store, state };
}

function response() {
    return {
        statusCode: 0,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };
}

async function invoke(handler, body) {
    const res = response();
    await handler({ body }, res);
    return res;
}

for (const requestType of ["leave", "outpass"]) {
    test(`${requestType} OUT creates and emails one movement-linked return QR`, async () => {
        const fixture = createFixture();
        const requestId = fixture.requests[requestType].id;
        const request = fixture.requests[requestType];
        const tokenNo = fixture.requests[requestType].token_no;
        const scannedExit = `EXIT:${requestType}:${requestId}:${tokenNo}`;
        fixture.files.set("movements.csv", [{
            movement_id: "STALE-20",
            student_id: "OLD-STUDENT",
            roll_no: "OLD-ROLL",
            token_no: "OLD-TOKEN",
            request_id: requestId,
            request_type: requestType,
            status: "OUT",
            created_at: new Date(Date.now() - 60 * 60 * 1000).toISOString()
        }]);

        const beforeOut = await invoke(fixture.controller.verifyQr, {
            qr: scannedExit
        });
        assert.equal(beforeOut.statusCode, 200);
        assert.equal(beforeOut.body.gate_status, "IN");

        const first = await invoke(fixture.controller.studentOut, {
            qr: scannedExit,
            gatekeeper_id: "GATE-1",
            gatekeeper_name: "Gatekeeper"
        });

        assert.equal(first.statusCode, 200);
        assert.equal(first.body.movement.status, "OUT");
        assert.equal(first.body.movement.out_date, dateText(new Date()));
        assert.ok(first.body.movement.out_time);
        assert.equal(first.body.qr_mode, "email_return_qr");
        assert.equal("return_qr" in first.body, false);
        assert.equal(fixture.emailCalls.length, 1);
        assert.equal(
            fixture.emailCalls[0][0].email,
            requestType === "leave" ? "leave@example.test" : "outpass@example.test"
        );
        assert.equal(fixture.tokens.size, 2);

        const duplicate = await invoke(fixture.controller.studentOut, {
            qr: scannedExit
        });
        assert.equal(duplicate.statusCode, 400);
        assert.equal(fixture.emailCalls.length, 1);
        assert.equal(fixture.tokens.size, 2);

        const returnToken = Array.from(fixture.tokens.values()).find(row =>
            row.token_id.startsWith("RTN-")
        );
        assert.equal(returnToken.movement_id, String(first.body.movement.movement_id));
        const returnPreview = await invoke(fixture.controller.verifyQr, {
            qr: `RETURN:${returnToken.token}`
        });
        assert.equal(returnPreview.statusCode, 200);
        assert.equal(returnPreview.body.gate_status, "OUT");
        assert.equal(returnPreview.body.qr_type, "return");

        const returned = await invoke(fixture.controller.studentIn, {
            qr: `RETURN:${returnToken.token}`
        });
        assert.equal(returned.statusCode, 200);
        assert.equal(returned.body.movement.status, "IN");

        const secondTrip = await invoke(fixture.controller.studentOut, {
            qr: scannedExit
        });
        assert.equal(secondTrip.statusCode, 400);
        assert.equal(fixture.files.get("movements.csv").length, 2);
        assert.equal(fixture.emailCalls.length, 1);
        assert.equal(
            fixture.files.get("notifications.csv").some(notification =>
                notification.audience === "warden"
            ),
            true
        );
        if (requestType === "outpass") {
            assert.equal(
                fixture.files.get("notifications.csv").some(notification =>
                    notification.title === "Student Exited Hostel" &&
                    notification.roll === "WARDEN-1"
                ),
                true
            );
        }
    });

    test(`${requestType} exit QR is rejected after its deadline without a movement`, async () => {
        const fixture = createFixture({ expired: true });
        const request = fixture.requests[requestType];
        const res = await invoke(fixture.controller.studentOut, {
            qr: `EXIT:${requestType}:${request.id}:${request.token_no}`
        });

        assert.equal(res.statusCode, 400);
        assert.equal(res.body.message, "This QR code has expired.");
        assert.equal(fixture.files.get("movements.csv").length, 0);
        assert.equal(fixture.tokens.size, 0);
        assert.equal(fixture.emailCalls.length, 0);
    });

    test(`${requestType} return QR accepts late IN, then rejects duplicate and invalid scans`, async () => {
        const fixture = createFixture({ expired: true });
        const request = fixture.requests[requestType];
        const movement = {
            movement_id: `MOV-${requestType}`,
            student_id: request.student_id,
            roll_no: request.roll_no,
            name: request.name,
            room_no: request.room_no,
            request_id: request.id,
            request_type: requestType,
            status: "OUT",
            out_date: requestType === "leave" ? request.from_date : request.out_date,
            out_time: requestType === "leave" ? "" : "08:00",
            expected_return: requestType === "leave" ? request.to_date : request.return_time,
            in_time: "",
            created_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
            updated_at: new Date(Date.now() - 60 * 60 * 1000).toISOString()
        };
        fixture.files.set("movements.csv", [movement]);
        fixture.files.set("notifications.csv", [{
            id: "42",
            type: "alert",
            title: "Student Late Return Alert",
            text: [
                "The student has not returned to the hostel by the approved expected return time.",
                "Late-return status: Not Yet Returned",
                `${requestType === "leave" ? "Leave" : "Outpass"} ID: ${request.id}`,
                `Movement ID: ${movement.movement_id}`
            ].join("\n"),
            time: new Date(Date.now() - 1000).toISOString(),
            read: "true",
            roll: request.roll_no,
            audience: "warden"
        }]);
        const returnToken = `RETURN-${movement.movement_id}`;
        fixture.tokens.set(returnToken, {
            token_id: `RTN-${movement.movement_id}`,
            token: returnToken,
            request_type: requestType,
            request_id: request.id,
            student_id: request.student_id,
            roll_no: request.roll_no,
            movement_id: movement.movement_id,
            status: "ACTIVE",
            expires_at: "2020-01-01T00:00:00.000Z"
        });

        const mismatchedIdentityToken = "RETURN-OTHER-STUDENT";
        fixture.tokens.set(mismatchedIdentityToken, {
            token_id: "RTN-OTHER-STUDENT",
            token: mismatchedIdentityToken,
            request_type: requestType,
            request_id: request.id,
            student_id: requestType === "leave" ? "ADM-O" : "ADM-L",
            roll_no: requestType === "leave" ? "ROLL-O" : "ROLL-L",
            movement_id: movement.movement_id,
            status: "ACTIVE"
        });
        const wrongStudentPreview = await invoke(fixture.controller.verifyQr, {
            qr: `RETURN:${mismatchedIdentityToken}`
        });
        assert.equal(wrongStudentPreview.statusCode, 400);
        const wrongStudentReturn = await invoke(fixture.controller.studentIn, {
            qr: `RETURN:${mismatchedIdentityToken}`
        });
        assert.equal(wrongStudentReturn.statusCode, 400);
        assert.equal(fixture.tokens.get(mismatchedIdentityToken).status, "ACTIVE");
        assert.equal(fixture.redeemCalls, 0);

        movement.request_id = "UNRELATED-REQUEST";
        const unrelated = await invoke(fixture.controller.studentIn, {
            qr: `RETURN:${returnToken}`
        });
        assert.equal(unrelated.statusCode, 400);
        assert.equal(fixture.tokens.get(returnToken).status, "ACTIVE");
        assert.equal(fixture.redeemCalls, 0);
        movement.request_id = request.id;

        const invalid = await invoke(fixture.controller.studentIn, {
            qr: "RETURN:INVALID"
        });
        assert.equal(invalid.statusCode, 400);
        assert.equal(fixture.files.get("movements.csv")[0].status, "OUT");
        assert.equal(fixture.redeemCalls, 0);

        const returned = await invoke(fixture.controller.studentIn, {
            qr: `RETURN:${returnToken}`,
            gatekeeper_id: "GATE-1"
        });
        assert.equal(returned.statusCode, 200);
        assert.equal(returned.body.movement.status, "IN");
        assert.ok(returned.body.movement.in_time);
        assert.equal(fixture.tokens.get(returnToken).status, "USED");
        assert.equal(fixture.redeemCalls, 1);
        assert.equal(
            fixture.files.get("notifications.csv").some(notification =>
                notification.id === "42"
            ),
            true
        );

        const duplicate = await invoke(fixture.controller.studentIn, {
            qr: `RETURN:${returnToken}`
        });
        assert.equal(duplicate.statusCode, 400);
        assert.equal(fixture.redeemCalls, 1);

        fixture.tokens.set("ACTIVE-STALE", {
            token_id: "RTN-STALE",
            token: "ACTIVE-STALE",
            request_type: requestType,
            request_id: request.id,
            student_id: request.student_id,
            roll_no: request.roll_no,
            movement_id: movement.movement_id,
            status: "ACTIVE"
        });
        const alreadyIn = await invoke(fixture.controller.studentIn, {
            qr: "RETURN:ACTIVE-STALE"
        });
        assert.equal(alreadyIn.statusCode, 400);
        assert.equal(fixture.redeemCalls, 1);
    });
}

test("exit tokens are consumed on OUT and return tokens do not expire", async () => {
    const { store, state } = loadTokenStore([{
        token_id: "RTN-OLD",
        token: "legacy-return-token",
        request_type: "outpass",
        request_id: "O-OLD",
        movement_id: "M-OLD",
        status: "ACTIVE",
        expires_at: "2020-01-01T00:00:00.000Z"
    }]);

    const legacyPreview = await store.previewToken("legacy-return-token");
    assert.equal(legacyPreview.status, "ACTIVE");
    const legacyRedeemed = await store.redeemToken({
        token: "legacy-return-token",
        gatekeeperId: "GATE-1"
    });
    assert.equal(legacyRedeemed.ok, true);
    assert.equal((await store.redeemToken({
        token: "legacy-return-token"
    })).ok, false);

    await store.issueExitToken({
        requestType: "leave",
        requestId: "L-EXIT",
        studentId: "ADM-EXIT",
        rollNo: "ROLL-EXIT",
        tokenNo: "exit-token"
    });
    const boundExit = await store.bindExitTokenToMovement({
        token: "exit-token",
        requestType: "leave",
        requestId: "L-EXIT",
        movementId: "M-EXIT"
    });
    assert.equal(boundExit.status, "USED");
    assert.equal((await store.previewToken("exit-token")).status, "USED");

    const issued = await store.issueReturnToken({
        requestType: "leave",
        requestId: "L-1",
        studentId: "ADM-1",
        rollNo: "ROLL-1",
        movementId: "M-1"
    });
    const issuedRow = state.rows.find(row => row.movement_id === "M-1");
    assert.equal(issuedRow.expires_at, "");
    assert.match(issued.qrString, /secure-1/);
    assert.equal(await store.hasReturnTokenForMovement("M-1"), true);
});
