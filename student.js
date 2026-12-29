
/* ============================================================
   student.js
   Student-facing workflow logic for the Hostel ERP.
   Connects Student Dashboard, Leave, Outpass, History, Profile,
   and Notifications directly to the Node.js Express REST APIs.
   ============================================================ */

const STUDENT_SESSION_KEY = "hostelERP_studentSession";
const API_BASE_URL = window.location.port === "3000"
  ? ""
  : ["localhost", "127.0.0.1"].includes(window.location.hostname)
    ? "http://localhost:3000"
    : window.location.origin;
const DEFAULT_STUDENT_PHOTO = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#e2e8f0"/><circle cx="48" cy="35" r="18" fill="#94a3b8"/><path d="M14 96c2-23 15-35 34-35s32 12 34 35" fill="#94a3b8"/></svg>'
)}`;

function getStudentPhotoUrl(photo) {
  const filename = String(photo || "").replace(/\\/g, "/").split("/").pop();
  if (!filename) return "";
  return new URL(
    `/uploads/students/${encodeURIComponent(filename)}`,
    API_BASE_URL || window.location.origin
  ).href;
}
function getHostelBlockName(identifier) {
  const value = String(identifier || "").trim().toUpperCase();

  const blockNames = {
    A: "Block A",
    B: "Block B",
    C: "Block C",
    D: "Block D",
    "1": "Block A",
    "2": "Block B",
    "3": "Block C",
    "4": "Block D"
  };

  return blockNames[value] || `Block ${value}`;
}
if (
  document.getElementById("leaveSubmitBtn") ||
  document.getElementById("outpassSubmitBtn")
) {
  document.body.inert = true;
}

/* ---------- Session ---------- */
function getStudentSessionId() {
  return localStorage.getItem(STUDENT_SESSION_KEY);
}

function clearStudentSession() {
  localStorage.removeItem(STUDENT_SESSION_KEY);
}

let backendStudentProfile = null;
let backendStudentProfilePromise = null;

async function fetchCurrentStudentProfile() {
  const sessionId = getStudentSessionId();
  if (!sessionId) return null;

  try {
    const response = await fetch(
      `${API_BASE_URL}/api/students/profile/${encodeURIComponent(sessionId)}`
    );
    const result = await response.json();
    if (!response.ok || !result.success) {
      throw new Error(result.message || "Unable to load student profile.");
    }
    backendStudentProfile = result.student;
    return backendStudentProfile;
  } catch (error) {
    console.error("Student profile backend error:", error);
    backendStudentProfile = null;
    return null;
  }
}

function mapBackendStudentToReg(student) {
  if (!student) return null;
  const room = student.room_no || "";
  const block = room ? room[0] : "";
  const floor = room && room.length > 1 ? room[1] : "";
  return {
    admissionNo: student.admission_no || "",
    roll: student.roll_no || student.admission_no || "",
    name: student.full_name || "",
    email: student.email || "",
    phone: student.phone_no || "",
    dept: student.department || "",
    year: student.year || "",
    parentPhone: student.parents_phone || student.parent_phone || "",
    address: student.address || "",
    room: room,
    block: block,
    floor: floor,
    passportPhoto: student.passport_photo || student.passportPhoto || "",
    status: student.status || "Pending",
  };
}

function getCurrentStudentReg() {
  return mapBackendStudentToReg(backendStudentProfile);
}

async function requireStudentSessionAsync() {
  const sessionId = getStudentSessionId();
  if (!sessionId) {
    window.location.href = "student-login.html";
    return null;
  }

  const student = await fetchCurrentStudentProfile();
  const reg = mapBackendStudentToReg(student);

  if (!reg || String(reg.status).toLowerCase() !== "approved") {
    clearStudentSession();
    window.location.href = "student-login.html";
    return null;
  }

  return reg;
}

function studentRollKey(reg) {
  return reg.roll || reg.admissionNo || reg.email;
}

async function studentHasActiveOutpass(roll) {
  const response = await fetch(
    `${API_BASE_URL}/api/leave/student/${encodeURIComponent(roll)}/access`
  );
  const result = await response.json();

  if (!response.ok || !result.success || typeof result.activeOutpass !== "boolean") {
    throw new Error(result.message || "Unable to verify hostel entry status.");
  }

  return result.activeOutpass;
}

async function studentHasActiveLeave(roll) {
  const response = await fetch(
    `${API_BASE_URL}/api/leave/student/${encodeURIComponent(roll)}/access`
  );
  const result = await response.json();

  if (!response.ok || !result.success || typeof result.activeLeave !== "boolean") {
    throw new Error(result.message || "Unable to verify the leave period.");
  }

  return result.activeLeave;
}

function setLeaveEntryDisabled(disabled) {
  document.querySelectorAll('a[href="leaveform.html"], .card[onclick="openLeave()"]').forEach(entry => {
    entry.setAttribute("aria-disabled", String(disabled));
    if (disabled) {
      entry.setAttribute("tabindex", "-1");
    } else {
      entry.removeAttribute("tabindex");
    }
  });
}

function setOutpassEntryDisabled(disabled) {
  document.querySelectorAll('a[href="outpass.html"], .card[onclick="openOutpass()"]').forEach(entry => {
    entry.setAttribute("aria-disabled", String(disabled));
    if (disabled) {
      entry.setAttribute("tabindex", "-1");
    } else {
      entry.removeAttribute("tabindex");
    }
  });
}

async function navigateToLeaveForm() {
  const reg = await requireStudentSessionAsync();
  if (!reg) return;

  try {
    const blocked = await studentHasActiveOutpass(studentRollKey(reg));
    setLeaveEntryDisabled(blocked);
    if (blocked) {
      window.alert("Leave Application is unavailable while you are outside the hostel. It will be enabled after the Gatekeeper scans your return QR code.");
      return;
    }

    window.location.href = "leaveform.html";
  } catch (error) {
    setLeaveEntryDisabled(true);
    console.error("Leave access verification error:", error);
    window.alert("Unable to verify your hostel entry. Leave Application remains locked; please try again.");
  }
}

async function navigateToOutpassForm() {
  const reg = await requireStudentSessionAsync();
  if (!reg) return;

  try {
    const blocked = await studentHasActiveLeave(studentRollKey(reg));
    setOutpassEntryDisabled(blocked);
    if (blocked) {
      window.alert("Outpass Application is unavailable during an active approved leave.");
      return;
    }

    window.location.href = "outpass.html";
  } catch (error) {
    setOutpassEntryDisabled(true);
    console.error("Outpass access verification error:", error);
    window.alert("Unable to verify your leave status. Outpass Application remains locked; please try again.");
  }
}

/* ---------- Logout ---------- */
function wireStudentLogout() {
  document.querySelectorAll(".logout, .logout-btn").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      if (confirm("Log out of your Hostel ERP account?")) {
        clearStudentSession();
        window.location.href = "student-login.html";
      }
    });
  });
}

/* ---------- Quick-access navigation ---------- */
function openOutpass() { navigateToOutpassForm(); }
function openLeave() { navigateToLeaveForm(); }
function openProfile() { window.location.href = "my-profile.html"; }
function openNotification() { window.location.href = "my-notifications.html"; }
function openHistory() { window.location.href = "history.html"; }

/* ============================================================
   DASHBOARD (dashboard.html)
   ============================================================ */
async function initStudentDashboard() {
  const reg = await requireStudentSessionAsync();
  if (!reg) return;
  const roll = studentRollKey(reg);

  try {
    setLeaveEntryDisabled(await studentHasActiveOutpass(roll));
    setOutpassEntryDisabled(await studentHasActiveLeave(roll));
  } catch (error) {
    setLeaveEntryDisabled(true);
    setOutpassEntryDisabled(true);
    console.error("Leave access verification error:", error);
  }

  const nameEl = document.getElementById("studentWelcomeName");
  const roleEl = document.getElementById("studentWelcomeRole");
  if (nameEl) nameEl.textContent = `Welcome, ${reg.name.split(" ")[0]} 👋`;
  if (roleEl) roleEl.textContent = reg.hostellerType === "Fresher" ? "Fresher Hosteller" : "Hosteller";

  document.querySelectorAll(".profile-pic").forEach(img => {
    img.alt = `${reg.name} profile photo`;
    img.onerror = () => {
      img.onerror = null;
      img.src = DEFAULT_STUDENT_PHOTO;
    };
    img.src = getStudentPhotoUrl(reg.passportPhoto) || DEFAULT_STUDENT_PHOTO;
  });

  const roomBanner = document.getElementById("roomInfoBanner");
  if (roomBanner) {
    if (reg.room) {
roomBanner.innerHTML = `<i class="fa-solid fa-bed"></i> Room Allocated — <strong>${getHostelBlockName(reg.block || reg.room[0])}</strong>, Room <strong>${reg.room}</strong>`;      roomBanner.style.display = "flex";
    } else {
      roomBanner.innerHTML = `<i class="fa-solid fa-clock"></i> Your room allocation is pending. Please check back later or contact the Hostel Office.`;
      roomBanner.style.display = "flex";
    }
  }

  await loadStudentNotificationPopups(roll);
  startStudentNotificationPolling(roll);
  wireStudentLogout();
}

const studentNotificationPopupQueue = [];
const studentNotificationPopupSeen = new Set();
const studentNotificationPopupAcknowledged = new Set();
let activeStudentNotificationPopup = null;
let studentNotificationUnreadIds = [];
let studentNotificationPollTimer = null;

function bindStudentNotificationPopup() {
  const popup = document.getElementById("studentNotificationPopup");
  if (!popup || popup.dataset.bound === "true") return;
  popup.dataset.bound = "true";

  popup.querySelectorAll("[data-dismiss-student-notification]").forEach(button => {
    button.addEventListener("click", dismissStudentNotificationPopup);
  });
  popup.addEventListener("cancel", event => {
    event.preventDefault();
    dismissStudentNotificationPopup();
  });
}

function showNextStudentNotificationPopup() {
  const popup = document.getElementById("studentNotificationPopup");
  if (!popup || popup.open || activeStudentNotificationPopup || !studentNotificationPopupQueue.length) return;

  const notification = studentNotificationPopupQueue.shift();
  activeStudentNotificationPopup = notification;

  const title = document.getElementById("studentNotificationPopupTitle");
  const message = document.getElementById("studentNotificationPopupMessage");
  const time = document.getElementById("studentNotificationPopupTime");
  const icon = document.getElementById("studentNotificationPopupIcon");
  const iconByType = {
    alert: "fa-circle-exclamation",
    success: "fa-circle-check",
    warning: "fa-triangle-exclamation",
    info: "fa-circle-info"
  };
  const date = new Date(notification.time);

  title.textContent = notification.title || "Notification";
  message.textContent = notification.text || "";
  time.textContent = Number.isNaN(date.getTime())
    ? "Time unavailable"
    : date.toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  icon.className = `fa-solid ${iconByType[notification.type] || iconByType.info}`;

  popup.showModal();
  document.getElementById("studentNotificationPopupOk").focus();
}

async function dismissStudentNotificationPopup() {
  const notification = activeStudentNotificationPopup;
  if (!notification) return;

  activeStudentNotificationPopup = null;
  const popup = document.getElementById("studentNotificationPopup");
  if (popup && popup.open) popup.close();

  try {
    const response = await fetch(
      `${API_BASE_URL}/api/notifications/${encodeURIComponent(notification.id)}/read`,
      { method: "PATCH" }
    );
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) {
      throw new Error(result.message || "Could not acknowledge this notification.");
    }

    studentNotificationPopupAcknowledged.add(String(notification.id));
    const badge = document.getElementById("studentNotifBadge");
    const unreadCount = studentNotificationUnreadIds.filter(id =>
      !studentNotificationPopupAcknowledged.has(id)
    ).length;
    if (badge) {
      badge.style.display = unreadCount > 0 ? "inline-flex" : "none";
      badge.textContent = unreadCount > 99 ? "99+" : unreadCount;
    }
  } catch (error) {
    console.warn("Could not acknowledge student notification:", error);
  }

  showNextStudentNotificationPopup();
}

function startStudentNotificationPolling(roll) {
  if (studentNotificationPollTimer) {
    window.clearInterval(studentNotificationPollTimer);
  }
  studentNotificationPollTimer = window.setInterval(
    () => loadStudentNotificationPopups(roll),
    15000
  );
}

async function loadStudentNotificationPopups(roll) {
  try {
    const res = await fetch(`${API_BASE_URL}/api/notifications?roll=${encodeURIComponent(roll)}&audience=student`);
    const data = await res.json();
    if (!res.ok || !data.success) return;

    const unread = (data.notifications || []).filter(n =>
      String(n.read || "false").toLowerCase() !== "true"
    );
    studentNotificationUnreadIds = unread.map(n => String(n.id));

    const badge = document.getElementById("studentNotifBadge");
    const visibleUnreadCount = studentNotificationUnreadIds.filter(id =>
      !studentNotificationPopupAcknowledged.has(id)
    ).length;
    if (badge) {
      badge.style.display = visibleUnreadCount > 0 ? "inline-flex" : "none";
      badge.textContent = visibleUnreadCount > 99 ? "99+" : visibleUnreadCount;
    }

    bindStudentNotificationPopup();
    const popupNotifications = unread.filter(notification =>
      !(
        [
          "student exited hostel",
          "student returned to hostel"
        ].includes(String(notification.title || "").trim().toLowerCase()) &&
        /outpass id\s*:/i.test(String(notification.text || ""))
      )
    );

    popupNotifications.sort((a, b) => Date.parse(a.time || 0) - Date.parse(b.time || 0));
    popupNotifications.forEach(notification => {
      const id = String(notification.id || "");
      if (!id || studentNotificationPopupSeen.has(id)) return;
      studentNotificationPopupSeen.add(id);
      studentNotificationPopupQueue.push(notification);
    });
    showNextStudentNotificationPopup();
  } catch (err) {
    console.warn("Could not load student notifications:", err);
  }
}

/* ============================================================
   LEAVE APPLICATION + LEAVE EXTENSION (leaveform.html)
   ============================================================ */

/* ============================================================
   LEAVE APPLICATION + LEAVE EXTENSION + EARLY RETURN
   ============================================================ */
async function initLeaveForm() {
  document.body.inert = true;
  const reg = await requireStudentSessionAsync();
  if (!reg) return;

  const roll = studentRollKey(reg);
  try {
    if (await studentHasActiveOutpass(roll)) {
      window.location.replace("dashboard.html");
      return;
    }
  } catch (error) {
    console.error("Leave access verification error:", error);
    window.alert("Unable to verify your hostel entry. Leave Application remains locked.");
    window.location.replace("dashboard.html");
    return;
  }

  wireStudentLogout();

  // Normal leave application elements
  const nameInput = document.getElementById("leaveStudentName");
  const rollInput = document.getElementById("leaveRollNumber");
  const roomInput = document.getElementById("leaveRoomNumber");
  const fromInput = document.getElementById("fromDate");
  const toInput = document.getElementById("toDate");
  const reasonInput = document.getElementById("leaveReason");
  const proofInput = document.getElementById("proof");
  const submitBtn = document.getElementById("leaveSubmitBtn");
  const alertBox = document.getElementById("leaveAlert");

  // Extension elements
  const extensionAlert = document.getElementById("extensionAlert");
  const extensionLeaveSelect = document.getElementById("extensionLeaveSelect");
  const currentReturnDateInput = document.getElementById("currentReturnDate");
  const extensionReturnDateInput = document.getElementById("extensionReturnDate");
  const extensionReasonInput = document.getElementById("extensionReason");
  const extensionSubmitBtn = document.getElementById("extensionSubmitBtn");

  // Early return elements
  const earlyReturnAlert = document.getElementById("earlyReturnAlert");
  const earlyReturnLeaveSelect = document.getElementById("earlyReturnLeaveSelect");
  const earlyCurrentReturnDate = document.getElementById("earlyCurrentReturnDate");
  const earlyNewReturnDate = document.getElementById("earlyNewReturnDate");
  const earlyReturnTime = document.getElementById("earlyReturnTime");
  const earlyReturnReason = document.getElementById("earlyReturnReason");
  const earlyReturnSubmitBtn = document.getElementById("earlyReturnSubmitBtn");

  if (nameInput) {
    nameInput.value = reg.name;
    nameInput.readOnly = true;
  }

  if (rollInput) {
    rollInput.value = roll;
    rollInput.readOnly = true;
  }

  if (roomInput) {
    roomInput.value = reg.room || "Not Allocated";
    roomInput.readOnly = true;
  }

  // Date helpers
  function parseLeaveDate(value) {
    if (!value) return null;

    const raw = String(value).trim();
    let match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);

    if (match) {
      return new Date(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3])
      );
    }

    match = raw.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);

    if (match) {
      return new Date(
        Number(match[3]),
        Number(match[2]) - 1,
        Number(match[1])
      );
    }

    match = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);

    if (match) {
      return new Date(
        Number(match[3]),
        Number(match[2]) - 1,
        Number(match[1])
      );
    }

    const parsed = new Date(raw);

    return Number.isNaN(parsed.getTime())
      ? null
      : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
  }

  function formatDateForInput(date) {
    if (!date || Number.isNaN(date.getTime())) return "";

    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
  }

  function formatDisplayDate(date) {
    if (!date) return "";

    const day = String(date.getDate()).padStart(2, "0");
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const year = date.getFullYear();

    return `${day}-${month}-${year}`;
  }

  function getLocalDateKey(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
  }

  function isLeaveCurrentlyActive(leave) {
    const startDate = parseLeaveDate(leave.from_date);
    const endDate = parseLeaveDate(leave.to_date);

    if (!startDate || !endDate) return false;

    const today = getLocalDateKey(new Date());
    const start = getLocalDateKey(startDate);
    const end = getLocalDateKey(endDate);

    return start <= today && today <= end;
  }

  function hasExtensionRequest(leave) {
    return Boolean(
      String(leave.extension_requested_at || "").trim() ||
      String(leave.extension_status || "").trim()
    );
  }

  function setLeaveApplicationDisabled(disabled) {
    applicationLocked = disabled;
    [
      nameInput,
      rollInput,
      roomInput,
      fromInput,
      toInput,
      reasonInput,
      proofInput,
      submitBtn
    ].forEach(input => {
      if (input) input.disabled = disabled;
    });
  }

  function updateLeaveApplicationAvailability() {
    if (applicationLocked || !submitBtn) return;

    const requestedStart = parseLeaveDate(fromInput ? fromInput.value : "");
    const requestedEnd = parseLeaveDate(toInput ? toInput.value : "");
    const overlapsApprovedLeave = requestedStart && requestedEnd &&
      allApprovedLeaves.some(leave => {
        const existingStart = parseLeaveDate(leave.from_date);
        const existingEnd = parseLeaveDate(leave.to_date);
        return existingStart && existingEnd &&
          requestedStart <= existingEnd && existingStart <= requestedEnd;
      });

    submitBtn.disabled = Boolean(overlapsApprovedLeave);
    if (overlapsApprovedLeave) {
      showFormAlert(
        alertBox,
        "Your requested dates overlap an existing approved leave.",
        "error"
      );
    } else {
      hideFormAlert(alertBox);
    }
  }

  let approvedLeaves = [];
  let allApprovedLeaves = [];
  let applicationLocked = false;
  let extensionDatePicker = null;
  let earlyReturnDatePicker = null;

  // Extension date picker
  if (extensionReturnDateInput && typeof flatpickr === "function") {
    extensionDatePicker = extensionReturnDateInput._flatpickr ||
      flatpickr(extensionReturnDateInput, {
        dateFormat: "d-m-Y",
        minDate: "today",
        allowInput: true
      });
  }

  // Early return date picker
  if (earlyNewReturnDate && typeof flatpickr === "function") {
    earlyReturnDatePicker = earlyNewReturnDate._flatpickr ||
      flatpickr(earlyNewReturnDate, {
        dateFormat: "d-m-Y",
        minDate: "today",
        allowInput: false
      });
  }

  function markLeaveOptionSubmitted(select, leaveId, label) {
    if (!select) return;

    const option = Array.from(select.options).find(
      item => String(item.value) === String(leaveId)
    );
    if (!option) return;

    option.disabled = true;
    if (!option.textContent.includes(label)) {
      option.textContent += ` — ${label}`;
    }
  }

  // Disable early return controls until a leave is selected
  function resetEarlyReturnSelection() {
    if (earlyCurrentReturnDate) earlyCurrentReturnDate.value = "";

    if (earlyReturnDatePicker) {
      earlyReturnDatePicker.clear();
      earlyReturnDatePicker.set("clickOpens", false);
    } else if (earlyNewReturnDate) {
      earlyNewReturnDate.value = "";
    }

    if (earlyNewReturnDate) earlyNewReturnDate.disabled = true;
    if (earlyReturnTime) earlyReturnTime.disabled = true;
    if (earlyReturnReason) earlyReturnReason.disabled = true;
    if (earlyReturnSubmitBtn) earlyReturnSubmitBtn.disabled = true;
  }

  function updateEarlyReturnSelection() {
    if (!earlyReturnLeaveSelect) return;

    const selectedLeave = approvedLeaves.find(
      leave => String(leave.id) === String(earlyReturnLeaveSelect.value)
    );

    if (!selectedLeave) {
      resetEarlyReturnSelection();
      hideFormAlert(earlyReturnAlert);
      return;
    }

    if (selectedLeave.early_return_submitted) {
      resetEarlyReturnSelection();
      showFormAlert(
        earlyReturnAlert,
        "An Early Return Notification has already been submitted for this leave.",
        "error"
      );
      return;
    }

    const currentDate = parseLeaveDate(selectedLeave.to_date);

    if (!currentDate) {
      resetEarlyReturnSelection();
      showFormAlert(
        earlyReturnAlert,
        "Unable to read the current return date for this leave.",
        "error"
      );
      return;
    }

    if (earlyCurrentReturnDate) {
      earlyCurrentReturnDate.value = formatDisplayDate(currentDate);
    }

    if (earlyReturnDatePicker) {
      earlyReturnDatePicker.clear();

      const maximumDate = new Date(
        currentDate.getFullYear(),
        currentDate.getMonth(),
        currentDate.getDate() - 1
      );

      earlyReturnDatePicker.set("minDate", "today");
      earlyReturnDatePicker.set("maxDate", maximumDate);
      earlyReturnDatePicker.set("clickOpens", true);
    } else if (earlyNewReturnDate) {
      earlyNewReturnDate.value = "";
      earlyNewReturnDate.min = formatDateForInput(new Date());

      const maximumDate = new Date(
        currentDate.getFullYear(),
        currentDate.getMonth(),
        currentDate.getDate() - 1
      );

      earlyNewReturnDate.max = formatDateForInput(maximumDate);
    }

    if (earlyNewReturnDate) earlyNewReturnDate.disabled = false;
    if (earlyReturnTime) earlyReturnTime.disabled = false;
    if (earlyReturnReason) earlyReturnReason.disabled = false;
    if (earlyReturnSubmitBtn) earlyReturnSubmitBtn.disabled = false;

    hideFormAlert(earlyReturnAlert);
  }

  // Update extension form when a leave is selected
  function updateExtensionSelection() {
    if (!extensionLeaveSelect) return;

    const selectedLeave = approvedLeaves.find(
      leave => String(leave.id) === String(extensionLeaveSelect.value)
    );

    if (!selectedLeave) {
      if (currentReturnDateInput) currentReturnDateInput.value = "";
      if (extensionDatePicker) extensionDatePicker.clear();
      if (extensionReturnDateInput) extensionReturnDateInput.disabled = true;
      if (extensionReasonInput) extensionReasonInput.disabled = true;
      if (extensionSubmitBtn) extensionSubmitBtn.disabled = true;
      return;
    }

    const currentDate = parseLeaveDate(selectedLeave.to_date);

    if (currentReturnDateInput) {
      currentReturnDateInput.value = currentDate
        ? formatDateForInput(currentDate)
        : (selectedLeave.to_date || "");
    }

    const extensionStatus =
      String(selectedLeave.extension_status || "").trim().toLowerCase();
    const hasRequestedExtension = hasExtensionRequest(selectedLeave);
    const isPending = extensionStatus === "pending";

    if (extensionDatePicker) {
      extensionDatePicker.clear();

      if (currentDate) {
        const minimumDate = new Date(
          currentDate.getFullYear(),
          currentDate.getMonth(),
          currentDate.getDate() + 1
        );

        extensionDatePicker.set("minDate", minimumDate);
      } else {
        extensionDatePicker.set("minDate", "today");
      }

      extensionDatePicker.set("clickOpens", !hasRequestedExtension);
    } else if (extensionReturnDateInput) {
      extensionReturnDateInput.value = "";

      if (currentDate) {
        const minimumDate = new Date(
          currentDate.getFullYear(),
          currentDate.getMonth(),
          currentDate.getDate() + 1
        );

        extensionReturnDateInput.min = formatDateForInput(minimumDate);
      }
    }

    if (extensionReturnDateInput) {
      extensionReturnDateInput.disabled = hasRequestedExtension || !currentDate;
    }

    if (extensionReasonInput) {
      extensionReasonInput.disabled = hasRequestedExtension || !currentDate;
    }

    if (extensionSubmitBtn) {
      extensionSubmitBtn.disabled = hasRequestedExtension || !currentDate;
      extensionSubmitBtn.textContent = hasRequestedExtension
        ? isPending
          ? "Extension Pending"
          : "Extension Request Submitted"
        : "Request Extension";
    }

    if (hasRequestedExtension) {
      const rejection = extensionStatus === "rejected" && selectedLeave.extension_rejection_reason
        ? ` Reason: ${selectedLeave.extension_rejection_reason}`
        : "";
      showFormAlert(
        extensionAlert,
        isPending
          ? "An extension request for this leave is already pending with the Warden."
          : `An extension request has already been submitted for this leave${extensionStatus ? ` (${extensionStatus}).` : "."}${rejection}`,
        "error"
      );
    } else {
      hideFormAlert(extensionAlert);
    }
  }

  // Load existing leave requests
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/leave/student/${encodeURIComponent(roll)}`
    );

    const data = await res.json();

    if (res.ok && data.success) {
      const leaves = data.leaves || [];

      const pending = leaves.find(
        leave => String(leave.status).toLowerCase() === "pending"
      );

      allApprovedLeaves = leaves.filter(
        leave => String(leave.status).toLowerCase() === "approved"
      );
      approvedLeaves = allApprovedLeaves.filter(isLeaveCurrentlyActive);

      if (pending) {
        setLeaveApplicationDisabled(true);
        showFormAlert(
          alertBox,
          `You already have a pending Leave request submitted on ${pending.from_date || "recently"} awaiting Warden review.`,
          "error"
        );
      } else if (approvedLeaves.length > 0) {
        setLeaveApplicationDisabled(true);
        showFormAlert(
          alertBox,
          "A new Leave Application is unavailable while an approved leave is active.",
          "error"
        );
      }

      // Populate extension leave dropdown
      if (extensionLeaveSelect) {
        extensionLeaveSelect.innerHTML =
          '<option value="">Select an approved leave</option>';

        approvedLeaves.forEach(leave => {
          const option = document.createElement("option");
          option.value = leave.id;

          const extensionStatus =
            String(leave.extension_status || "").toLowerCase();
          const extensionRequested = hasExtensionRequest(leave);

          const statusText = !extensionRequested
            ? ""
            : extensionStatus === "pending"
              ? " — Extension Pending"
              : ` — Extension Request Submitted${extensionStatus ? ` (${extensionStatus})` : ""}`;

          option.disabled = extensionRequested;
          option.textContent =
            `${leave.from_date || "Leave"} to ${leave.to_date || "—"}${statusText}`;

          extensionLeaveSelect.appendChild(option);
        });

        const extensionAvailable = approvedLeaves.some(
          leave => !hasExtensionRequest(leave)
        );

        if (approvedLeaves.length === 0) {
          extensionLeaveSelect.innerHTML =
            '<option value="">No approved leave is active today</option>';

          extensionLeaveSelect.disabled = true;

          if (extensionReturnDateInput) extensionReturnDateInput.disabled = true;
          if (extensionReasonInput) extensionReasonInput.disabled = true;
          if (extensionSubmitBtn) extensionSubmitBtn.disabled = true;

          showFormAlert(
            extensionAlert,
            "Leave extension is available only during an approved leave period.",
            "error"
          );
        } else {
          extensionLeaveSelect.disabled = !extensionAvailable;

          if (extensionReturnDateInput) extensionReturnDateInput.disabled = true;
          if (extensionReasonInput) extensionReasonInput.disabled = true;
          if (extensionSubmitBtn) extensionSubmitBtn.disabled = true;
          if (!extensionAvailable) {
            showFormAlert(
              extensionAlert,
              "An extension request has already been submitted for each active leave.",
              "error"
            );
          }

          extensionLeaveSelect.addEventListener("change", () => {
            if (extensionReasonInput) extensionReasonInput.value = "";

            updateExtensionSelection();

            if (extensionReasonInput && extensionLeaveSelect.value) {
              const selected = approvedLeaves.find(
                leave => String(leave.id) === String(extensionLeaveSelect.value)
              );

              if (
                selected &&
                !hasExtensionRequest(selected)
              ) {
                extensionReasonInput.disabled = false;
              }
            }
          });
        }
      }

      // Populate early return leave dropdown
      if (earlyReturnLeaveSelect) {
        earlyReturnLeaveSelect.innerHTML =
          '<option value="">Select an approved leave</option>';

        approvedLeaves.forEach(leave => {
          const option = document.createElement("option");
          option.value = leave.id;
          option.disabled = Boolean(leave.early_return_submitted);
          option.textContent =
            `${leave.from_date || "Leave"} to ${leave.to_date || "—"}${leave.early_return_submitted ? " — Early Return Sent" : ""}`;

          earlyReturnLeaveSelect.appendChild(option);
        });

        const earlyReturnAvailable = approvedLeaves.some(
          leave => !leave.early_return_submitted
        );

        if (approvedLeaves.length === 0) {
          earlyReturnLeaveSelect.innerHTML =
            '<option value="">No approved leave is active today</option>';

          earlyReturnLeaveSelect.disabled = true;

          resetEarlyReturnSelection();

          showFormAlert(
            earlyReturnAlert,
            "Early return is available only during an approved leave period.",
            "error"
          );
        } else {
          earlyReturnLeaveSelect.disabled = !earlyReturnAvailable;
          resetEarlyReturnSelection();
          if (!earlyReturnAvailable) {
            showFormAlert(
              earlyReturnAlert,
              "An Early Return Notification has already been submitted for each active leave.",
              "error"
            );
          }

          earlyReturnLeaveSelect.addEventListener("change", () => {
            if (earlyReturnReason) earlyReturnReason.value = "";
            if (earlyReturnTime) earlyReturnTime.value = "";

            updateEarlyReturnSelection();
          });
        }
      }
    } else {
      setLeaveApplicationDisabled(true);
      showFormAlert(
        alertBox,
        "Unable to load your leave requests. New applications remain disabled until your leave status can be verified.",
        "error"
      );

      if (extensionLeaveSelect) {
        extensionLeaveSelect.innerHTML =
          '<option value="">Unable to load approved leaves</option>';
        extensionLeaveSelect.disabled = true;
      }

      if (earlyReturnLeaveSelect) {
        earlyReturnLeaveSelect.innerHTML =
          '<option value="">Unable to load approved leaves</option>';
        earlyReturnLeaveSelect.disabled = true;
      }
    }
  } catch (err) {
    console.warn("Could not check existing leaves:", err);
    setLeaveApplicationDisabled(true);
    showFormAlert(
      alertBox,
      "Unable to load your leave requests. New applications remain disabled until your leave status can be verified.",
      "error"
    );

    if (extensionLeaveSelect) {
      extensionLeaveSelect.innerHTML =
        '<option value="">Unable to load approved leaves</option>';
      extensionLeaveSelect.disabled = true;
    }

    if (earlyReturnLeaveSelect) {
      earlyReturnLeaveSelect.innerHTML =
        '<option value="">Unable to load approved leaves</option>';
      earlyReturnLeaveSelect.disabled = true;
    }
  }

  if (fromInput) fromInput.addEventListener("change", updateLeaveApplicationAvailability);
  if (toInput) toInput.addEventListener("change", updateLeaveApplicationAvailability);
  if (!applicationLocked) updateLeaveApplicationAvailability();
  document.body.inert = false;

  // Existing normal leave application submission
  if (submitBtn) {
    submitBtn.addEventListener("click", async e => {
      e.preventDefault();
      if (applicationLocked) return;
      hideFormAlert(alertBox);

      const reason = reasonInput ? reasonInput.value.trim() : "";
      const fromDate = fromInput ? fromInput.value.trim() : "";
      const toDate = toInput ? toInput.value.trim() : "";

      if (!fromDate) {
        showFormAlert(alertBox, "Please select a From Date.", "error");
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      if (!toDate) {
        showFormAlert(alertBox, "Please select a To Date.", "error");
        return;
      }

      if (!reason) {
        showFormAlert(alertBox, "Please enter a reason for leave.", "error");
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = "Submitting...";

      try {
        const formData = new FormData();

        formData.append("student_id", roll);
        formData.append("name", reg.name);
        formData.append("roll_no", roll);
        formData.append("room_no", reg.room || "Not Allocated");
        formData.append("from_date", fromDate);
        formData.append("to_date", toDate);
        formData.append("reason", reason);

        if (proofInput && proofInput.files && proofInput.files[0]) {
          formData.append("proof", proofInput.files[0]);
        }

        const res = await fetch(`${API_BASE_URL}/api/leave`, {
          method: "POST",
          body: formData
        });

        const result = await res.json();

        if (!res.ok || !result.success) {
          throw new Error(result.message || "Failed to submit leave request.");
        }

        showFormAlert(
          alertBox,
          "Leave request submitted successfully! You will be notified once the Warden reviews it.",
          "success"
        );

        setLeaveApplicationDisabled(true);
        submitBtn.textContent = "Applied";
        window.scrollTo({ top: 0, behavior: "smooth" });

      } catch (err) {
        console.error("Leave submit error:", err);

        showFormAlert(
          alertBox,
          err.message || "Unable to submit leave request.",
          "error"
        );

        if (
          String(err.message || "").toLowerCase().includes("pending leave") ||
          String(err.message || "").toLowerCase().includes("active approved leave")
        ) {
          setLeaveApplicationDisabled(true);
        } else {
          updateLeaveApplicationAvailability();
        }
        submitBtn.textContent = "Apply Leave";
      }
    });
  }

  // Existing extension request submission
  if (extensionSubmitBtn) {
    extensionSubmitBtn.addEventListener("click", async e => {
      e.preventDefault();
      hideFormAlert(extensionAlert);

      const leaveId = extensionLeaveSelect
        ? extensionLeaveSelect.value
        : "";

      const selectedLeave = approvedLeaves.find(
        leave => String(leave.id) === String(leaveId)
      );

      const reason = extensionReasonInput
        ? extensionReasonInput.value.trim()
        : "";

      let newReturnDate = "";

      if (!selectedLeave) {
        showFormAlert(
          extensionAlert,
          "Please select an approved leave request.",
          "error"
        );
        return;
      }

      if (!isLeaveCurrentlyActive(selectedLeave)) {
        showFormAlert(
          extensionAlert,
          "This leave is no longer within its approved period.",
          "error"
        );
        return;
      }

      if (hasExtensionRequest(selectedLeave)) {
        showFormAlert(
          extensionAlert,
          "Only one extension request is allowed for each leave.",
          "error"
        );
        return;
      }

      if (extensionDatePicker && extensionDatePicker.selectedDates.length) {
        newReturnDate = extensionDatePicker.formatDate(
          extensionDatePicker.selectedDates[0],
          "Y-m-d"
        );
      } else if (extensionReturnDateInput) {
        newReturnDate = extensionReturnDateInput.value.trim();
      }

      if (!newReturnDate) {
        showFormAlert(
          extensionAlert,
          "Please select your new return date.",
          "error"
        );
        return;
      }

      if (!reason) {
        showFormAlert(
          extensionAlert,
          "Please enter a reason for extending your leave.",
          "error"
        );
        return;
      }

      const currentDate = parseLeaveDate(selectedLeave.to_date);
      const requestedDate = parseLeaveDate(newReturnDate);

      if (!currentDate || !requestedDate || requestedDate <= currentDate) {
        showFormAlert(
          extensionAlert,
          "The new return date must be later than your current return date.",
          "error"
        );
        return;
      }

      extensionSubmitBtn.disabled = true;
      extensionSubmitBtn.textContent = "Submitting...";

      try {
        const res = await fetch(
          `${API_BASE_URL}/api/leave/${encodeURIComponent(leaveId)}/extension`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              student_id: roll,
              reason: reason,
              new_return_date: newReturnDate
            })
          }
        );

        const result = await res.json();

        if (!res.ok || !result.success) {
          if (res.status === 409) {
            selectedLeave.extension_requested_at =
              selectedLeave.extension_requested_at || new Date().toISOString();
            selectedLeave.extension_status =
              selectedLeave.extension_status || "Submitted";
            markLeaveOptionSubmitted(
              extensionLeaveSelect,
              selectedLeave.id,
              "Extension Request Submitted"
            );
          }
          throw new Error(
            result.message || "Unable to submit leave extension request."
          );
        }

        selectedLeave.extension_status = result.leave?.extension_status || "Pending";
        selectedLeave.extension_reason = reason;
        selectedLeave.extension_to_date = newReturnDate;
        selectedLeave.extension_requested_at =
          result.leave?.extension_requested_at || new Date().toISOString();

        const selectedOption =
          extensionLeaveSelect.options[extensionLeaveSelect.selectedIndex];

        if (
          selectedOption &&
          !selectedOption.textContent.includes("Extension Pending")
        ) {
          selectedOption.textContent += " — Extension Pending";
        }
        if (selectedOption) selectedOption.disabled = true;

        if (extensionReturnDateInput) extensionReturnDateInput.disabled = true;
        if (extensionReasonInput) extensionReasonInput.disabled = true;

        extensionSubmitBtn.disabled = true;
        extensionSubmitBtn.textContent =
          selectedLeave.extension_status === "Pending"
            ? "Extension Pending"
            : "Extension Request Submitted";

        showFormAlert(
          extensionAlert,
          "Your leave extension request has been submitted successfully. The Warden will review it.",
          "success"
        );

      } catch (err) {
        console.error("Leave extension submit error:", err);

        showFormAlert(
          extensionAlert,
          err.message || "Unable to submit leave extension request.",
          "error"
        );

        const alreadySubmitted = hasExtensionRequest(selectedLeave);
        extensionSubmitBtn.disabled = alreadySubmitted;
        extensionSubmitBtn.textContent = alreadySubmitted
          ? "Extension Request Submitted"
          : "Request Extension";
        if (alreadySubmitted) {
          if (extensionReturnDateInput) extensionReturnDateInput.disabled = true;
          if (extensionReasonInput) extensionReasonInput.disabled = true;
        }
      }
    });
  }

  // ============================================================
  // EARLY RETURN NOTIFICATION TO WARDEN
  // ============================================================
  if (earlyReturnSubmitBtn) {
    earlyReturnSubmitBtn.addEventListener("click", async e => {
      e.preventDefault();
      hideFormAlert(earlyReturnAlert);

      const leaveId = earlyReturnLeaveSelect
        ? earlyReturnLeaveSelect.value
        : "";

      const selectedLeave = approvedLeaves.find(
        leave => String(leave.id) === String(leaveId)
      );

      if (!selectedLeave) {
        showFormAlert(
          earlyReturnAlert,
          "Please select an approved leave.",
          "error"
        );
        return;
      }

      if (selectedLeave.early_return_submitted) {
        showFormAlert(
          earlyReturnAlert,
          "An Early Return Notification has already been submitted for this leave.",
          "error"
        );
        return;
      }

      if (!isLeaveCurrentlyActive(selectedLeave)) {
        showFormAlert(
          earlyReturnAlert,
          "This leave is no longer within its approved period.",
          "error"
        );
        return;
      }

      let newReturnDate = "";

      if (earlyReturnDatePicker && earlyReturnDatePicker.selectedDates.length) {
        newReturnDate = earlyReturnDatePicker.formatDate(
          earlyReturnDatePicker.selectedDates[0],
          "Y-m-d"
        );
      } else if (earlyNewReturnDate) {
        const rawDate = earlyNewReturnDate.value.trim();
        const parsed = parseLeaveDate(rawDate);

        if (parsed) {
          newReturnDate = formatDateForInput(parsed);
        }
      }

      const arrivalTime = earlyReturnTime
        ? earlyReturnTime.value.trim()
        : "";

      const additionalReason = earlyReturnReason
        ? earlyReturnReason.value.trim()
        : "";

      if (!newReturnDate) {
        showFormAlert(
          earlyReturnAlert,
          "Please select your earlier return date.",
          "error"
        );
        return;
      }

      if (!arrivalTime) {
        showFormAlert(
          earlyReturnAlert,
          "Please select your expected arrival time.",
          "error"
        );
        return;
      }

      const currentDate = parseLeaveDate(selectedLeave.to_date);
      const requestedDate = parseLeaveDate(newReturnDate);

      if (!currentDate || !requestedDate || requestedDate >= currentDate) {
        showFormAlert(
          earlyReturnAlert,
          "Your new return date must be earlier than your approved return date.",
          "error"
        );
        return;
      }

      const formattedNewDate = formatDisplayDate(requestedDate);
      const formattedCurrentDate = formatDisplayDate(currentDate);
      const room = reg.room || "Not Allocated";

      const notificationText =
        `Student: ${reg.name}\n` +
        `Roll Number: ${roll}\n` +
        `Room Number: ${room}\n` +
        `Leave ID: ${selectedLeave.id}\n` +
        `Current Approved Return Date: ${formattedCurrentDate}\n` +
        `Requested Early Return Date: ${formattedNewDate}\n` +
        `Expected Arrival Time: ${arrivalTime}\n` +
        `Additional Information: ${additionalReason || "Not provided"}`;

      earlyReturnSubmitBtn.disabled = true;
      earlyReturnSubmitBtn.textContent = "Sending...";

      try {
        const res = await fetch(`${API_BASE_URL}/api/notifications`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            type: "warning",
            title: "Early Return Notification",
            text: notificationText,
            roll: roll,
            audience: "warden",
            leave_id: selectedLeave.id
          })
        });

        const result = await res.json();

        if (!res.ok || !result.success) {
          if (res.status === 409) {
            selectedLeave.early_return_submitted = true;
            markLeaveOptionSubmitted(
              earlyReturnLeaveSelect,
              selectedLeave.id,
              "Early Return Sent"
            );
          }
          throw new Error(
            result.message || "Unable to notify the Warden."
          );
        }

        showFormAlert(
          earlyReturnAlert,
          "Your early return notification has been sent successfully to the Warden!",
          "success"
        );

        selectedLeave.early_return_submitted = true;
        markLeaveOptionSubmitted(
          earlyReturnLeaveSelect,
          selectedLeave.id,
          "Early Return Sent"
        );
        if (earlyNewReturnDate) earlyNewReturnDate.disabled = true;
        if (earlyReturnTime) earlyReturnTime.disabled = true;
        if (earlyReturnReason) earlyReturnReason.disabled = true;
        if (earlyReturnSubmitBtn) earlyReturnSubmitBtn.disabled = true;
        earlyReturnSubmitBtn.textContent = "Notification Sent";

      } catch (err) {
        console.error("Early return notification error:", err);

        showFormAlert(
          earlyReturnAlert,
          err.message || "Unable to send early return notification.",
          "error"
        );

        earlyReturnSubmitBtn.disabled = Boolean(selectedLeave.early_return_submitted);
        earlyReturnSubmitBtn.textContent = selectedLeave.early_return_submitted
          ? "Notification Sent"
          : "Notify Warden";
        if (selectedLeave.early_return_submitted) {
          if (earlyNewReturnDate) earlyNewReturnDate.disabled = true;
          if (earlyReturnTime) earlyReturnTime.disabled = true;
          if (earlyReturnReason) earlyReturnReason.disabled = true;
        }
      }
    });
  }
}


