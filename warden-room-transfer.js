const roomTransferApi = (window.location.port === "3000") ? "" : "http://localhost:3000";
let roomTransferMatches = [];
let selectedTransferStudent = null;
let transferRooms = [];
let transferBlocks = [];
let transferRoomsReady = false;
let searchTimer = null;
let searchSequence = 0;

initShell("transfer", { showSearch: false });

function expectedTransferBlock(gender) {
  const normalizedGender = String(gender || "").trim().toLowerCase();
  if (normalizedGender === "male") return "Boys Hostel";
  if (normalizedGender === "female") return "Girls Hostel";
  return "";
}

const transferGenderLabel = String(WARDEN.department || "").trim().toLowerCase() === "girls hostel"
  ? "Girls"
  : String(WARDEN.department || "").trim().toLowerCase() === "boys hostel"
    ? "Boys"
    : "";
if (transferGenderLabel) {
  document.getElementById("transferBreadcrumb").textContent = `${transferGenderLabel} Room Transfer`;
  document.getElementById("transferTitle").textContent = `${transferGenderLabel} Room Transfer`;
}

async function transferJson(url, options) {
  const response = await wardenFetch(url, options);
  const body = await response.json();
  if (!response.ok || !body.success) throw new Error(body.message || "The request could not be completed.");
  return body;
}

