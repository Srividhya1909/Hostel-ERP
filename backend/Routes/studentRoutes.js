
const express = require("express");
const {
    requireWardenHostel,
    optionalWardenHostel
} = require("../middleware/wardenHostelAccess");
const multer = require("multer");
const path = require("path");
const fs = require("fs");

const router = express.Router();

const uploadDir = path.join(__dirname, "../uploads/students");

if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),

    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();

        const safeRoll = String(req.body.roll_no || "student")
            .replace(/[^a-zA-Z0-9_-]/g, "_");

        cb(null, `${safeRoll}_${Date.now()}${ext}`);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },

    fileFilter: (req, file, cb) => {
        const isPassport = file.fieldname === "passportPhoto";

        const allowed = isPassport
            ? ["image/jpeg", "image/png"]
            : ["image/jpeg", "image/png", "application/pdf"];

        if (!allowed.includes(file.mimetype)) {
            return cb(new Error(
                isPassport
                    ? "Passport photo must be JPG or PNG."
                    : "ID proof must be JPG, PNG, or PDF."
            ));
        }

        cb(null, true);
    }
});

const {
    getAllStudents,
    getActiveDepartments,
    getStudentById,
    registerStudent,
    loginStudent,
    getStudentProfile,
    getStudentRegistrations,
    searchStudentsByName,
    approveStudent,
    rejectStudent,
    removeStudentPermanently
} = require("../controllers/studentController");

const {
    requestStudentPasswordReset,
    verifyStudentPasswordReset,
    completeStudentPasswordReset
} = require("../controllers/studentPasswordResetController");

// Static / specialized routes first
router.get("/departments", getActiveDepartments);
router.get("/registrations", getStudentRegistrations);
router.get("/search", searchStudentsByName);
router.get("/profile/:login_id", getStudentProfile);

router.post("/password-reset/request", requestStudentPasswordReset);
router.post("/password-reset/verify", verifyStudentPasswordReset);
router.post("/password-reset/complete", completeStudentPasswordReset);

// Registration & Login
router.post(
    "/register",
    upload.fields([
        { name: "passportPhoto", maxCount: 1 },
        { name: "idProof", maxCount: 1 }
    ]),
    registerStudent
);

router.post("/login", loginStudent);

// Student actions
router.patch("/:roll_no/approve", optionalWardenHostel, approveStudent);
router.patch("/:roll_no/reject", optionalWardenHostel, rejectStudent);

router.delete(
    "/:roll_no",
    requireWardenHostel,
    removeStudentPermanently
);

router.delete(
    "/:roll_no/vacate",
    requireWardenHostel,
    removeStudentPermanently
);

// General collection & parameterized student ID
router.get("/", getAllStudents);

// Warden-only student list with hostel isolation
router.get("/warden-list", requireWardenHostel, getAllStudents);
router.get("/warden-registrations", requireWardenHostel, getStudentRegistrations);

router.get("/:id", getStudentById);

module.exports = router;
