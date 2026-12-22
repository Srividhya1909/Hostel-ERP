
/* ============================================================
   students.js
   Core data layer for the Warden ERP portal.
   Connected directly to the Node.js Express REST APIs.
   ============================================================ */

const STU_API_BASE = (window.location.port === "3000")
  ? ""
  : "http://localhost:3000";

/* ---------- Warden Authentication Helper ---------- */

function wardenFetch(url, options = {}) {
  const token = sessionStorage.getItem("wardenAuthToken");

  if (!token) {
    return fetch(url, options);
  }

  return fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`
    }
  });
}

let backendStudents = [];
let backendNotifications = [];

/* ---------- Date & Time formatting helpers ---------- */

function fmtDateTime(d) {
  if (!d) return "—";

  const dateObj = typeof d === "string" ? new Date(d) : d;

  return dateObj.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function fmtDate(d) {
  if (!d) return "—";

  const dateObj = typeof d === "string" ? new Date(d) : d;

  return isNaN(dateObj.getTime())
    ? String(d)
    : dateObj.toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric"
      });
}

function fmtTime(d) {
  if (!d) return "—";

  const dateObj = typeof d === "string" ? new Date(d) : d;

  return isNaN(dateObj.getTime())
    ? String(d)
    : dateObj.toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit"
      });
}

/* ---------- Persistence / API Layer ---------- */

async function fetchStudentsFromBackend() {
  try {
    const wardenToken = sessionStorage.getItem("wardenAuthToken");

    const res = wardenToken
      ? await fetch(`${STU_API_BASE}/api/students/warden-list`, {
          headers: {
            Authorization: `Bearer ${wardenToken}`
          }
        })
      : await fetch(`${STU_API_BASE}/api/students`);

    const data = await res.json();

    if (!res.ok || !data.success) {
      throw new Error(data.message || "Failed to load students");
    }

    backendStudents = (data.students || []).map((s, idx) => ({
      id: idx + 1,
      admissionNo: s.admission_no || "",
      roll: s.roll_no || s.admission_no || "",
      name: s.full_name || "",
      gender: s.gender || "",
      email: s.email || "",
      phone: s.phone_no || "",
      dept: s.department || "",
      year: s.year || "",
      parentPhone: s.parents_phone || "",
      address: s.address || "",
      room: s.room_no || "",
      block: s.room_no ? s.room_no[0] : "",
      floor: s.room_no && s.room_no.length > 1
        ? s.room_no[1]
        : "",
      status: s.status || "Approved",
      hostelStatus: s.room_no
        ? "In Hostel"
        : "Waiting For Allocation",
      hostellerType: String(s.roll_no || "").trim()
        ? "Senior"
        : "Fresher",
      passportPhoto: s.passport_photo || "",
      registeredAt: s.created_at || ""
    }));

    return backendStudents;

  } catch (err) {
    console.error("fetchStudentsFromBackend error:", err);
    backendStudents = [];
    return [];
  }
}

/* ---------- Warden Notifications ---------- */

async function fetchNotificationsFromBackend() {
  try {
    const roll = encodeURIComponent(WARDEN.empId);

    const res = await wardenFetch(
      `${STU_API_BASE}/api/notifications?audience=warden&roll=${roll}`
    );

    const data = await res.json();

    if (!res.ok || !data.success) {
      throw new Error(
        data.message || "Failed to load notifications"
      );
    }

    return cacheWardenNotifications(
      data.notifications || []
    );

  } catch (err) {
    console.error("fetchNotificationsFromBackend error:", err);
    backendNotifications = [];
    return [];
  }
}

function cacheWardenNotifications(notifications) {
  backendNotifications = notifications.map(n => ({
    id: String(n.id),
    type: n.type || "info",
    title: n.title || "",
    text: n.text || "",
    time: n.time || new Date().toISOString(),
    read: String(n.read).toLowerCase() === "true",
    roll: n.roll || "",
    audience: n.audience || "warden"
  }));

  return backendNotifications;
}

/* ---------- Data Access Functions ---------- */

function getStudents() {
  return backendStudents;
}

function getNotifications() {
  return backendNotifications;
}

/* ---------- Mark Single Notification as Read ---------- */

async function markNotificationRead(id) {
  try {
    const response = await wardenFetch(
      `${STU_API_BASE}/api/notifications/${encodeURIComponent(id)}/read?audience=warden`,
      {
        method: "PATCH"
      }
    );

    const result = await response.json().catch(() => ({}));

    if (!response.ok || !result.success) {
      throw new Error(
        result.message || "Failed to mark notification as read."
      );
    }

    const idx = backendNotifications.findIndex(
      n => String(n.id) === String(id)
    );

    if (idx !== -1) {
      backendNotifications[idx].read = true;
    }

  } catch (e) {
    console.warn("Could not mark notification read:", e);
  }
}

/* ---------- Mark All Notifications as Read ---------- */

async function markAllNotificationsRead() {
  try {
    const response = await wardenFetch(
      `${STU_API_BASE}/api/notifications/read-all`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          audience: "warden",
          roll: WARDEN.empId
        })
      }
    );

    const result = await response.json().catch(() => ({}));

    if (!response.ok || !result.success) {
      throw new Error(
        result.message || "Failed to mark notifications as read."
      );
    }

    backendNotifications.forEach(n => {
      n.read = true;
    });

  } catch (e) {
    console.warn("Could not mark all notifications read:", e);
  }
}

/* ---------- Notification Count ---------- */

function unreadNotificationCount() {
  return backendNotifications.filter(
    n => !n.read
  ).length;
}

/* ---------- Warden Profile Object ---------- */

const loggedInWarden = JSON.parse(
  sessionStorage.getItem("loggedInWarden") || "null"
);

const WARDEN = loggedInWarden
  ? {
      empId: loggedInWarden.employee_id || "WRD101",
      name: loggedInWarden.full_name || "Arun Kumar",
      email: loggedInWarden.email || "arun.warden@amjaincollege.edu",
      phone: loggedInWarden.phone_no || "9000000101",
      shift: loggedInWarden.shift || "Shift 1",
      department: loggedInWarden.department || "Hostel Administration",
      hostelBlock: "All Blocks",
      avatarInitials: (loggedInWarden.full_name || "Arun Kumar")
        .split(" ")
        .map(word => word[0])
        .join("")
        .toUpperCase()
    }
  : {
      empId: "WRD101",
      name: "Arun Kumar",
      email: "arun.warden@amjaincollege.edu",
      phone: "9000000101",
      shift: "Shift 1",
      department: "Hostel Administration",
      hostelBlock: "All Blocks",
      avatarInitials: "AK"
    };

/* ---------- Initial Background Load ---------- */

Promise.all([
  fetchStudentsFromBackend(),
  fetchNotificationsFromBackend()
]).then(() => {
  if (typeof refreshNotifBadges === "function") {
    refreshNotifBadges();
  }
});
