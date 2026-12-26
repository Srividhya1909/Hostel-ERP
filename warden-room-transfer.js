const roomTransferApi = (window.location.port === "3000") ? "" : "http://localhost:3000";
let roomTransferMatches = [];
let selectedTransferStudent = null;
let transferRooms = [];
let transferRoomsReady = false;
let searchTimer = null;
let searchSequence = 0;

initShell("transfer", { showSearch: false });

function expectedTransferBlock(gender) {
  const normalizedGender = String(gender || "").trim().toLowerCase();
  if (normalizedGender === "male") return "A";
  if (normalizedGender === "female") return "B";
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
  transferRoomsReady = true;
}

function renderTransferRoomOptions() {
  const select = document.getElementById("newRoom");
  const currentRoom = String(selectedTransferStudent.room_no || "").trim().toUpperCase();
  const allowedBlock = expectedTransferBlock(selectedTransferStudent.gender);
  const eligible = transferRooms.filter(room =>
    String(room.room_id || "").trim().toUpperCase().startsWith(allowedBlock) &&
    !room.maintenance &&
    String(room.status || "").toLowerCase() !== "maintenance" &&
    Number(room.available) > 0 &&
    String(room.room_id || "").toUpperCase() !== currentRoom
  );
  select.innerHTML = `<option value="">Select an available room</option>` + eligible.map(room =>
    `<option value="${transferEscape(room.room_id)}">${transferEscape(room.room_id)} — ${room.available} bed${Number(room.available) === 1 ? "" : "s"} available</option>`
  ).join("");
  select.disabled = eligible.length === 0;
  document.getElementById("transferButton").disabled = true;
  if (eligible.length === 0) {
    showToast("warning", "No available rooms", "There are no eligible rooms with free capacity.");
  }
}

function renderTransferStudent(student) {
  selectedTransferStudent = student;
  document.getElementById("transferPanel").style.display = "block";
  document.getElementById("studentName").textContent = student.full_name || "—";
  document.getElementById("admissionNo").textContent = student.admission_no || "—";
  document.getElementById("rollNo").textContent = student.roll_no || "—";
  document.getElementById("currentRoom").textContent = student.room_no || "—";
  document.getElementById("confirmCurrentRoom").textContent = student.room_no || "—";
  document.getElementById("confirmNewRoom").textContent = "Select a room";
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
        String(room.room_id || "").trim().toUpperCase() === String(student.room_no || "").trim().toUpperCase() &&
        String(room.room_id || "").trim().toUpperCase().startsWith(expectedTransferBlock(student.gender))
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

document.getElementById("newRoom").addEventListener("change", event => {
  document.getElementById("confirmNewRoom").textContent = event.target.value || "Select a room";
  document.getElementById("transferButton").disabled = !event.target.value;
});

document.getElementById("transferButton").addEventListener("click", async () => {
  if (!selectedTransferStudent || !document.getElementById("newRoom").value) return;
  const newRoom = document.getElementById("newRoom").value;
  const studentName = selectedTransferStudent.full_name || "this student";
  const currentRoom = selectedTransferStudent.room_no;
  if (!window.confirm(`Transfer ${studentName} from Room ${currentRoom} to Room ${newRoom}?`)) return;

  const button = document.getElementById("transferButton");
  button.disabled = true;
  try {
    const identifier = selectedTransferStudent.admission_no || selectedTransferStudent.roll_no;
    const result = await transferJson(`${roomTransferApi}/api/rooms/transfer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ student_id: identifier, new_room_no: newRoom, approved_by: WARDEN.empId })
    });
    showToast("success", "Room transfer complete", "The student's room allocation was updated successfully.");
    selectedTransferStudent.room_no = result.newRoom;
    await loadTransferRooms();
    renderTransferStudent(selectedTransferStudent);
  } catch (error) {
    showToast("error", "Room transfer failed", error.message);
    button.disabled = false;
  }
});

loadTransferRooms().catch(error => {
  document.getElementById("newRoom").innerHTML = `<option value="">Unable to load rooms</option>`;
  document.getElementById("newRoom").disabled = true;
  showToast("error", "Rooms unavailable", error.message);
});
