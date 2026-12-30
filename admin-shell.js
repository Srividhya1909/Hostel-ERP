/* ============================================================
   admin-shell.js
   Shared shell for every Admin page: session guard, sidebar,
   topbar, clock, logout.

   This is a deliberate sibling of warden_dashboard.js rather
   than a modification of it — the Warden Portal's shell,
   NAV_ITEMS and WARDEN identity stay exactly as they are.
   Both shells reuse the same warden_dashboard.css classes, so
   the Admin Portal looks and feels identical, without
   duplicating or overriding any Warden-facing behaviour.

   Data flows one way here: this file only ever READS from
   students.js / registrations.js / rooms.js (the real,
   already-existing data layer) — it never approves, rejects,
   or otherwise mutates a request. That keeps the Admin role
   strictly read-only for the approval workflow, exactly as
   specified.
   ============================================================ */

const ADMIN_NAV_ITEMS = [
  { key: "dashboard", label: "Dashboard", icon: "fa-gauge-high", href: "admin-dashboard.html" },
  { key: "profile", label: "My Profile", icon: "fa-user", href: "admin-profile.html" },
  { key: "students", label: "Students", icon: "fa-users", href: "admin-students.html" },
  { key: "departments", label: "Department Management", icon: "fa-building-columns", href: "admin-departments.html" },
  { key: "wardens", label: "Wardens", icon: "fa-user-tie", href: "admin-wardens-management.html" },
  { key: "approvals", label: "Warden Approvals", icon: "fa-user-check", href: "admin-warden-approvals.html", badgeId: "navPendingWardens" },
  { key: "security", label: "Gate Staff", icon: "fa-shield-halved", href: "admin-gate-staff.html" },
  { key: "rooms", label: "Hostel Infrastructure", icon: "fa-bed", href: "admin-rooms-management.html" },
  { key: "grievances", label: "Grievance Management", icon: "fa-triangle-exclamation", href: "admin-grievances.html" },
  { key: "reports", label: "Reports & Analytics", icon: "fa-chart-column", href: "admin-reports.html" },
  { key: "audit", label: "Audit Logs", icon: "fa-clipboard-list", href: "admin-audit-logs.html" }
];

/* ---------------------------------------------------------
   Session
   --------------------------------------------------------- */
function getLoggedInAdminId() {
  return localStorage.getItem(STORE_KEYS.adminSession);
}
function getLoggedInAdmin() {
  const id = getLoggedInAdminId();
  if (!id) return null;
  const admin = getStore(STORE_KEYS.admins)[id];
  return admin ? { ...admin, adminId: id } : null;
}

/* Every admin page (except login/register) calls this first.
   No session -> straight back to Admin Login. */
function requireAdminSession() {
  const admin = getLoggedInAdmin();
  if (!admin) {
    window.location.href = "admin-login.html";
    return null;
  }
  return admin;
}

