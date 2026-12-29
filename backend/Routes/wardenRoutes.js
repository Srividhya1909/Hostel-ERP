
const express = require("express");
const router = express.Router();

const multer = require("multer");
const path = require("path");
const fs = require("fs");

const uploadDir = path.join(__dirname, "../uploads/wardens");

if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),

    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        cb(null, `warden_${Date.now()}${ext}`);
    }
});

const uploadWardenProof = multer({
    storage,
    limits: {
        fileSize: 1 * 1024 * 1024
    },
    fileFilter: (req, file, cb) => {
        const allowed = ["image/jpeg", "image/png", "application/pdf"];

        if (!allowed.includes(file.mimetype)) {
            return cb(new Error("ID proof must be JPG, PNG, or PDF."));
        }

        cb(null, true);
    }
});

const { requireWardenHostel } = require("../middleware/wardenHostelAccess");
const { requireWarden } = require("../services/wardenSession");

const {
    registerWarden,
    loginWarden,
    getAllWardens,
    getWardenProfile,
    updateWardenProfile,
    getDashboardStats
} = require("../controllers/wardenController");

const {
    getWardenStudentStatuses
} = require("../controllers/studentStatusController");

const {
    getWardenGrievances,
    submitWardenGrievance
} = require("../controllers/wardenGrievanceController");

const {
    requestWardenPasswordReset,
    verifyWardenPasswordReset,
    completeWardenPasswordReset
} = require("../controllers/wardenPasswordResetController");

const {
    getWardenReport,
    downloadWardenReportPdf
} = require("../controllers/wardenReportsController");

const {
    getLateEntryAlerts
} = require("../controllers/wardenLateEntryController");

// Registration and login
router.post(
    "/register",
    uploadWardenProof.single("idProof"),
    registerWarden
);router.post("/login", loginWarden);

// Password reset
router.post("/forgot-password", requestWardenPasswordReset);
router.post("/reset-password/verify", verifyWardenPasswordReset);
router.post("/reset-password", completeWardenPasswordReset);

// Warden grievances
router.get("/grievances", requireWarden, getWardenGrievances);
router.post("/grievances", requireWarden, submitWardenGrievance);

// Dashboard statistics
router.get("/dashboard-stats", requireWardenHostel, getDashboardStats);
router.get("/stats", requireWardenHostel, getDashboardStats);

// Student status
router.get(
    "/student-status",
    requireWardenHostel,   
    getWardenStudentStatuses
);

// Late entry alerts
router.get("/late-entry-alerts", requireWardenHostel, getLateEntryAlerts);

// Warden reports
router.get("/reports/:reportType/pdf", requireWardenHostel, downloadWardenReportPdf);
router.get("/reports/:reportType", requireWardenHostel, getWardenReport);
// Warden profile routes
router.get("/profile/:employee_id", getWardenProfile);
router.put("/profile/:employee_id", updateWardenProfile);
router.patch("/profile/:employee_id", updateWardenProfile);
router.post("/profile/:employee_id", updateWardenProfile);

router.get("/profile", getWardenProfile);
router.put("/profile", updateWardenProfile);

// General employee profile routes
router.get("/:employee_id", getWardenProfile);
router.put("/:employee_id", updateWardenProfile);
router.patch("/:employee_id", updateWardenProfile);

// All wardens
router.get("/", getAllWardens);

module.exports = router;
