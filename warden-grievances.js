
const grievanceApi = (window.location.port === "3000") ? "" : "http://localhost:3000";

const grievanceRooms = new Map();

initShell("grievances", { showSearch: false });

// ============================================================
// CATEGORY AND RELATED ITEM OPTIONS
// ============================================================

const grievanceItems = {
  Electricity: ["Fan", "Light", "Bulb", "Switch", "Wiring"],
  Plumbing: ["Tap", "Pipe", "Shower", "Washbasin", "Flush"],
  Furniture: ["Bed", "Chair", "Table", "Cupboard"],
  Cleaning: ["Dustbin", "Mop", "Broom"],
  Internet: ["Wi-Fi Router", "Network Connection"]
};

const categorySelect = document.getElementById("issueCategory");
const amenitySelect = document.getElementById("amenity");
const otherAmenityField = document.getElementById("otherAmenityField");
const otherAmenityInput = document.getElementById("otherAmenity");

// ============================================================
// CATEGORY CHANGE
// ============================================================

categorySelect.addEventListener("change", () => {

  const selectedCategory = categorySelect.value;

  amenitySelect.innerHTML = `<option value="">Select related item</option>`;

  otherAmenityField.style.display = "none";
  otherAmenityInput.value = "";
  otherAmenityInput.required = false;

  if (!selectedCategory || !grievanceItems[selectedCategory]) {
    amenitySelect.disabled = true;
    return;
  }

  grievanceItems[selectedCategory].forEach(item => {
    const option = document.createElement("option");
    option.value = item;
    option.textContent = item;
    amenitySelect.appendChild(option);
  });

  // Add Other at the bottom
  const otherOption = document.createElement("option");
  otherOption.value = "Other";
  otherOption.textContent = "Other";
  amenitySelect.appendChild(otherOption);

  amenitySelect.disabled = false;
});

// ============================================================
// OTHER ITEM CHANGE
// ============================================================

amenitySelect.addEventListener("change", () => {

  if (amenitySelect.value === "Other") {
    otherAmenityField.style.display = "flex";
    otherAmenityInput.required = true;
    otherAmenityInput.focus();
  } else {
    otherAmenityField.style.display = "none";
    otherAmenityInput.value = "";
    otherAmenityInput.required = false;
  }

});

// ============================================================
// API REQUEST
// ============================================================

async function grievanceRequest(url, options) {
  const response = await fetch(url, options);
  const body = await response.json();

  if (!response.ok || !body.success) {
    throw new Error(body.message || "The request could not be completed.");
  }

  return body;
}

// ============================================================
// DEFAULT INSPECTION DATE
// ============================================================

const inspectionDate = new Date();

inspectionDate.setMinutes(
  inspectionDate.getMinutes() - inspectionDate.getTimezoneOffset()
);

const inspectionDateInput = document.getElementById("inspectionDate");

inspectionDateInput.value = inspectionDate.toISOString().slice(0, 10);

// ============================================================
// LOAD ROOMS
// ============================================================

async function populateGrievanceRooms() {

  const body = await grievanceRequest(`${grievanceApi}/api/rooms`);

  const roomSelect = document.getElementById("roomNo");

  roomSelect.innerHTML = `<option value="">Select a room</option>`;

  (body.rooms || []).forEach(room => {

    const id = String(room.room_id || "");

    grievanceRooms.set(id, room);

    const option = document.createElement("option");

    option.value = id;

    option.textContent = `${id} — Block ${room.block}, Floor ${room.floor}`;

    roomSelect.appendChild(option);

  });

  if (!body.rooms || body.rooms.length === 0) {
    throw new Error("No hostel rooms are available.");
  }
}

// ============================================================
// ROOM SELECTION
// ============================================================

document.getElementById("roomNo").addEventListener("change", event => {

  const room = grievanceRooms.get(event.target.value);

  document.getElementById("block").value = room ? room.block || "" : "";

  document.getElementById("floor").value = room ? room.floor || "" : "";

});

// ============================================================
// FORM SUBMISSION
// ============================================================

document.getElementById("grievanceForm").addEventListener("submit", async event => {

  event.preventDefault();

  const form = event.currentTarget;

  if (!form.reportValidity()) return;

  const submitButton = document.getElementById("submitGrievance");

  submitButton.disabled = true;

  try {

    // Use typed item if Other is selected
    const selectedAmenity = amenitySelect.value;

    const finalAmenity = selectedAmenity === "Other"
      ? otherAmenityInput.value.trim()
      : selectedAmenity;

    if (!finalAmenity) {
      throw new Error("Please specify the related item.");
    }

    const result = await grievanceRequest(`${grievanceApi}/api/warden/grievances`, {

      method: "POST",

      headers: {
        "Content-Type": "application/json"
      },

      body: JSON.stringify({

        room_no: document.getElementById("roomNo").value,

        block: document.getElementById("block").value,

        floor: document.getElementById("floor").value,

        amenity: finalAmenity,

        issue_category: categorySelect.value,

        description: document.getElementById("description").value,

        severity: document.getElementById("severity").value,

        inspection_date: document.getElementById("inspectionDate").value,

        submitted_by_name: WARDEN.name,

        submitted_by_id: WARDEN.empId

      })

    });

    showToast("success", "Grievance submitted", result.message);

    form.reset();

    document.getElementById("block").value = "";

    document.getElementById("floor").value = "";

    inspectionDateInput.value = inspectionDate.toISOString().slice(0, 10);

    // Reset related item dropdown
    amenitySelect.innerHTML = `<option value="">Select a category first</option>`;

    amenitySelect.disabled = true;

    // Hide and clear Other input
    otherAmenityField.style.display = "none";

    otherAmenityInput.value = "";

    otherAmenityInput.required = false;

  } catch (error) {

    showToast("error", "Submission failed", error.message);

  } finally {

    submitButton.disabled = false;

  }

});

// ============================================================
// INITIALIZE ROOM LIST
// ============================================================

populateGrievanceRooms().catch(error => {

  document.getElementById("roomNo").innerHTML =
    `<option value="">Unable to load rooms</option>`;

  document.getElementById("roomNo").disabled = true;

  document.getElementById("submitGrievance").disabled = true;

  showToast("error", "Rooms unavailable", error.message);

});
