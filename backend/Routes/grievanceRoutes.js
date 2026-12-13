
const express = require("express");
const router = express.Router();

const {
    submitGrievance,
    getGrievances,
    updateGrievanceStatus
} = require("../controllers/grievanceController");

// Student submits a grievance
router.post("/", submitGrievance);

// Warden and Admin view grievances
router.get("/", getGrievances);

// Warden updates a particular grievance status
router.patch("/:grievance_id/status", updateGrievanceStatus);

module.exports = router;
