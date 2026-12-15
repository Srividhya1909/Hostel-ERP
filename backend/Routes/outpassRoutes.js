const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const router = express.Router();

const uploadDir = path.join(__dirname, "../uploads/proofs");
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        cb(null, `outpass_proof_${Date.now()}${ext}`);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 }
});

const {
    applyOutpass,
    getAllOutpasses,
    getPendingOutpasses,
    getStudentOutpasses,
    updateOutpassStatus
} = require("../controllers/outpassController");
const { optionalWardenHostel } = require("../middleware/wardenHostelAccess");

router.post("/", upload.single("proof"), applyOutpass);
router.get("/pending", optionalWardenHostel, getPendingOutpasses);
router.get("/student/:id", getStudentOutpasses);
router.get("/", optionalWardenHostel, getAllOutpasses);
router.patch("/:id", optionalWardenHostel, updateOutpassStatus);

module.exports = router;
