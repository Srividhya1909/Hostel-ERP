
const express = require("express");
const router = express.Router();

const {
    getNotifications,
    createNotification,
    markAsRead,
    markAllAsRead
} = require("../controllers/notificationController");

const { optionalWardenHostel } = require("../middleware/wardenHostelAccess");

router.get("/", optionalWardenHostel, getNotifications);
router.post("/", createNotification);
router.patch("/read-all", optionalWardenHostel, markAllAsRead);
router.patch("/:id/read", optionalWardenHostel, markAsRead);

module.exports = router;
