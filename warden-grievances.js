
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

function getWardenAuthorizationHeaders() {
  const token = sessionStorage.getItem("wardenAuthToken");
  if (!token) {
    throw new Error("Your Warden session has expired. Sign in again.");
  }
  return { Authorization: `Bearer ${token}` };
}

function escapeGrievanceHtml(value) {
  return String(value || "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function formatGrievanceSubmittedAt(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
}

let grievanceHistoryLoading = false;

async function loadWardenGrievanceHistory() {
  if (grievanceHistoryLoading) return;
  grievanceHistoryLoading = true;

  const message = document.getElementById("wardenGrievanceHistoryMessage");
  const rows = document.getElementById("wardenGrievanceHistoryRows");

  try {
    const result = await grievanceRequest(
      `${grievanceApi}/api/warden/grievances`,
      { headers: getWardenAuthorizationHeaders() }
    );
    const grievances = result.grievances || [];

    message.textContent = grievances.length
      ? `${grievances.length} grievance${grievances.length === 1 ? "" : "s"} submitted.`
      : "You have not submitted any grievances.";
    rows.innerHTML = grievances.map(grievance => {
      const title = [
        String(grievance.issue_category || "").trim(),
        String(grievance.amenity || "").trim()
      ].filter(Boolean).join(" - ") || grievance.location_details || "Hostel issue";
      const status = String(grievance.status || "Pending").trim();
      const normalizedStatus = status.toLowerCase();
      const statusClass = normalizedStatus === "resolved"
        ? "badge-approved"
        : normalizedStatus === "in progress"
          ? "badge-hostel"
          : "badge-pending";

      return `
        <tr>
          <td>${escapeGrievanceHtml(grievance.grievance_id)}</td>
          <td>${escapeGrievanceHtml(title)}</td>
          <td class="grievance-history-description">${escapeGrievanceHtml(grievance.description)}</td>
          <td>${escapeGrievanceHtml(formatGrievanceSubmittedAt(grievance.submitted_at))}</td>
          <td><span class="badge ${statusClass}">${escapeGrievanceHtml(status)}</span></td>
          <td>${escapeGrievanceHtml(grievance.admin_response || grievance.response || "—")}</td>
        </tr>`;
    }).join("");
  } catch (error) {
    rows.innerHTML = "";
    message.textContent = error.message;
  } finally {
    grievanceHistoryLoading = false;
  }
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
  const body = await grievanceRequest(
    `${grievanceApi}/api/rooms`,
    {
      headers: getWardenAuthorizationHeaders()
    }
  );

  const roomSelect = document.getElementById("roomNo");

  roomSelect.innerHTML = `<option value="">Select a room</option>`;
  grievanceRooms.clear();

  const rooms = body.rooms || [];

  rooms.forEach(room => {
    const id = String(room.room_id || "").trim();

    if (!id) return;

    grievanceRooms.set(id, room);

    const option = document.createElement("option");
    option.value = id;
    option.textContent =
      `${id} — Block ${room.block}, Floor ${room.floor}`;

    roomSelect.appendChild(option);
  });

  if (grievanceRooms.size === 0) {
    throw new Error("No rooms are available for your Warden account.");
  }

  roomSelect.disabled = false;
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
        "Content-Type": "application/json",
        ...getWardenAuthorizationHeaders()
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
    await loadWardenGrievanceHistory();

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

document.getElementById("refreshGrievanceHistory").addEventListener(
  "click",
  loadWardenGrievanceHistory
);
loadWardenGrievanceHistory();
setInterval(loadWardenGrievanceHistory, 15000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) loadWardenGrievanceHistory();
});