function transferEscape(value) {
  return String(value || "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

async function loadTransferRooms() {
  const response = await wardenFetch(`${roomTransferApi}/api/rooms`);
  const body = await response.json();
  if (!response.ok || !body.success) throw new Error(body.message || "The request could not be completed.");
  transferRooms = body.rooms || [];
  transferBlocks = body.blocks || [];
  transferRoomsReady = true;
}

function resetTransferSelect(select, placeholder) {
  select.innerHTML = `<option value="">${placeholder}</option>`;
  select.disabled = true;
}

function transferRoomsForStudent() {
  const currentRoom = String(selectedTransferStudent?.room_no || "").trim().toUpperCase();
  const allowedBlock = expectedTransferBlock(selectedTransferStudent?.gender);
  return transferRooms.filter(room =>
    String(room.hostel_type || "").trim().toLowerCase() === allowedBlock.toLowerCase() &&
    String(room.room_id || "").trim().toUpperCase() !== currentRoom
  );
}

function transferRoomIsSelectable(room) {
  return !room.maintenance &&
    String(room.status || "").toLowerCase() !== "maintenance" &&
    String(room.status || "").toLowerCase() !== "full" &&
    Number(room.available) > 0;
}

function renderTransferRoomOptions() {
  const blockSelect = document.getElementById("newBlock");
  const floorSelect = document.getElementById("newFloor");
  const roomSelect = document.getElementById("newRoom");
  const bedSelect = document.getElementById("newBed");
  const rooms = transferRoomsForStudent();
  const blockIdentifiers = [...new Set(rooms
    .map(room => String(room.block || ""))
    .filter(Boolean)
  )].sort();

  resetTransferSelect(blockSelect, "Select Block");
  resetTransferSelect(floorSelect, "Select Floor");
  resetTransferSelect(roomSelect, "Select Room");
  resetTransferSelect(bedSelect, "Select Bed");

  blockSelect.innerHTML += blockIdentifiers.map(identifier => {
    const block = transferBlocks.find(item =>
      String(item.identifier || item.block_id || "").toUpperCase() === identifier.toUpperCase()
    );
    const label = block?.name || block?.identifier || identifier;
    return `<option value="${transferEscape(identifier)}">${transferEscape(label)}</option>`;
  }).join("");
  blockSelect.disabled = blockIdentifiers.length === 0;
  document.getElementById("transferButton").disabled = true;
  document.getElementById("confirmNewRoom").textContent = "Select a room";
  document.getElementById("confirmNewBed").textContent = "Select a bed";
  if (!rooms.some(transferRoomIsSelectable) && selectedTransferStudent) {
    showToast("warning", "No available rooms", "There are no eligible rooms with free capacity.");
  }
}

function renderTransferStudent(student) {
  selectedTransferStudent = student;
  document.getElementById("transferPanel").style.display = "block";
  document.getElementById("studentName").textContent = student.full_name || "—";
  document.getElementById("rollNo").textContent = student.roll_no || "—";
  document.getElementById("currentRoom").textContent = student.room_no || "—";
  document.getElementById("confirmCurrentRoom").textContent = student.room_no || "—";
  document.getElementById("confirmNewRoom").textContent = "Select a room";
  document.getElementById("confirmNewBed").textContent = "Select a bed";
  renderTransferRoomOptions();
}

async function searchTransferStudents(query, sequence) {
  const message = document.getElementById("searchMessage");
  const results = document.getElementById("studentResults");
  try {
    if (!transferRoomsReady) await loadTransferRooms();
    const body = await transferJson(`${roomTransferApi}/api/students/warden-list?q=${encodeURIComponent(query)}`);
    if (sequence !== searchSequence) return;
    roomTransferMatches = (body.students || []).filter(student =>
      String(student.status || "").toLowerCase() === "approved" &&
      String(student.room_no || "").trim() !== "" &&
      String(student.room_no || "").trim().toLowerCase() !== "not allocated" &&
      expectedTransferBlock(student.gender) &&
      transferRooms.some(room =>
        String(room.room_id || "").trim().toUpperCase() ===
        String(student.room_no || "").trim().toUpperCase()
      )
    );
    results.innerHTML = roomTransferMatches.map((student, index) => `
      <button class="mini-list-item student-result" type="button" data-student-index="${index}">
        <span class="mini-avatar">${transferEscape((student.full_name || "?").slice(0, 1).toUpperCase())}</span>
        <span class="mini-info"><h4>${transferEscape(student.full_name)}</h4><p>Admission: ${transferEscape(student.admission_no || "—")} · Roll: ${transferEscape(student.roll_no || "—")} · Room: ${transferEscape(student.room_no)}</p></span>
      </button>`).join("");
    message.textContent = roomTransferMatches.length
      ? `${roomTransferMatches.length} allocated student${roomTransferMatches.length === 1 ? "" : "s"} found.`
      : "No approved student with a current room allocation matched this search.";
    results.querySelectorAll("[data-student-index]").forEach(button => {
      button.addEventListener("click", () => renderTransferStudent(roomTransferMatches[Number(button.dataset.studentIndex)]));
    });
  } catch (error) {
    if (sequence !== searchSequence) return;
    results.replaceChildren();
    message.textContent = error.message;
    showToast("error", "Student search failed", error.message);
  }
}

document.getElementById("studentSearch").addEventListener("input", event => {
  clearTimeout(searchTimer);
  const query = event.target.value.trim();
  const sequence = ++searchSequence;
  selectedTransferStudent = null;
  document.getElementById("transferPanel").style.display = "none";
  document.getElementById("studentResults").replaceChildren();
  if (query.length < 2) {
    document.getElementById("searchMessage").textContent = "Enter at least 2 characters to search by name, admission number, or roll number.";
    return;
  }
  document.getElementById("searchMessage").textContent = "Searching...";
  searchTimer = setTimeout(() => searchTransferStudents(query, sequence), 250);
});

document.getElementById("newBlock").addEventListener("change", event => {
  const floorSelect = document.getElementById("newFloor");
  resetTransferSelect(floorSelect, "Select Floor");
  resetTransferSelect(document.getElementById("newRoom"), "Select Room");
  resetTransferSelect(document.getElementById("newBed"), "Select Bed");
  document.getElementById("confirmNewRoom").textContent = "Select a room";
  document.getElementById("confirmNewBed").textContent = "Select a bed";
  document.getElementById("transferButton").disabled = true;
  if (!event.target.value) return;

  const floors = [...new Set(transferRoomsForStudent()
    .filter(room => String(room.block) === event.target.value)
    .map(room => String(room.floor))
  )].sort((a, b) => Number(a) - Number(b));
  floorSelect.innerHTML += floors.map(floor =>
    `<option value="${transferEscape(floor)}">Floor ${transferEscape(floor)}</option>`
  ).join("");
  floorSelect.disabled = floors.length === 0;
});

document.getElementById("newFloor").addEventListener("change", event => {
  const roomSelect = document.getElementById("newRoom");
  resetTransferSelect(roomSelect, "Select Room");
  resetTransferSelect(document.getElementById("newBed"), "Select Bed");
  document.getElementById("confirmNewRoom").textContent = "Select a room";
  document.getElementById("confirmNewBed").textContent = "Select a bed";
  document.getElementById("transferButton").disabled = true;
  if (!event.target.value) return;

  const rooms = transferRoomsForStudent().filter(room =>
    String(room.block) === document.getElementById("newBlock").value &&
    String(room.floor) === event.target.value
  );
  roomSelect.innerHTML += rooms.map(room => {
    const selectable = transferRoomIsSelectable(room);
    const availability = Number(room.available) || 0;
    const status = room.maintenance || String(room.status || "").toLowerCase() === "maintenance"
      ? " (Maintenance)"
      : !selectable
        ? " (Full)"
        : "";
    return `<option value="${transferEscape(room.room_id)}" ${selectable ? "" : "disabled"}>${transferEscape(room.room_id)} — ${availability} bed${availability === 1 ? "" : "s"} available${status}</option>`;
  }).join("");
  roomSelect.disabled = rooms.length === 0;
});

document.getElementById("newRoom").addEventListener("change", event => {
  const bedSelect = document.getElementById("newBed");
  resetTransferSelect(bedSelect, "Select Bed");
  document.getElementById("confirmNewRoom").textContent = event.target.value || "Select a room";
  document.getElementById("confirmNewBed").textContent = "Select a bed";
  document.getElementById("transferButton").disabled = true;
  if (!event.target.value) return;

  const room = transferRooms.find(item =>
    String(item.room_id || "").toUpperCase() === event.target.value.toUpperCase()
  );
  if (!room) return;
  const capacity = Number(room.capacity) || 4;
  const occupiedBeds = (room.occupants || [])
    .map(occupant => Number(occupant.bed))
    .filter(bed => Number.isInteger(bed) && bed >= 1 && bed <= capacity);
  const availableBeds = Array.from({ length: capacity }, (_, index) => index + 1)
    .filter(bed => !occupiedBeds.includes(bed));
  bedSelect.innerHTML += availableBeds.map(bed =>
    `<option value="${bed}">Bed ${bed}</option>`
  ).join("");
  bedSelect.disabled = availableBeds.length === 0;
});

document.getElementById("newBed").addEventListener("change", event => {
  document.getElementById("confirmNewBed").textContent =
    event.target.value ? `Bed ${event.target.value}` : "Select a bed";
  document.getElementById("transferButton").disabled =
    !document.getElementById("newRoom").value || !event.target.value;
});

document.getElementById("transferButton").addEventListener("click", async () => {
  if (
    !selectedTransferStudent ||
    !document.getElementById("newRoom").value ||
    !document.getElementById("newBed").value
  ) return;
  const newRoom = document.getElementById("newRoom").value;
  const newBed = document.getElementById("newBed").value;
  const studentName = selectedTransferStudent.full_name || "this student";
  const currentRoom = selectedTransferStudent.room_no;
  if (!window.confirm(`Transfer ${studentName} from Room ${currentRoom} to Room ${newRoom}, Bed ${newBed}?`)) return;

  const button = document.getElementById("transferButton");
  button.disabled = true;
  try {
    const identifier = selectedTransferStudent.admission_no || selectedTransferStudent.roll_no;
    const result = await transferJson(`${roomTransferApi}/api/rooms/transfer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        student_id: identifier,
        new_room_no: newRoom,
        new_bed: newBed,
        approved_by: WARDEN.empId
      })
    });
    showToast("success", "Room transfer complete", "The student's room allocation was updated successfully.");
    selectedTransferStudent.room_no = result.newRoom;
    selectedTransferStudent.bed = result.newBed || newBed;
    await loadTransferRooms();
    renderTransferStudent(selectedTransferStudent);
  } catch (error) {
    showToast("error", "Room transfer failed", error.message);
    button.disabled = false;
  }
});

loadTransferRooms().catch(error => {
  document.getElementById("newBlock").innerHTML = `<option value="">Unable to load rooms</option>`;
  document.getElementById("newBlock").disabled = true;
  resetTransferSelect(document.getElementById("newFloor"), "Select Floor");
  resetTransferSelect(document.getElementById("newRoom"), "Select Room");
  resetTransferSelect(document.getElementById("newBed"), "Select Bed");
  showToast("error", "Rooms unavailable", error.message);
});
