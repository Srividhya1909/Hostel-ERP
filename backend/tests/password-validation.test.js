const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const studentPasswordResetController = require("../controllers/studentPasswordResetController");
const wardenController = require("../controllers/wardenController");
const wardenPasswordResetController = require("../controllers/wardenPasswordResetController");
const { getPasswordValidationMessage } = require("../services/passwordValidation");

function mockResponse() {
    return {
        statusCode: 200,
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

test("password validation reports each missing registration requirement", () => {
    const cases = [
        ["", "at least 8 characters"],
        ["Short1!", "at least 8 characters"],
        ["lowercase1!", "at least one uppercase letter (A-Z)"],
        ["UPPERCASE1!", "at least one lowercase letter (a-z)"],
        ["Uppercase1", "at least one special character"]
    ];

    for (const [password, missingRule] of cases) {
        assert.ok(getPasswordValidationMessage(password).includes(missingRule));
    }

    assert.equal(getPasswordValidationMessage("Student#2026"), "");
    assert.equal(getPasswordValidationMessage("Abcdefg!"), "");
    assert.equal(wardenPasswordResetController.isPasswordStrong("Abcdefg!"), true);
});

test("the browser validator gives the same real-time password messages", () => {
    const listeners = {};
    const input = {
        value: "",
        form: null,
        addEventListener(eventName, listener) {
            listeners[eventName] = listener;
        }
    };
    const hint = { textContent: "" };
    const browser = {
        window: { setTimeout },
        document: {
            getElementById(id) {
                return id === "password" ? input : hint;
            }
        }
    };
    const helperPath = path.join(__dirname, "../../js/password-validation.js");
    vm.runInNewContext(fs.readFileSync(helperPath, "utf8"), browser);
    const browserMessage = browser.window.getPasswordValidationMessage("weak");

    assert.equal(browserMessage, getPasswordValidationMessage("weak"));
    browser.window.initializePasswordValidation("password", "hint");
    input.value = "weak";
    listeners.input();
    assert.equal(hint.textContent, browserMessage);
    input.value = "Student#2026";
    listeners.input();
    assert.equal(hint.textContent, "Password meets all requirements.");
});

test("student and warden reset and warden registration reject weak passwords", async () => {
    const password = "lowercase1!";
    const expectedMessage = getPasswordValidationMessage(password);

    const studentResponse = mockResponse();
    await studentPasswordResetController.completeStudentPasswordReset({
        body: { token: "unused-token", newPassword: password, confirmPassword: password }
    }, studentResponse);
    assert.equal(studentResponse.statusCode, 400);
    assert.equal(studentResponse.body.message, expectedMessage);

    const wardenResetResponse = mockResponse();
    await wardenPasswordResetController.completeWardenPasswordReset({
        ip: "password-validation-test",
        body: { token: "unused-token", newPassword: password, confirmPassword: password }
    }, wardenResetResponse);
    assert.equal(wardenResetResponse.statusCode, 400);
    assert.equal(wardenResetResponse.body.message, expectedMessage);

    const wardenRegistrationResponse = mockResponse();
    await wardenController.registerWarden({
        file: { filename: "id-proof.jpg" },
        body: {
            employee_id: "PASSWORD-TEST",
            full_name: "Test Warden",
            phone_no: "5551234567",
            email: "password-test@example.test",
            password
        }
    }, wardenRegistrationResponse);
    assert.equal(wardenRegistrationResponse.statusCode, 400);
    assert.equal(wardenRegistrationResponse.body.message, expectedMessage);
});
