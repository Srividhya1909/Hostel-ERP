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

router.get("/stats", getRoomStats);
router.get("/waiting-students", getStudentsWaitingForAllocation);
router.get("/waiting", getStudentsWaitingForAllocation);
router.post("/allocate", allocateRoom);
router.post("/vacate", requireWarden, vacateRoom);
router.delete("/:roomId/allocations/:studentId", requireWarden, cancelStudentRoomAllocationByWarden);
router.post("/transfer", requireWarden, transferRoom);
router.post("/maintenance", toggleMaintenance);
router.get("/", getAllRooms);

module.exports = router;

