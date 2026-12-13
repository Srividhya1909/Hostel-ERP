const adminGrievanceApi = (window.location.port === "3000") ? "" : "http://localhost:3000";
let adminGrievanceRows = [];
initAdminShell("grievances", { showSearch: false });

function escapeGrievanceHtml(value) {
  return String(value || "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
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

function renderAdminGrievances() {
  const tbody = document.getElementById("grievanceRows");
  const message = document.getElementById("grievanceMessage");
  if (!adminGrievanceRows.length) {
    tbody.innerHTML = "";
    message.textContent = "No room grievances have been submitted.";
    return;
  }
  message.textContent = `${adminGrievanceRows.length} grievance${adminGrievanceRows.length === 1 ? "" : "s"}.`;
  tbody.innerHTML = adminGrievanceRows.map((grievance, index) => `
    <tr>
      <td>${escapeGrievanceHtml(grievance.grievance_id)}</td>
      <td>${escapeGrievanceHtml(grievance.room_no)}</td>
      <td>${escapeGrievanceHtml(grievance.block)} / ${escapeGrievanceHtml(grievance.floor)}</td>
      <td>${escapeGrievanceHtml(grievance.amenity)}</td>
      <td>${escapeGrievanceHtml(grievance.issue_category)}</td>
      <td style="white-space:normal;min-width:220px;">${escapeGrievanceHtml(grievance.description)}</td>
      <td>${escapeGrievanceHtml(grievance.severity)}</td>
      <td>${escapeGrievanceHtml(grievance.inspection_date)}</td>
      <td>${escapeGrievanceHtml(grievance.submitted_by_name)} (${escapeGrievanceHtml(grievance.submitted_by_id)})</td>
      <td>${escapeGrievanceHtml(grievance.submitted_at)}</td>
      <td><select class="grievance-status" data-grievance-index="${index}" aria-label="Status for ${escapeGrievanceHtml(grievance.grievance_id)}">
        ${["Pending", "In Progress", "Resolved"].map(status => `<option ${String(grievance.status).toLowerCase() === status.toLowerCase() ? "selected" : ""}>${status}</option>`).join("")}
      </select></td>
      <td><button class="btn-small save-grievance-status" type="button" data-grievance-index="${index}">Save</button></td>
    </tr>`).join("");
  tbody.querySelectorAll(".save-grievance-status").forEach(button => {
    button.addEventListener("click", () => saveGrievanceStatus(Number(button.dataset.grievanceIndex), button));
  });
}

async function loadAdminGrievances() {
  const message = document.getElementById("grievanceMessage");
  message.textContent = "Loading grievances...";
  try {
    const body = await adminGrievanceRequest(`${adminGrievanceApi}/api/admin-management/grievances`);
    adminGrievanceRows = body.grievances || [];
    renderAdminGrievances();
  } catch (error) {
    message.textContent = error.message;
    showToast("error", "Could not load grievances", error.message);
  }
}

async function saveGrievanceStatus(index, button) {
  const grievance = adminGrievanceRows[index];
  if (!grievance) return;
  const select = document.querySelector(`.grievance-status[data-grievance-index="${index}"]`);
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

document.getElementById("refreshGrievances").addEventListener("click", loadAdminGrievances);
loadAdminGrievances();
