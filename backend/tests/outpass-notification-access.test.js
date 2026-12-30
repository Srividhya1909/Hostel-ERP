const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
    notificationVisibleToHostel,
    notificationVisibleToWarden
} = require("../middleware/wardenHostelAccess");
const {
    getLateDurationMinutes
} = require("../controllers/gatekeeperController");

const femaleStudentIds = new Set(["26ai022"]);
const maleStudentIds = new Set(["26ai050"]);

test("outpass movement alerts are isolated by student gender and warden recipient", () => {
    const notification = {
        audience: "warden",
        roll: "WRD103",
        title: "Student Exited Hostel",
        text: "Student Name: Example\nRoll Number: 26AI022\nMovement ID: 8"
    };

    assert.equal(notificationVisibleToHostel(notification, femaleStudentIds), true);
    assert.equal(notificationVisibleToHostel(notification, maleStudentIds), false);
    assert.equal(
        notificationVisibleToWarden(notification, "WRD103", femaleStudentIds),
        true
    );
    assert.equal(
        notificationVisibleToWarden(notification, "WRD104", femaleStudentIds),
        false
    );
    assert.equal(
        notificationVisibleToWarden(notification, "WRD201", maleStudentIds),
        false
    );
});

test("late-return alerts use the same gender-isolated recipient checks", () => {
    const notification = {
        audience: "warden",
        roll: "WRD103",
        title: "Late Outpass Return — Returned",
        text: "Roll Number: 26AI022\nMovement ID: 8"
    };

    assert.equal(notificationVisibleToHostel(notification, femaleStudentIds), true);
    assert.equal(notificationVisibleToHostel(notification, maleStudentIds), false);
    assert.equal(
        notificationVisibleToWarden(notification, "WRD103", femaleStudentIds),
        true
    );
    assert.equal(
        notificationVisibleToWarden(notification, "WRD201", maleStudentIds),
        false
    );
});

test("late duration detects the first minute after the approved deadline", () => {
    const expected = new Date("2026-12-23T16:00:00.000Z");
    const atDeadline = new Date(expected.getTime());
    const oneMinuteLate = new Date(expected.getTime() + 60000);

    assert.equal(getLateDurationMinutes(expected, atDeadline), 0);
    assert.equal(getLateDurationMinutes(expected, oneMinuteLate), 1);
});

test("early return notifications reach the correct hostel warden", () => {
    const notification = {
        audience: "warden",
        roll: "26AI022",
        title: "Early Return Notification",
        text: "Student requested early return"
    };

    assert.equal(
        notificationVisibleToWarden(notification, "WRD103", femaleStudentIds),
        true
    );

    assert.equal(
        notificationVisibleToWarden(notification, "WRD201", maleStudentIds),
        false
    );
});

test("leave extension notifications reach the warden of the student's hostel", () => {
    const notification = {
        audience: "warden",
        roll: "",
        title: "Leave Extension Request",
        text: "Example Student (26AI022) requested a leave extension"
    };

    assert.equal(
        notificationVisibleToHostel(notification, femaleStudentIds),
        true
    );

    assert.equal(
        notificationVisibleToWarden(notification, "WRD103", femaleStudentIds),
        true
    );
});
