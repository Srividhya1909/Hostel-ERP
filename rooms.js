
/* ============================================================
   rooms.js
   Data layer for Room Allocation / Room Management.
   Connected to Node.js Express REST APIs & CSV persistence.
   ============================================================ */

const ROOMS_API_BASE = (window.location.port === "3000") ? "" : "http://localhost:3000";

let backendRoomsList = [];
let backendHostelBlocks = [];
let backendHostelBlocksLoaded = false;
let backendWaitingStudents = [];
let backendRoomStats = {
  totalRooms: 0,
  occupiedRooms: 0,
  availableRooms: 0,
  partiallyFilledRooms: 0,
  fullRooms: 0,
  maintenanceRooms: 0,
  vacantBeds: 0,
  waitingStudents: 0
};

function pad(n, len = 2) { return String(n).padStart(len, "0"); }
function buildRoomId(block, floor, num) { return `${block}${floor}${pad(num, 2)}`; }
function roomBlock(roomId) { return roomId ? roomId[0] : ""; }
function roomFloor(roomId) { return roomId ? roomId[1] : ""; }

function roomApiFetch(url, options = {}) {
  const token = sessionStorage.getItem("wardenAuthToken");
  return fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  });
}

function getAllRoomIds() {
  if (backendRoomsList.length > 0) {
    return backendRoomsList.map(r => r.room_id || r.id);
  }
  return [];
}

function getHostelBlocks() {
  if (backendHostelBlocksLoaded) {
    return backendHostelBlocks
      .map(block => block.identifier)
      .filter(Boolean)
      .sort();
  }

  if (backendRoomsList.length > 0) {
    const blocks = backendRoomsList.map(r => r.block).filter(Boolean);
    return [...new Set(blocks)].sort();
  }
  return sessionStorage.getItem("wardenAuthToken") ? [] : ["A", "B", "C", "D"];
}

function getHostelBlockName(identifier) {
  const value = String(identifier || "").trim();

  const block = backendHostelBlocks.find(item =>
    String(item.identifier) === value ||
    String(item.name).toLowerCase() === value.toLowerCase()
  );

  if (block && block.name) {
    return block.name;
  }

  const fallbackNames = {
    "1": "Block A",
    "2": "Block B",
    "3": "Block C",
    "4": "Block D",
    "A": "Block A",
    "B": "Block B",
    "C": "Block C",
    "D": "Block D"
  };

  return fallbackNames[value.toUpperCase()] || `Block ${value}`;
}

function getFloorsForBlock(block) {
  if (backendRoomsList.length > 0) {
    const floors = backendRoomsList
      .filter(r => !block || r.block === block)
      .map(r => Number(r.floor))
      .filter(f => !isNaN(f));

    return [...new Set(floors)].sort((a, b) => a - b);
  }
  return sessionStorage.getItem("wardenAuthToken") ? [] : [1, 2, 3];
}

function getRoomNumbersForFloor(block, floor) {
  if (backendRoomsList.length > 0) {
    return backendRoomsList
      .filter(r =>
        (!block || r.block === block) &&
        (!floor || Number(r.floor) === Number(floor))
      )
      .map(r => r.room_id || r.id);
  }

  return [];
}


// ============================================================
// FETCH WAITING STUDENTS
// ============================================================

async function fetchWaitingStudentsFromBackend() {
  try {
    const res = await roomApiFetch(`${ROOMS_API_BASE}/api/rooms/waiting-students`);
    const data = await res.json();

    if (res.ok && data.success && Array.isArray(data.students)) {
      backendWaitingStudents = data.students;
    }

    return backendWaitingStudents;

  } catch (err) {
    console.error("fetchWaitingStudentsFromBackend error:", err);
    return [];
  }
}


// ============================================================
// FETCH ROOMS AND STATISTICS
// ============================================================

async function fetchRoomsFromBackend() {
  try {
    const [roomsRes, statsRes, waitingRes] = await Promise.all([
      roomApiFetch(`${ROOMS_API_BASE}/api/rooms`).then(r => r.json()).catch(() => ({ rooms: [] })),
      roomApiFetch(`${ROOMS_API_BASE}/api/rooms/stats`).then(r => r.json()).catch(() => ({ stats: null })),
      fetchWaitingStudentsFromBackend().catch(() => [])
    ]);

    if (roomsRes.success && Array.isArray(roomsRes.rooms)) {
      backendRoomsList = roomsRes.rooms;
      if (Array.isArray(roomsRes.blocks)) {
        backendHostelBlocks = roomsRes.blocks;
        backendHostelBlocksLoaded = true;
      }
    }

    if (statsRes.success && statsRes.stats) {
      backendRoomStats = statsRes.stats;

    } else if (backendRoomsList.length > 0) {

      const totalRooms = backendRoomsList.length;
      let totalBeds = 0;
      let occupiedBeds = 0;
      let occupiedRooms = 0;
      let fullRooms = 0;
      let partiallyFilledRooms = 0;
      let availableRooms = 0;
      let maintenanceRooms = 0;

      backendRoomsList.forEach(r => {
        const cap = Number(r.capacity) || 4;
        const occ = Number(r.occupied) || 0;

        totalBeds += cap;
        occupiedBeds += occ;

        if (r.maintenance) maintenanceRooms++;
        else if (occ >= cap) fullRooms++;
        else if (occ > 0) partiallyFilledRooms++;
        else availableRooms++;
      });

      occupiedRooms = fullRooms + partiallyFilledRooms;

      backendRoomStats = {
        totalRooms,
        totalBeds,
        occupiedBeds,
        vacantBeds: Math.max(0, totalBeds - occupiedBeds),
        availableRooms,
        partiallyFilledRooms,
        fullRooms,
        occupiedRooms,
        maintenanceRooms,
        waitingStudents: backendWaitingStudents.length
      };
    }

    refreshAllocBadge();

    return backendRoomsList;

  } catch (err) {
    console.error("fetchRoomsFromBackend error:", err);
    return [];
  }
}