/* ============================================================
   OUTPASS APPLICATION (outpass.html)
   ============================================================ */
async function initOutpassForm() {
  document.body.inert = true;
  const reg = await requireStudentSessionAsync();
  if (!reg) return;
  const roll = studentRollKey(reg);

  try {
    if (await studentHasActiveLeave(roll)) {
      window.location.replace("dashboard.html");
      return;
    }
  } catch (error) {
    console.error("Outpass access verification error:", error);
    window.alert("Unable to verify your leave status. Outpass Application remains locked.");
    window.location.replace("dashboard.html");
    return;
  }

  document.body.inert = false;
  wireStudentLogout();

  const nameInput = document.getElementById("outpassStudentName");
  const rollInput = document.getElementById("outpassRollNumber");
  const roomInput = document.getElementById("outpassRoomNumber");
  const fromDateInput = document.getElementById("fromDate");
  const outTimeInput = document.getElementById("outTime");
  const returnInput = document.getElementById("returnTime");
  const purposeInput = document.getElementById("outpassPurpose");
  const proofInput = document.getElementById("proof");
  const submitBtn = document.getElementById("outpassSubmitBtn");
  const alertBox = document.getElementById("outpassAlert");

  if (nameInput) { nameInput.value = reg.name; nameInput.readOnly = true; }
  if (rollInput) { rollInput.value = roll; rollInput.readOnly = true; }
  if (roomInput) { roomInput.value = reg.room || "Not Allocated"; roomInput.readOnly = true; }

  // Check if pending outpass exists in backend.
  try {
    const res = await fetch(`${API_BASE_URL}/api/outpass/student/${encodeURIComponent(roll)}`);
    const data = await res.json();

    if (res.ok && data.success) {
      const pending = (data.outpasses || []).find(
        o => String(o.status).toLowerCase() === "pending"
      );

      if (pending) {
        showFormAlert(alertBox, "You already have a pending Outpass request awaiting Warden review.", "error");
        if (submitBtn) submitBtn.disabled = true;
        if (typeof window.lockOutpassProof === "function") {
          window.lockOutpassProof(pending.proof || "");
        }
      }
    }
  } catch (err) {
    console.warn("Could not check pending outpasses:", err);
  }

  if (!submitBtn) return;

  submitBtn.addEventListener("click", async (e) => {
    e.preventDefault();
    hideFormAlert(alertBox);

    const outDate = fromDateInput ? fromDateInput.value.trim() : "";
    const outTime = outTimeInput ? outTimeInput.value : "";
    const returnTime = returnInput ? returnInput.value : "";
    const purpose = purposeInput ? purposeInput.value.trim() : "";

    if (!outDate) {
      showFormAlert(alertBox, "Please select an Outpass date.", "error");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    if (!outTime) {
      showFormAlert(alertBox, "Please select an Out time.", "error");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    if (!purpose) {
      showFormAlert(alertBox, "Please enter a purpose for the outpass.", "error");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    if (!returnTime) {
      showFormAlert(alertBox, "Please select an expected return time.", "error");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Submitting...";

    try {
      const formData = new FormData();
      formData.append("student_id", roll);
      formData.append("name", reg.name);
      formData.append("roll_no", roll);
      formData.append("room_no", reg.room || "Not Allocated");
      formData.append("out_date", outDate);
      formData.append("out_time", outTime);
      formData.append("return_time", returnTime);
      formData.append("purpose", purpose);

      if (proofInput && proofInput.files && proofInput.files[0]) {
        formData.append("proof", proofInput.files[0]);
      }

      const res = await fetch(`${API_BASE_URL}/api/outpass`, {
        method: "POST",
        body: formData
      });

      const result = await res.json();

      if (!res.ok || !result.success) {
        throw new Error(result.message || "Failed to submit outpass request.");
      }

      showFormAlert(
        alertBox,
        "Outpass request submitted successfully! You will be notified once the Warden reviews it.",
        "success"
      );

      submitBtn.textContent = "Submitted";
      if (typeof window.lockOutpassProof === "function") {
        window.lockOutpassProof(result.outpass?.proof || proofInput?.files?.[0]?.name || "");
      }

      window.scrollTo({
        top: 0,
        behavior: "smooth"
      });

    } catch (err) {
      console.error("Outpass submit error:", err);
      showFormAlert(alertBox, err.message || "Unable to submit outpass request.", "error");
      submitBtn.disabled = false;
      submitBtn.textContent = "Submit Outpass";
    }
  });
}

/* ---------- Form alert helpers ---------- */
function showFormAlert(el, message, type) {
  if (!el) return;
  el.textContent = message;
  el.className = `form-alert show ${type}`;
}

function hideFormAlert(el) {
  if (!el) return;
  el.className = "form-alert";
}

/* ============================================================
   NOTIFICATIONS (my-notifications.html)
   ============================================================ */
async function initStudentNotifications() {
  const reg = await requireStudentSessionAsync();
  if (!reg) return;
  const roll = studentRollKey(reg);
  wireStudentLogout();

  const list = document.getElementById("notifList");
  if (!list) return;

  async function render() {
    list.innerHTML = `<p style="color:#666;text-align:center;padding:20px 0;">Loading notifications...</p>`;

    try {
      const res = await fetch(`${API_BASE_URL}/api/notifications?roll=${encodeURIComponent(roll)}&audience=student`);
      const data = await res.json();

      const items = (data.notifications || []).sort(
        (a, b) => new Date(b.time) - new Date(a.time)
      );

      if (items.length === 0) {
        list.innerHTML = `<p style="color:#666;text-align:center;padding:30px 0;">No notifications yet.</p>`;
        return;
      }

      list.innerHTML = items.map((n) => {
        const d = new Date(n.time);
        const isUnread = String(n.read).toLowerCase() === "false";

        return `
        <div class="notif-item ${isUnread ? "unread" : ""}" data-id="${n.id}">
          <div class="notif-item-top">
            <h4>${n.title || "Notification"}</h4>
            <span class="notif-status">${isUnread ? "Unread" : "Read"}</span>
          </div>
          <p class="notif-text">${n.text}</p>
          <div class="notif-meta">
            <span>${d.toLocaleDateString("en-IN")}</span>
            <span>${d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</span>
          </div>
        </div>`;
      }).join("");

      list.querySelectorAll(".notif-item").forEach((el) => {
        el.addEventListener("click", async () => {
          const notifId = el.dataset.id;
          await fetch(`${API_BASE_URL}/api/notifications/${notifId}/read`, {
            method: "PATCH"
          });
          render();
        });
      });

    } catch (err) {
      console.error("Student notifications error:", err);
      list.innerHTML = `<p style="color:#c00;text-align:center;padding:20px 0;">Failed to load notifications.</p>`;
    }
  }

  render();
}

/* ============================================================
   HISTORY (history.html) - With Token Number & Status Support
   ============================================================ */
async function initStudentHistory() {
  const reg = await requireStudentSessionAsync();
  if (!reg) return;
  const roll = studentRollKey(reg);
  wireStudentLogout();

  const tbody = document.getElementById("historyBody");
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#666;padding:25px;">Loading history...</td></tr>`;

  try {
    const [leaveRes, outpassRes] = await Promise.all([
      fetch(`${API_BASE_URL}/api/leave/student/${encodeURIComponent(roll)}`)
        .then(r => r.json())
        .catch(() => ({ leaves: [] })),
      fetch(`${API_BASE_URL}/api/outpass/student/${encodeURIComponent(roll)}`)
        .then(r => r.json())
        .catch(() => ({ outpasses: [] }))
    ]);

    const leaves = (leaveRes.leaves || []).map(l => ({
      action: "Leave",
      reason: l.reason,
      date: l.from_date || (l.created_at ? l.created_at.split("T")[0] : "—"),
      time: l.to_date ? `Until ${l.to_date}` : "—",
      status: l.status || "Pending",
      token: l.token_no || "",
      rejectionReason: l.rejection_reason || "",
      timestamp: l.created_at || ""
    }));

    const outpasses = (outpassRes.outpasses || []).map(o => ({
      action: "Outpass",
      reason: o.purpose,
      date: o.out_date || (o.created_at ? o.created_at.split("T")[0] : "—"),
      time: o.return_time ? `Return: ${o.return_time}` : (o.out_time || "—"),
      status: o.status || "Pending",
      token: o.token_no || "",
      rejectionReason: o.rejection_reason || "",
      timestamp: o.created_at || ""
    }));

    const records = [...leaves, ...outpasses].sort(
      (a, b) => new Date(b.timestamp) - new Date(a.timestamp)
    );

    if (records.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#666;padding:25px;">No activity yet.</td></tr>`;
      return;
    }

    const statusClass = {
      Approved: "approved",
      Pending: "pending",
      Rejected: "rejected"
    };

    tbody.innerHTML = records.map((r, i) => {
      let statusHtml = `<span class="badge ${statusClass[r.status] || "pending"}">${r.status || "—"}</span>`;

      if (r.status === "Approved" && r.token) {
        statusHtml += `<div style="font-size:11px;font-weight:700;color:#0B3D91;margin-top:4px;"><i class="fa-solid fa-ticket"></i> Token: ${r.token}</div>`;
      } else if (r.status === "Rejected" && r.rejectionReason) {
        statusHtml += `<div style="font-size:11px;color:#991B1B;margin-top:4px;">Reason: ${r.rejectionReason}</div>`;
      }

      return `
        <tr>
          <td>${i + 1}</td>
          <td><strong>${r.action}</strong><br><span style="font-size:11px;color:#666;">${r.reason || ""}</span></td>
          <td>${r.date}</td>
          <td>${r.time}</td>
          <td>${statusHtml}</td>
        </tr>`;
    }).join("");

  } catch (err) {
    console.error("Student history error:", err);
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#c00;padding:25px;">Unable to load history.</td></tr>`;
  }
}

/* ============================================================
   PROFILE (my-profile.html)
   ============================================================ */
async function initStudentProfile() {
  const reg = await requireStudentSessionAsync();
  if (!reg) return;
  const roll = studentRollKey(reg);
  wireStudentLogout();

  const fields = {
    profileName: reg.name,
    profileRoll: roll,
    profileDept: reg.dept,
    profileYear: reg.year,
    profilePhone: reg.phone,
    profileEmail: reg.email,
    profileParentPhone: reg.parentPhone,
    profileAddress: reg.address,
    profileRoom: reg.room
? `Room ${reg.room} (${getHostelBlockName(reg.block || reg.room[0])})`      : "Not Allocated"
  };

  Object.keys(fields).forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.textContent = fields[id] || "—";
    }
  });

  const photoImg = document.getElementById("profilePhotoImg");

  if (photoImg) {
    const photoContainer = photoImg.parentElement;
    photoContainer.removeAttribute("data-photo-state");
    photoImg.hidden = false;
    photoImg.alt = `${reg.name} profile photo`;
    photoImg.onerror = () => {
      photoImg.onerror = null;
      photoImg.src = DEFAULT_STUDENT_PHOTO;
    };
    photoImg.src = getStudentPhotoUrl(reg.passportPhoto) || DEFAULT_STUDENT_PHOTO;
  }
}

/* ============================================================
   Auto-init on page load
   ============================================================ */
document.addEventListener("DOMContentLoaded", () => {
  if (document.getElementById("studentWelcomeName")) initStudentDashboard();
  document.querySelectorAll('a[href="leaveform.html"]').forEach(link => {
    link.addEventListener("click", event => {
      event.preventDefault();
      navigateToLeaveForm();
    });
  });
  document.querySelectorAll('a[href="outpass.html"]').forEach(link => {
    link.addEventListener("click", event => {
      event.preventDefault();
      navigateToOutpassForm();
    });
  });
  if (document.getElementById("leaveSubmitBtn")) initLeaveForm();
  if (document.getElementById("outpassSubmitBtn")) initOutpassForm();
  if (document.getElementById("notifList")) initStudentNotifications();
  if (document.getElementById("historyBody")) initStudentHistory();
  if (document.getElementById("profileName")) initStudentProfile();
});
