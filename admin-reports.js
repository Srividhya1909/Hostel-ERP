const REPORT_API = (() => {
  const { protocol, hostname, port } = window.location;
  if (protocol === "file:") return "http://localhost:3000";
  if (hostname === "localhost" || hostname === "127.0.0.1") {
    return port === "3000" ? "" : `http://${hostname}:3000`;
  }
  return "";
})();
let analyticsReport = null;

function reportHeaders() {
  return {
    "Content-Type": "application/json",
    "x-admin-id": localStorage.getItem("hostelERP_adminSession") || ""
  };
}

function reportDatePreset() {
  const preset = document.getElementById("reportPreset").value;
  const from = document.getElementById("reportFrom");
  const to = document.getElementById("reportTo");
  if (preset === "custom" || preset === "all") {
    if (preset === "all") {
      from.value = "";
      to.value = "";
    }
    from.disabled = preset !== "custom";
    to.disabled = preset !== "custom";
    return;
  }

  const end = new Date();
  let start = new Date(end);
  if (preset === "today") start = new Date(end);
  else if (preset === "7") start.setDate(end.getDate() - 6);
  else if (preset === "30") start.setDate(end.getDate() - 29);
  else if (preset === "180") start.setDate(end.getDate() - 179);
  else if (preset === "year") start = new Date(end.getFullYear(), 0, 1);

  const iso = date => date.toISOString().slice(0, 10);
  from.value = iso(start);
  to.value = iso(end);
  from.disabled = true;
  to.disabled = true;
}

function updateSecondaryFilter() {
  const category = document.getElementById("reportCategory").value;
  const label = document.getElementById("secondaryFilterLabel");
  const select = document.getElementById("reportSecondaryFilter");
  const options = {
    students: [
      ["all", "All Students"], ["active", "Active Students"], ["inactive", "Inactive Students"],
      ["allocated", "Students with Room Allocation"], ["unallocated", "Students without Room Allocation"]
    ],
    gatekeeper: [
      ["all", "All Activities"], ["outside", "Students Currently Outside"], ["returned", "Students Returned"],
      ["exit", "Exit Activities"], ["entry", "Entry Activities"]
    ],
    movements: [
      ["all", "All Movements"], ["outside", "Students Currently Outside"], ["returned", "Students Returned"],
      ["exit", "Exit Activities"], ["entry", "Entry Activities"]
    ],
    wardens: [
      ["all", "All Wardens"], ["active", "Active Wardens"], ["inactive", "Inactive Wardens"]
    ],
    "login-history": [
      ["all", "All Roles"], ["admin", "Admin Login History"]
    ]
  };
  const items = options[category] || [["all", "All Records"]];
  select.innerHTML = items.map(([value, text]) => `<option value="${value}">${text}</option>`).join("");
  label.style.display = category === "outpasses" || category === "leaves" || category === "summary" ? "none" : "flex";
}

function reportQuery(format = "json") {
  const params = new URLSearchParams();
  const category = document.getElementById("reportCategory").value;
  params.set("category", category);
  if (!document.getElementById("reportFrom").disabled && document.getElementById("reportFrom").value) {
    params.set("from", document.getElementById("reportFrom").value);
  } else if (document.getElementById("reportPreset").value !== "custom" && document.getElementById("reportPreset").value !== "all") {
    if (document.getElementById("reportFrom").value) params.set("from", document.getElementById("reportFrom").value);
  }
  if (!document.getElementById("reportTo").disabled && document.getElementById("reportTo").value) {
    params.set("to", document.getElementById("reportTo").value);
  } else if (document.getElementById("reportPreset").value !== "custom" && document.getElementById("reportPreset").value !== "all") {
    if (document.getElementById("reportTo").value) params.set("to", document.getElementById("reportTo").value);
  }
  params.set("status", document.getElementById("reportStatus").value);

  const secondary = document.getElementById("reportSecondaryFilter").value;
  if (category === "students") params.set("student_filter", secondary);
  if (category === "gatekeeper" || category === "movements") params.set("activity_filter", secondary);
  if (category === "wardens") params.set("warden_filter", secondary);
  if (category === "login-history") params.set("role_filter", secondary);
  return params.toString();
}

async function generateAnalyticsReport() {
  try {
    showLoader();
    const response = await fetch(`${REPORT_API}/api/admin-management/reports/data?${reportQuery()}`, { headers: reportHeaders() });
    const body = await response.json();
    if (!response.ok || !body.success) throw new Error(body.message || "Unable to generate report.");
    analyticsReport = body.report;
    renderAnalyticsReport();
  } catch (error) {
    if (typeof showToast === "function") showToast("error", "Report generation failed", error.message);
  } finally {
    hideLoader();
  }
}

function escapeAnalytics(value) {
  return String(value === undefined || value === null ? "" : value)
    .replace(/[&<>'"]/g, match => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[match]));
}

function renderAnalyticsReport() {
  if (!analyticsReport) return;
  document.getElementById("analyticsReportTitle").textContent = analyticsReport.title;
  document.getElementById("analyticsReportCount").textContent =
    `${analyticsReport.rows.length} record${analyticsReport.rows.length === 1 ? "" : "s"}`;
  const columns = analyticsReport.columns || [];
  document.getElementById("analyticsHead").innerHTML =
    `<tr>${columns.map(column => `<th>${escapeAnalytics(column)}</th>`).join("")}</tr>`;
  document.getElementById("analyticsBody").innerHTML = analyticsReport.rows.length
    ? analyticsReport.rows.map(row =>
      `<tr>${columns.map(column => `<td>${escapeAnalytics(row[column] ?? "—")}</td>`).join("")}</tr>`
    ).join("")
    : `<tr><td colspan="${Math.max(columns.length, 1)}"><div class="empty-state"><i class="fa-regular fa-file"></i>No records match this report.</div></td></tr>`;
}

function csvValue(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function exportAnalyticsCsv() {
  if (!analyticsReport || !analyticsReport.rows.length) {
    if (typeof showToast === "function") showToast("warning", "Nothing to export", "Generate a report with at least one row.");
    return;
  }
  const columns = analyticsReport.columns;
  const csv = [columns.map(csvValue).join(",")]
    .concat(analyticsReport.rows.map(row => columns.map(column => csvValue(row[column])).join(",")))
    .join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `hostelerp-${analyticsReport.category}-report-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

async function downloadAnalyticsPdf() {
  try {
    showLoader();
    const response = await fetch(`${REPORT_API}/api/admin-management/reports/pdf?${reportQuery()}`, { headers: reportHeaders() });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.message || "Unable to generate PDF.");
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `hostelerp-${document.getElementById("reportCategory").value}-report.pdf`;
    link.click();
    URL.revokeObjectURL(url);
  } catch (error) {
    if (typeof showToast === "function") showToast("error", "PDF download failed", error.message);
  } finally {
    hideLoader();
  }
}

(async () => {
  const admin = initAdminShell("reports", { showSearch: false });
  if (!admin) return;
  document.getElementById("reportPreset").addEventListener("change", reportDatePreset);
  document.getElementById("reportCategory").addEventListener("change", updateSecondaryFilter);
  document.getElementById("reportGenerate").addEventListener("click", generateAnalyticsReport);
  document.getElementById("reportExportCsv").addEventListener("click", exportAnalyticsCsv);
  document.getElementById("reportDownloadPdf").addEventListener("click", downloadAnalyticsPdf);
  reportDatePreset();
  updateSecondaryFilter();
  await generateAnalyticsReport();
})();
