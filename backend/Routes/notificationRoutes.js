const express = require("express");
const router = express.Router();

const {
    getNotifications,
    createNotification,
    markAsRead,
    markAllAsRead
} = require("../controllers/notificationController");
const { requireWarden } = require("../services/wardenSession");

function requireWardenNotificationRequest(req, res, next) {
    const audience = String(
        req.query.audience || req.body?.audience || ""
    ).toLowerCase();
    if (audience !== "warden") return next();
    return requireWarden(req, res, next);
}

router.get("/", requireWardenNotificationRequest, getNotifications);
router.post("/", createNotification);
router.patch("/read-all", requireWardenNotificationRequest, markAllAsRead);
router.patch("/:id/read", requireWardenNotificationRequest, markAsRead);

module.exports = router;
