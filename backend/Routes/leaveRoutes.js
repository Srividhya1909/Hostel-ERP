
const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");

const router = express.Router();

// =====================================================
// MULTER CONFIGURATION FOR LEAVE PROOF UPLOADS
// =====================================================

const uploadDir = path.join(__dirname, "../uploads/proofs");

if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadDir);
    },

    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        cb(null, `leave_proof_${Date.now()}${ext}`);
    }
});

const upload = multer({
    storage,
    limits: {
        fileSize: 5 * 1024 * 1024
    }
});

// =====================================================
// IMPORT LEAVE CONTROLLERS
// =====================================================

const {
    applyLeave,
    getAllLeaves,
    getPendingLeaves,
    getStudentLeaves,
    getStudentLeaveAccess,
    updateLeaveStatus,
    requestLeaveExtension,
    reviewLeaveExtension
} = require("../controllers/leaveController");

// =====================================================
// APPLY FOR LEAVE
// =====================================================

// Multer processes FormData and makes req.body available.
router.post("/", upload.single("proof"), applyLeave);

// =====================================================
// GET LEAVE REQUESTS
// =====================================================

router.get("/pending", getPendingLeaves);

router.get("/student/:id/access", getStudentLeaveAccess);

router.get("/student/:id", getStudentLeaves);

router.get("/", getAllLeaves);

// =====================================================
// APPROVE / REJECT LEAVE
// =====================================================

router.patch("/:id", updateLeaveStatus);

// =====================================================
// LEAVE EXTENSION
// =====================================================

router.post("/:id/extension", requestLeaveExtension);

router.patch("/:id/extension", reviewLeaveExtension);

// =====================================================
// EXPORT
// =====================================================

module.exports = router;