async function adminLogout() {
  try {
    const apiBase = (window.location.port === "3000") ? "" : "http://localhost:3000";
    await fetch(`${apiBase}/api/admin-management/audit/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-id": localStorage.getItem(STORE_KEYS.adminSession) || "" },
      body: JSON.stringify({ action: "LOGOUT" })
    });
  } catch (e) { console.error("Admin logout audit error:", e); }
  localStorage.removeItem(STORE_KEYS.adminSession);
  sessionStorage.removeItem("loggedInAdmin");
  window.location.href = "admin-login.html";
}

/* ---------------------------------------------------------
   Sidebar + Topbar
   --------------------------------------------------------- */
function renderAdminSidebar(active) {
  const items = ADMIN_NAV_ITEMS.map((item) => `
    <a href="${item.href}" class="nav-item ${active === item.key ? "active" : ""}">
      <i class="fa-solid ${item.icon}"></i>
      <span>${item.label}</span>
      ${item.badgeId ? `<span class="nav-badge" id="${item.badgeId}" style="display:none;">0</span>` : ""}
    </a>`).join("");

  return `
    <aside class="sidebar" id="sidebar">
      <i class="fa-solid fa-xmark sidebar-close" id="sidebarClose"></i>
      <div class="sidebar-brand">
        <div class="brand-logo"><img src="images/logo.png" alt="College Logo"></div>
        <div class="brand-text">
          <h1>HostelERP</h1>
          <span>Admin Portal</span>
        </div>
      </div>
      <nav class="sidebar-nav">${items}</nav>
      <div class="sidebar-footer">
        <a href="#" class="nav-item" id="logoutBtn">
          <i class="fa-solid fa-right-from-bracket"></i>
          <span>Logout</span>
        </a>
      </div>
    </aside>
    <div class="sidebar-backdrop" id="sidebarBackdrop"></div>
  `;
}

function renderAdminTopbar(admin, showSearch = true) {
  return `
    <header class="topbar">
      <div class="topbar-left">
        <i class="fa-solid fa-bars menu-toggle" id="menuToggle"></i>
        ${showSearch ? `
        <div class="search-box">
          <i class="fa-solid fa-magnifying-glass"></i>
          <input type="text" id="globalSearch" placeholder="Search students by name or roll number...">
        </div>` : ""}
      </div>
      <div class="topbar-right">
        <div class="topbar-clock">
          <div class="time" id="clockTime">--:--</div>
          <div class="date" id="clockDate">-- --- ----</div>
        </div>
        <a href="admin-profile.html" class="warden-chip" aria-label="Open admin profile" style="color:inherit;text-decoration:none;">
          <div class="warden-avatar">${initials(admin.name || "Admin")}</div>
          <div>
            <div class="name">${admin.name || "Admin"}</div>
            <div class="role">Administrator</div>
          </div>
        </a>
      </div>
    </header>
  `;
}

function wireAdminLogout() {
  const btn = document.getElementById("logoutBtn");
  if (!btn) return;
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    openConfirmModal({
      title: "Log out?",
      message: "You'll need to sign back in to access the Admin dashboard.",
      confirmLabel: "Log Out",
      confirmClass: "btn-danger",
      onConfirm: () => {
        showToast("info", "Logged out", "Redirecting to Admin Login...");
        setTimeout(adminLogout, 900);
      }
    });
  });
}
function wireAdminProfile() {
  const chip = document.querySelector(".warden-chip");
  if (!chip) return;
  chip.style.cursor = "pointer";
  chip.title = "View profile";

  chip.addEventListener("click", async () => {
    const apiBase = (window.location.port === "3000") ? "" : "http://localhost:3000";
    let admin;
    try {
      const res = await fetch(`${apiBase}/api/admin-management/me`, {
        headers: { "x-admin-id": getLoggedInAdminId() || "" }
      });
      if (!res.ok) throw new Error("Request failed");
      admin = (await res.json()).admin;
    } catch (e) {
      showToast("error", "Could not load profile", "Please check the server.");
      return;
    }

    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:0;z-index:2000;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:20px;";
    const card = document.createElement("div");
    card.style.cssText = "background:var(--card-bg,#fff);border-radius:14px;padding:22px;width:min(420px,100%);";

    const heading = document.createElement("h3");
    heading.textContent = "Admin Profile";
    card.appendChild(heading);

    [["Name", admin.full_name], ["Admin ID", admin.admin_id], ["Designation", admin.designation],
     ["Shift", admin.shift], ["Email", admin.email], ["Phone", admin.phone_no], ["Status", admin.status]]
      .forEach(([label, value]) => {
        const row = document.createElement("p");
        row.style.margin = "10px 0";
        row.textContent = `${label}: ${value || "-"}`;
        card.appendChild(row);
      });
const edit = document.createElement("button");
edit.type = "button";
edit.textContent = "Edit";
edit.style.cssText = "margin:8px 8px 0 0;padding:8px 16px;border-radius:8px;background:#2563eb;color:#fff;cursor:pointer;";
edit.onclick = () => {
  edit.remove();
  const inputs = {};
  const rows = card.querySelectorAll("p");
  // Row positions: 0 Name, 2 Designation, 3 Shift, 5 Phone
  [[0, "full_name", "Name"], [2, "designation", "Designation"],
   [3, "shift", "Shift"], [5, "phone_no", "Phone"]].forEach(([i, key, label]) => {
    const input = document.createElement("input");
    input.value = admin[key] || "";
    input.style.cssText = "display:block;width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:8px;";
    rows[i].textContent = label;
    rows[i].appendChild(input);
    inputs[key] = input;
  });

  const save = document.createElement("button");
  save.type = "button";
  save.textContent = "Save";
  save.style.cssText = edit.style.cssText;
  save.onclick = async () => {
    const changes = {};
    Object.keys(inputs).forEach(key => changes[key] = inputs[key].value);
    try {
      const res = await fetch(`${apiBase}/api/admin-management/me`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "x-admin-id": getLoggedInAdminId() || "" },
        body: JSON.stringify(changes)
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message);
      overlay.remove();
      showToast("success", "Profile updated", "");
    } catch (e) {
      showToast("error", "Could not save", e.message);
    }
  };
  card.insertBefore(save, close);
};
card.appendChild(edit);
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "Close";
    close.style.cssText = "margin-top:8px;padding:8px 16px;border-radius:8px;background:#2563eb;color:#fff;cursor:pointer;";
    close.onclick = () => overlay.remove();
    card.appendChild(close);

    overlay.addEventListener("click", e => { if (e.target === overlay) overlay.remove(); });
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  });
}
/* Reuses wireMobileSidebar / wireDarkMode / startClock / refreshNotifBadges
   from warden_dashboard.js — those helpers are generic UI utilities, not
   tied to the Warden role, so admin pages load that file purely for them. */
function initAdminShell(activePage, options = {}) {
  const admin = requireAdminSession();
  if (!admin) return null;

  document.body.classList.remove("dark");
  document.documentElement.style.removeProperty("background");

  const sidebarRoot = document.getElementById("sidebar-root");
  const topbarRoot = document.getElementById("topbar-root");
  if (sidebarRoot) sidebarRoot.innerHTML = renderAdminSidebar(activePage);
  if (topbarRoot) topbarRoot.innerHTML = renderAdminTopbar(admin, options.showSearch !== false);

  wireMobileSidebar();
  startClock();
  wireAdminLogout();
  wireAdminProfile();

  /* Student-notification badge helper only exists on pages that also load
     students.js, so it is called defensively here. */
  if (typeof refreshNotifBadges === "function") {
    try { refreshNotifBadges(); } catch (e) { /* no notification store on admin pages */ }
  }

  const globalSearch = document.getElementById("globalSearch");
  if (globalSearch) {
    globalSearch.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.value.trim()) {
        window.location.href = `students.html?q=${encodeURIComponent(e.target.value.trim())}`;
      }
    });
  }

  refreshAdminBadges();

  hideLoader();
  return admin;
}

/* Sidebar badge: how many warden registrations are awaiting approval. */
async function refreshAdminBadges() {
  const badge = document.getElementById("navPendingWardens");
  if (!badge) return;
  try {
    const apiBase = (window.location.port === "3000") ? "" : "http://localhost:3000";
    const res = await fetch(`${apiBase}/api/admin-management/warden-approvals`, {
      headers: { "x-admin-id": localStorage.getItem(STORE_KEYS.adminSession) || "" }
    });
    const body = await res.json();
    const count = (body && body.pending) ? body.pending.length : 0;
    badge.style.display = count > 0 ? "inline-flex" : "none";
    badge.textContent = count > 99 ? "99+" : count;
  } catch (e) {
    badge.style.display = "none";
  }
}
