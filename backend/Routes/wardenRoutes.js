
const express = require("express");
const router = express.Router();
const { requireWarden } = require("../services/wardenSession");
const {
    getWardenReport,
    downloadWardenReportPdf
} = require("../controllers/wardenReportsController");

const {
    registerWarden,
    loginWarden,
    getAllWardens,
    getWardenProfile,
    updateWardenProfile,
    getDashboardStats
} = require("../controllers/wardenController");

// Separate controller for Warden inspection grievances
const {
    submitWardenGrievance
} = require("../controllers/wardenGrievanceController");

const {
    requestWardenPasswordReset,
    verifyWardenPasswordReset,
    completeWardenPasswordReset
} = require("../controllers/wardenPasswordResetController");

router.post("/register", registerWarden);
router.post("/login", loginWarden);
router.post("/forgot-password", requestWardenPasswordReset);
router.post("/reset-password/verify", verifyWardenPasswordReset);
router.post("/reset-password", completeWardenPasswordReset);

// Warden submits room inspection grievances
router.post("/grievances", submitWardenGrievance);

// Dashboard statistics
router.get("/dashboard-stats", getDashboardStats);
router.get("/stats", getDashboardStats);

// Warden profile routes
router.get("/profile/:employee_id", getWardenProfile);
router.put("/profile/:employee_id", updateWardenProfile);
router.patch("/profile/:employee_id", updateWardenProfile);
router.post("/profile/:employee_id", updateWardenProfile);

router.get("/reports/:reportType/pdf", requireWarden, downloadWardenReportPdf);
router.get("/reports/:reportType", requireWarden, getWardenReport);

router.get("/profile", getWardenProfile);
router.put("/profile", updateWardenProfile);

// General employee profile routes
router.get("/:employee_id", getWardenProfile);
router.put("/:employee_id", updateWardenProfile);
router.patch("/:employee_id", updateWardenProfile);

// All wardens
router.get("/", getAllWardens);

module.exports = router;