async function permanentlyRemoveStudent(admissionNo) {
  const token = sessionStorage.getItem("wardenAuthToken");
  if (!token) {
    throw new Error("Your Warden session needs to be renewed. Sign out and sign in again.");
  }

  const response = await fetch(
    `${ROOMS_API_BASE}/api/students/${encodeURIComponent(admissionNo)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` }
    }
  );
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.success) {
    throw new Error(result.message || "Student could not be permanently removed.");
  }
  return result;
}

function getAllRoomsInfo() {
  return backendRoomsList;
}

function getRoomInfo(roomId) {
  const found = backendRoomsList.find(
    r => r.id === roomId || r.room_id === roomId
  );

  if (found) return found;

  const occupants = getResidents().filter(r => r.room === roomId);
  const cap = 4;

  return {
    id: roomId,
    room_id: roomId,
    block: roomBlock(roomId),
    floor: roomFloor(roomId),
    capacity: cap,
    occupied: occupants.length,
    available: Math.max(0, cap - occupants.length),
    status: occupants.length >= cap
      ? "Full"
      : (occupants.length > 0 ? "Partially Filled" : "Available"),
    maintenance: false,
    occupants: occupants
  };
}

function getRoomStats() {
  return backendRoomStats;
}


// ============================================================
// RESIDENTS
// ============================================================

function getResidents() {
  return getRegistrations().filter(
    r => String(r.status).toLowerCase() === "approved" && r.room
  );
}


function getUnallocatedResidents() {

  // Prefer the backend waiting list.
  if (backendWaitingStudents.length > 0) {
    return backendWaitingStudents;
  }

  // Fallback to registrations if waiting list is empty.
  return getRegistrations().filter(r =>
    String(r.status).toLowerCase() !== "rejected" &&
    String(r.status).toLowerCase() !== "inactive" &&
    (!r.room || r.room === "Not Allocated" || r.room.trim() === "")
  );
}


// ============================================================
// REFRESH ALLOCATION BADGE
// ============================================================

function refreshAllocBadge() {
  const count = getUnallocatedResidents().length;
  const badge = document.getElementById("sidebarAllocBadge");

  if (badge) {
    badge.style.display = count > 0 ? "inline-flex" : "none";
    badge.textContent = count > 99 ? "99+" : count;
  }
}


// ============================================================
// ROOM OCCUPANTS AND BEDS
// ============================================================

function residentsOfRoom(roomId) {
  const room = backendRoomsList.find(
    r => r.id === roomId || r.room_id === roomId
  );

  return room ? (room.occupants || []) : [];
}


function availableBedsOfRoom(roomId) {
    const room = getRoomInfo(roomId);

    if (!room) return [];

    const capacity = Number(room.capacity) || 4;

    const occupiedBeds = (room.occupants || [])
        .map(occupant => Number(occupant.bed))
        .filter(bed => Number.isInteger(bed) && bed >= 1 && bed <= capacity);

    return Array.from(
        { length: capacity },
        (_, index) => index + 1
    ).filter(bed => !occupiedBeds.includes(bed));
}

function isRoomUnderMaintenance(roomId) {
  const room = getRoomInfo(roomId);
  return !!room.maintenance;
}


// ============================================================
// ROOM MAINTENANCE
// ============================================================

async function setRoomMaintenance(roomId, flag) {
  try {
    await roomApiFetch(`${ROOMS_API_BASE}/api/rooms/maintenance`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        room_id: roomId,
        maintenance: flag
      })
    });

    await fetchRoomsFromBackend();

  } catch (err) {
    console.error("setRoomMaintenance error:", err);
  }
}


// ============================================================
// ALLOCATE ROOM AND APPROVE
// ============================================================

