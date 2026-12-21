const express = require("express");
const router = express.Router();

const {
    getAllRooms,
    getRoomStats,
    getStudentsWaitingForAllocation,
    allocateRoom,
    vacateRoom,
    cancelStudentRoomAllocationByWarden,
    transferRoom,
    toggleMaintenance
} = require("../controllers/roomController");
const { requireWarden } = require("../services/wardenSession");
const { optionalWardenHostel } = require("../middleware/wardenHostelAccess");

router.get("/stats", optionalWardenHostel, getRoomStats);
router.get("/waiting-students", optionalWardenHostel, getStudentsWaitingForAllocation);
router.get("/waiting", optionalWardenHostel, getStudentsWaitingForAllocation);
router.post("/allocate", optionalWardenHostel, allocateRoom);
router.post("/vacate", requireWarden, vacateRoom);
router.delete("/:roomId/allocations/:studentId", requireWarden, cancelStudentRoomAllocationByWarden);
router.post("/transfer", requireWarden, optionalWardenHostel, transferRoom);
router.post("/maintenance", toggleMaintenance);
router.get("/", optionalWardenHostel, getAllRooms);

module.exports = router;

