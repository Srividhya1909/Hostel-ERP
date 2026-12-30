const adminGrievanceApi = (window.location.port === "3000") ? "" : "http://localhost:3000";
let adminGrievanceRows = [];
let adminGrievanceStudents = [];
let adminGrievanceRooms = [];
let adminGrievanceBlocks = [];
let activeGrievanceFilter = "student";
initAdminShell("grievances", { showSearch: false });

function getGrievanceCategory(grievance) {
  const grievanceId = String(grievance.grievance_id || "").trim().toUpperCase();
  if (grievanceId.startsWith("WGR-")) return "warden";
  if (grievanceId.startsWith("GRV-")) return "student";
  return "unclassified";
}

function escapeGrievanceHtml(value) {
  return String(value || "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function getGrievanceBlockFloor(grievance) {
  if (getGrievanceCategory(grievance) !== "student") {
    return `${grievance.block || "—"} / ${grievance.floor || "—"}`;
  }

  const submittedById = String(grievance.submitted_by_id || "").trim().toLowerCase();
  const student = adminGrievanceStudents.find(item =>
    [item.roll_no, item.admission_no].some(identifier =>
      String(identifier || "").trim().toLowerCase() === submittedById
    )
  );
  const roomNumber = student?.room_no || grievance.room_no;
  const room = adminGrievanceRooms.find(item =>
    String(item.room_id || "").trim().toLowerCase() ===
    String(roomNumber || "").trim().toLowerCase()
  );
  const blockIdentifier = room?.block || grievance.block;
  const block = adminGrievanceBlocks.find(item => {
    const identifiers = [item.identifier, item.block_id, item.name]
      .map(value => String(value || "").trim().toLowerCase());
    return identifiers.includes(String(blockIdentifier || "").trim().toLowerCase());
  });
  const blockLabel = block?.name || block?.identifier || blockIdentifier || "—";
  const floor = room?.floor || grievance.floor || "—";

  return `${blockLabel} / ${floor}`;
}

function updateGrievanceFilterButtons() {
  const unclassifiedCount = adminGrievanceRows.filter(
    grievance => getGrievanceCategory(grievance) === "unclassified"
  ).length;
  const unclassifiedButton = document.querySelector('[data-filter="unclassified"]');
  if (unclassifiedButton) {
    unclassifiedButton.hidden = unclassifiedCount === 0;
  }

  document.querySelectorAll(".grievance-filter").forEach(button => {
    const active = button.dataset.filter === activeGrievanceFilter;
    button.classList.toggle("btn-primary", active);
    button.classList.toggle("btn-small", !active);
    button.setAttribute("aria-pressed", String(active));
  });
}

async function adminGrievanceRequest(url, options = {}) {
  const headers = {
    "x-admin-id": localStorage.getItem("hostelERP_adminSession") || "",
    ...(options.headers || {})
  };
  const response = await fetch(url, { ...options, headers });
  const body = await response.json();
  if (!response.ok || !body.success) throw new Error(body.message || "The request could not be completed.");
  return body;
}
function formatAdminGrievanceDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleString("en-IN", {
      day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit"
    });
}

