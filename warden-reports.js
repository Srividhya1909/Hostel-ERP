(function () {
  const API_BASE = window.location.port === "3000" ? "" : "http://localhost:3000";
  const reports = new Map();

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getFilters(section) {
    const form = section.querySelector("[data-filter-form]");
    return {
      from: form.elements.from.value,
      to: form.elements.to.value
    };
  }

  function setButtonsDisabled(section, disabled) {
    section.querySelector("[data-download-pdf]").disabled = disabled;
    section.querySelector("[data-download-csv]").disabled = disabled;
  }

  function renderError(section, message) {
    section.querySelector("[data-count]").textContent = "Report unavailable";
    section.querySelector("[data-state]").textContent = message;
    section.querySelector("[data-state]").classList.add("error");
    section.querySelector("[data-table-wrap]").hidden = true;
    section.querySelector("[data-table-head]").innerHTML = "";
    section.querySelector("[data-table-body]").innerHTML = "";
    setButtonsDisabled(section, true);
  }

  function renderReport(section, report) {
    const state = section.querySelector("[data-state]");
    const tableWrap = section.querySelector("[data-table-wrap]");
    const tableHead = section.querySelector("[data-table-head]");
    const tableBody = section.querySelector("[data-table-body]");
    const recordTypes = {
      "vacated-history": "vacated",
      "room-transfer-history": "room transfer",
      "room-permanent-removal-history": "permanently removed room"
    };
    const recordType = recordTypes[report.type] || "approved";
    section.querySelector("[data-count]").textContent =
      `${report.total} ${recordType} ${report.total === 1 ? "record" : "records"}`;
    state.classList.remove("error");

    if (!report.total) {
      const emptyMessages = {
        "vacated-history": `No students have vacated during ${new Date().getFullYear()}.`,
        "room-transfer-history": "No room transfer history is currently stored.",
        "room-permanent-removal-history": "No permanent room removal history is currently available."
      };
      state.textContent = emptyMessages[report.type] || `No ${recordType} records matched this date range.`;
      tableWrap.hidden = true;
      tableHead.innerHTML = "";
      tableBody.innerHTML = "";
      setButtonsDisabled(section, true);
      return;
    }

    state.textContent = `Showing ${report.total} records.`;
    tableHead.innerHTML = `<tr>${report.columns.map(column =>
      `<th scope="col">${escapeHtml(column.label)}</th>`
    ).join("")}</tr>`;
    tableBody.innerHTML = report.rows.map(row =>
      `<tr>${report.columns.map(column =>
        `<td>${escapeHtml(row[column.key] || "—")}</td>`
      ).join("")}</tr>`
    ).join("");
    tableWrap.hidden = false;
    setButtonsDisabled(section, false);
  }

  async function fetchReport(type, filters) {
    const token = sessionStorage.getItem("wardenAuthToken");
    if (!token) throw new Error("Your Warden session has expired. Sign in again to view reports.");

    const query = new URLSearchParams();
    if (filters.from) query.set("from", filters.from);
    if (filters.to) query.set("to", filters.to);
    const queryString = query.toString();
    const url = `${API_BASE}/api/wardens/reports/${encodeURIComponent(type)}${queryString ? `?${queryString}` : ""}`;
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success || !result.report) {
      throw new Error(result.message || "Unable to load this report.");
    }
    return result.report;
  }

  async function loadReport(section) {
    const type = section.dataset.report;
    const filters = getFilters(section);
    const state = section.querySelector("[data-state]");
    state.classList.remove("error");
    state.textContent = "Loading report data...";
    setButtonsDisabled(section, true);

    try {
      const report = await fetchReport(type, filters);
      reports.set(type, report);
      renderReport(section, report);
    } catch (error) {
      reports.delete(type);
      renderError(section, error.message);
    }
  }

  function csvCell(value) {
    return `"${String(value == null ? "" : value).replace(/"/g, '""')}"`;
  }

  function downloadCsv(report) {
    const rows = [
      ["Report Title", report.title],
      ["From Date", report.from || "All dates"],
      ["To Date", report.to || "Present"],
      ["Generated At", new Date(report.generatedAt).toLocaleString()],
      ["Total Records", report.total],
      [],
      report.columns.map(column => column.label),
      ...report.rows.map(row => report.columns.map(column => row[column.key] || ""))
    ];
    const csv = `\uFEFF${rows.map(row => row.map(csvCell).join(",")).join("\r\n")}`;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `warden-${report.type}-report-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function downloadPdf(section) {
    const type = section.dataset.report;
    const report = reports.get(type);
    if (!report || !report.total) return;

    const token = sessionStorage.getItem("wardenAuthToken");
    if (!token) {
      renderError(section, "Your Warden session has expired. Sign in again to download reports.");
      return;
    }
    const button = section.querySelector("[data-download-pdf]");
    button.disabled = true;
    try {
      const query = new URLSearchParams();
      if (report.from) query.set("from", report.from);
      if (report.to) query.set("to", report.to);
      const queryString = query.toString();
      const url = `${API_BASE}/api/wardens/reports/${encodeURIComponent(type)}/pdf${queryString ? `?${queryString}` : ""}`;
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.message || "Unable to download this PDF report.");
      }

      const blob = await response.blob();
      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = `warden-${type}-report-${new Date().toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(downloadUrl);
      button.disabled = false;
    } catch (error) {
      button.disabled = false;
      if (typeof showToast === "function") showToast("error", "PDF download failed", error.message);
      else renderError(section, error.message);
    }
  }

  document.querySelectorAll("[data-report]").forEach(section => {
    section.querySelector("[data-filter-form]").addEventListener("submit", event => {
      event.preventDefault();
      loadReport(section);
    });
    section.querySelector("[data-download-pdf]").addEventListener("click", () => downloadPdf(section));
    section.querySelector("[data-download-csv]").addEventListener("click", () => {
      const report = reports.get(section.dataset.report);
      if (report && report.total) downloadCsv(report);
    });
    loadReport(section);
  });
})();