async function allocateRoomAndApprove(id, roomData) {
  const reg = findRegistration(id);

  if (!reg) {
    throw new Error("Registration not found.");
  }

  const admissionNo = reg.admissionNo;

  const loggedInWarden = JSON.parse(
    sessionStorage.getItem("loggedInWarden") || "null"
  );

  // Registration approval + room allocation must use the room allocation
  // endpoint so block/floor/bed validation and the room-aware approval email
  // happen in the same backend workflow.
  const response = await roomApiFetch(`${ROOMS_API_BASE}/api/rooms/allocate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      admission_no: admissionNo,
      roll_no: reg.roll || admissionNo,
      room_no: roomData.room,
      block: roomData.block || "",
      floor: roomData.floor || "",
      bed: roomData.bed || "",
      registration_status: reg.status || "Pending",
      approved_by:
        loggedInWarden?.employee_id ||
        loggedInWarden?.full_name ||
        "Warden"
    })
  });

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Student room allocation and approval failed."
    );
  }

  await Promise.all([
    fetchRoomsFromBackend(),
    fetchRegistrationsFromBackend(),
    fetchWaitingStudentsFromBackend()
  ]);

  return result.student;
}


// ============================================================
// ALLOCATE ROOM TO WAITING STUDENT
// UPDATED: Searches waiting list using admission number
// ============================================================

async function allocateRoomToRegistration(studentIdentifier, roomId, bed) {
  try {
    const identifier = String(studentIdentifier || "").trim();
    if (!identifier) return { error: "Student ID is required." };
    const waitingStudents = getUnallocatedResidents();
    const normalizedIdentifier = identifier.toLowerCase();
    const waitingStudent = waitingStudents.find(student =>
      [student.admissionNo, student.roll].some(value =>
        String(value || "").trim().toLowerCase() === normalizedIdentifier
      )
    ) || waitingStudents.find(student =>
      Number.isInteger(Number(identifier)) && student.id === Number(identifier)
    );
    const reg = waitingStudent || findRegistration(identifier);
    if (!reg) return { error: "Registration not found in active list." };
    const studentId = reg.admissionNo || reg.roll;
    const response = await roomApiFetch(`${ROOMS_API_BASE}/api/rooms/allocate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        student_id: studentId,
        room_no: roomId,
        bed: bed
      })
    });

    const result = await response.json();

    if (!response.ok || !result.success) {
      return {
        error: result.message || "Allocation failed"
      };
    }

    await Promise.all([
      fetchRoomsFromBackend(),
      fetchRegistrationsFromBackend(),
      fetchWaitingStudentsFromBackend()
    ]);

    return {
      success: true,
      reg: reg
    };

  } catch (err) {
    console.error("allocateRoomToRegistration error:", err);

    return {
      error: err.message
    };
  }
}


// ============================================================
// STUDENT SEARCH ACTIONS
// ============================================================

// 1. Permanently vacate student from hostel
async function permanentlyVacateStudent(student, reason, selectedReason) {
    const studentId = student.roll || student.admissionNo;

    const response = await wardenFetch(
        `${ROOMS_API_BASE}/api/students/${encodeURIComponent(studentId)}/vacate`,
        {
            method: "DELETE",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                reason,
                selected_reason: selectedReason
            })
        }
    );

    const result = await response.json();

    if (!response.ok || !result.success) {
        throw new Error(result.message || "Permanent vacation failed.");
    }

    await Promise.all([
        fetchStudentsFromBackend(),
        fetchRegistrationsFromBackend(),
        fetchRoomsFromBackend(),
        fetchWaitingStudentsFromBackend()
    ]);

    return result;
}


// 2. Remove student from current room only
async function removeStudentFromRoom(roomId, studentId, reason) {
    const response = await wardenFetch(
        `${ROOMS_API_BASE}/api/rooms/${encodeURIComponent(roomId)}/allocations/${encodeURIComponent(studentId)}`,
        {
            method: "DELETE",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                reason: reason
            })
        }
    );

    const result = await response.json();

    if (!response.ok || !result.success) {
        throw new Error(result.message || "Room removal failed.");
    }

    await Promise.all([
        fetchStudentsFromBackend(),
        fetchRegistrationsFromBackend(),
        fetchRoomsFromBackend(),
        fetchWaitingStudentsFromBackend()
    ]);

    return result;
}


// 3. Transfer student to another room
async function transferStudentToRoom(student, newRoomNo) {
    const studentId = student.admissionNo || student.roll;

    const response = await wardenFetch(
        `${ROOMS_API_BASE}/api/rooms/transfer`,
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                student_id: studentId,
                new_room_no: newRoomNo
            })
        }
    );

    const result = await response.json();

    if (!response.ok || !result.success) {
        throw new Error(result.message || "Room transfer failed.");
    }

    await Promise.all([
        fetchStudentsFromBackend(),
        fetchRegistrationsFromBackend(),
        fetchRoomsFromBackend(),
        fetchWaitingStudentsFromBackend()
    ]);

    return result;
}


// Permanently vacate student from hostel



// ============================================================
// INITIAL BACKGROUND LOAD
// ============================================================

fetchRoomsFromBackend();