function renderAdminGrievances() {
  const tbody = document.getElementById("grievanceRows");
  const message = document.getElementById("grievanceMessage");
  updateGrievanceFilterButtons();
  const grievances = adminGrievanceRows.filter(
    grievance => getGrievanceCategory(grievance) === activeGrievanceFilter
  );
  const categoryLabel = activeGrievanceFilter === "warden"
    ? "Warden"
    : activeGrievanceFilter === "unclassified"
      ? "Unclassified"
      : "Student";

  if (!grievances.length) {
    tbody.innerHTML = "";
    message.textContent = activeGrievanceFilter === "unclassified"
      ? "No unclassified grievances were found."
      : `No ${categoryLabel.toLowerCase()} grievances have been submitted.`;
    return;
  }
  message.textContent = `${grievances.length} ${categoryLabel.toLowerCase()} grievance${grievances.length === 1 ? "" : "s"}.`;
  tbody.innerHTML = grievances.map(grievance => {
    const resolved = String(grievance.status || "").trim().toLowerCase() === "resolved";
    return `
      <tr>
        <td>${escapeGrievanceHtml(grievance.grievance_id)}</td>
        <td>${escapeGrievanceHtml(grievance.room_no)}</td>
        <td>${escapeGrievanceHtml(getGrievanceBlockFloor(grievance))}</td>
        <td>${escapeGrievanceHtml(grievance.amenity)}</td>
        <td>${escapeGrievanceHtml(grievance.issue_category)}</td>
        <td style="white-space:normal;min-width:220px;">${escapeGrievanceHtml(grievance.description)}</td>
        <td>${escapeGrievanceHtml(grievance.severity)}</td>
        <td>${escapeGrievanceHtml(grievance.submitted_by_name)} (${escapeGrievanceHtml(grievance.submitted_by_id)})</td>
        <td>${escapeGrievanceHtml(formatAdminGrievanceDate(grievance.submitted_at))}</td>
        <td><select class="grievance-status" data-grievance-id="${escapeGrievanceHtml(grievance.grievance_id)}" aria-label="Status for ${escapeGrievanceHtml(grievance.grievance_id)}" ${resolved ? "disabled" : ""}>
          ${["Pending", "In Progress", "Resolved"].map(status => `<option ${String(grievance.status).toLowerCase() === status.toLowerCase() ? "selected" : ""}>${status}</option>`).join("")}
        </select></td>
        <td><button class="btn-small save-grievance-status" type="button" data-grievance-id="${escapeGrievanceHtml(grievance.grievance_id)}" ${resolved ? "hidden disabled" : ""}>Save</button></td>
      </tr>`;
  }).join("");
  tbody.querySelectorAll(".save-grievance-status").forEach(button => {
    button.addEventListener("click", () => saveGrievanceStatus(button.dataset.grievanceId, button));
  });
}

async function loadAdminGrievances() {
  const message = document.getElementById("grievanceMessage");
  message.textContent = "Loading grievances...";
  try {
    const body = await adminGrievanceRequest(`${adminGrievanceApi}/api/admin-management/grievances`);
    adminGrievanceRows = body.grievances || [];

    const [studentsResult, roomsResult] = await Promise.allSettled([
      adminGrievanceRequest(`${adminGrievanceApi}/api/students`),
      adminGrievanceRequest(`${adminGrievanceApi}/api/rooms`)
    ]);

    adminGrievanceStudents = studentsResult.status === "fulfilled"
      ? studentsResult.value.students || []
      : [];
    adminGrievanceRooms = roomsResult.status === "fulfilled"
      ? roomsResult.value.rooms || []
      : [];
    adminGrievanceBlocks = roomsResult.status === "fulfilled"
      ? roomsResult.value.blocks || []
      : [];

    renderAdminGrievances();

    const lookupErrors = [studentsResult, roomsResult]
      .filter(result => result.status === "rejected")
      .map(result => result.reason?.message || "A student or room lookup failed.");
    if (lookupErrors.length) {
      showToast("error", "Block / Floor lookup incomplete", lookupErrors.join(" "));
    }
  } catch (error) {
    message.textContent = error.message;
    showToast("error", "Could not load grievances", error.message);
  }
}

async function saveGrievanceStatus(grievanceId, button) {
  const index = adminGrievanceRows.findIndex(
    grievance => String(grievance.grievance_id) === String(grievanceId)
  );
  const grievance = adminGrievanceRows[index];
  if (!grievance || index === -1 || String(grievance.status || "").trim().toLowerCase() === "resolved") return;
  const select = [...document.querySelectorAll(".grievance-status")].find(
    item => item.dataset.grievanceId === grievanceId
  );
  if (!select) return;
  button.disabled = true;
  try {
    const body = await adminGrievanceRequest(`${adminGrievanceApi}/api/admin-management/grievances/${encodeURIComponent(grievance.grievance_id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: select.value })
    });
    adminGrievanceRows[index] = body.grievance;
    showToast("success", "Status updated", `${grievance.grievance_id}: ${body.grievance.status}`);
    renderAdminGrievances();
  } catch (error) {
    showToast("error", "Status update failed", error.message);
    button.disabled = false;
  }
}

document.querySelectorAll(".grievance-filter").forEach(button => {
  button.addEventListener("click", () => {
    activeGrievanceFilter = button.dataset.filter;
    renderAdminGrievances();
  });
});

document.getElementById("refreshGrievances").addEventListener("click", loadAdminGrievances);
loadAdminGrievances();
