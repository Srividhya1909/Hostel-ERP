
const express = require("express");
const router = express.Router();

const {
    submitGrievance,
    getGrievances,
    updateGrievanceStatus
} = require("../controllers/grievanceController");
const { requireWardenHostel } = require("../middleware/wardenHostelAccess");

// Student submits a grievance
router.post("/", submitGrievance);

// Warden views grievances of their own hostel only
router.get("/", requireWardenHostel, getGrievances);

// Warden updates a grievance status (own hostel only)
router.patch("/:grievance_id/status", requireWardenHostel, updateGrievanceStatus);

module.exports = router;
