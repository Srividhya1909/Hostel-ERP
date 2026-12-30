/* ============================================================
   registrations.js
   Data layer for the Registration Approval workflow.
   Connected to Node.js Express REST APIs & CSV persistence.
   ============================================================ */

const REG_API_BASE = window.location.port === "3000"
    ? ""
    : ["localhost", "127.0.0.1"].includes(window.location.hostname)
        ? "http://localhost:3000"
        : window.location.origin;

let backendRegistrations = [];

function updateRegistrationYears() {
    const deptSelect = document.getElementById("regDept");
    const yearSelect = document.getElementById("regYear");

    if (!deptSelect || !yearSelect) return;

    const department = deptSelect.value.trim().toLowerCase();

    const isMasters = /\b(master|masters|m\.?sc|m\.?ca|m\.?com|m\.?a|m\.?tech|mba)\b/i.test(department);

    const years = isMasters
        ? ["1st Year", "2nd Year"]
        : ["1st Year", "2nd Year", "3rd Year"];

    yearSelect.replaceChildren(
        new Option("Select year", "")
    );

    years.forEach(year => {
        yearSelect.add(new Option(year, year));
    });

    yearSelect.value = "";
}

async function loadRegistrationDepartments() {
    const select = document.getElementById("regDept");
    const message = document.getElementById("departmentLoadMessage");

    if (!select) return;

    select.addEventListener("change", updateRegistrationYears);

    select.disabled = true;
    select.replaceChildren(new Option("Loading departments...", ""));
    if (message) message.textContent = "Loading available departments...";

    try {
        const response = await fetch(`${REG_API_BASE}/api/students/departments`);
        const result = await response.json();
        if (!response.ok || !result.success) {
            throw new Error(result.message || "Unable to load departments.");
        }

        const departments = (result.departments || []).filter(department =>
            String(department.status || "").trim().toLowerCase() === "active" &&
            String(department.department_name || "").trim()
        );
        select.replaceChildren(new Option("Select department", ""));
        departments.forEach(department => {
            const name = String(department.department_name).trim();
            select.add(new Option(name, name));
        });
        select.disabled = departments.length === 0;
        if (message) {
            message.textContent = departments.length
                ? ""
                : "No active departments are currently available.";
        }
        if (!departments.length) {
            select.options[0].textContent = "No active departments available";
        }
    } catch (error) {
        console.error("Failed to load departments:", error);
        select.replaceChildren(new Option("Unable to load departments", ""));
        select.disabled = true;
        if (message) {
            message.textContent = "Departments could not be loaded. Check your connection and refresh the page.";
        }
    }
}

async function fetchRegistrationsFromBackend() {
    try {
        const regToken = sessionStorage.getItem("wardenAuthToken");

        const response = regToken
            ? await fetch(`${REG_API_BASE}/api/students/warden-registrations`, {
                headers: {
                    "Authorization": `Bearer ${regToken}`
                }
            })
            : await fetch(`${REG_API_BASE}/api/registrations`);

        const result = await response.json();

        if (!response.ok || !result.success) {
            throw new Error(result.message || "Failed to load registrations.");
        }

        backendRegistrations = (result.students || []).map((student, index) => {
            const rollNo = student.roll_no || "";

            return {
                id: index + 1,

                // Keep both names for compatibility with existing frontend code.
                roll: rollNo,
                roll_no: rollNo,

                name: student.full_name || "",
                gender: student.gender || "",
                email: student.email || "",
                phone: student.phone_no || "",
                dept: student.department || "",
                year: student.year || "",
                parentPhone: student.parents_phone || student.parent_phone || "",
                address: student.address || "",
                idProof: student.id_proof || "",
                passportPhoto: student.passport_photo || "",
                room: student.room_no || "",
                hostellerType: rollNo.trim() ? "Senior" : "Fresher",
                status: student.status?.trim() || "Pending",
                approvedBy: student.approved_by || "",
                approvedDate: student.approved_date || "",
                registeredAt: student.created_at || "",
                rejectionReason: student.rejection_reason || ""
            };
        });

        return backendRegistrations;

    } catch (error) {
        console.error("Failed to fetch registrations:", error);
        backendRegistrations = [];
        return [];
    }
}

function getRegistrations() {
    return backendRegistrations;
}

function pendingRegistrationCount() {
    return getRegistrations().filter(
        r => String(r.status).toLowerCase() === "pending"
    ).length;
}

/* ---------- Notification helper ---------- */

async function addRegNotification(type, title, text, roll, audience) {
    try {
        await fetch(`${REG_API_BASE}/api/notifications`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                type,
                title,
                text,
                roll,
                audience
            })
        });

    } catch (e) {
        console.warn("Could not send notification:", e);
    }
}

/* ---------- Registration actions ---------- */

async function submitRegistration(data) {
    try {
        const formData = new FormData();

        formData.append("roll_no", data.roll || data.roll_no || "");
        formData.append("full_name", data.name || "");
        formData.append("gender", data.gender || "");
        formData.append("email", data.email || "");
        formData.append("phone_no", data.phone || "");
        formData.append("department", data.dept || "");
        formData.append("year", data.year || "");
        formData.append("parents_phone", data.parentPhone || "");
        formData.append("password", data.password || "");
        formData.append("address", data.address || "");
        formData.append("room_no", data.room || "");

        if (data.idProof) {
            formData.append("idProof", data.idProof);
        }

        if (data.passportPhoto) {
            formData.append("passportPhoto", data.passportPhoto);
        }

        const response = await fetch(`${REG_API_BASE}/api/students/register`, {
            method: "POST",
            body: formData
        });

        const result = await response.json();

        if (!response.ok || !result.success) {
            throw new Error(
                result.message || `Registration failed (HTTP ${response.status})`
            );
        }

        return result;

    } catch (error) {
        console.error("Registration error:", error);
        throw error;
    }
}

/* ---------- Registration lookup ---------- */

function findRegistration(id) {
    return getRegistrations().find(
        r =>
            r.id === Number(id) ||
            String(r.roll_no || "").toLowerCase() === String(id).toLowerCase()
    );
}

function findRegistrationByLoginId(loginId) {
    const q = String(loginId || "").trim().toLowerCase();

    if (!q) return null;

    return getRegistrations().find(r =>
        String(r.roll_no || r.roll || "").toLowerCase() === q ||
        String(r.email || "").toLowerCase() === q
    );
}

/* ---------- Approve registration ---------- */

async function approveSeniorRegistration(id) {
    try {
        const reg = findRegistration(id);

        if (!reg) {
            throw new Error("Registration not found.");
        }

        const rollNo = reg.roll_no || reg.roll;

        if (!rollNo) {
            throw new Error("Student Roll Number is missing.");
        }

        const loggedInWarden = JSON.parse(
            sessionStorage.getItem("loggedInWarden") || "null"
        );

        const token = sessionStorage.getItem("wardenAuthToken");

        const response = await fetch(
            `${REG_API_BASE}/api/students/${encodeURIComponent(rollNo)}/approve`,
            {
                method: "PATCH",

                headers: {
                    "Content-Type": "application/json",
                    ...(token
                        ? { "Authorization": `Bearer ${token}` }
                        : {})
                },

                body: JSON.stringify({
                    roll_no: rollNo,
                    room_no: reg.room || "",
                    approved_by:
                        loggedInWarden?.employee_id ||
                        loggedInWarden?.full_name ||
                        "Warden"
                })
            }
        );

        const result = await response.json();

        if (!response.ok || !result.success) {
            throw new Error(result.message || "Student approval failed.");
        }

        reg.status = "Approved";
        reg.roll = result.student?.roll_no || rollNo;
        reg.roll_no = result.student?.roll_no || rollNo;
        reg.room = result.student?.room_no || reg.room;

        await fetchRegistrationsFromBackend();

        return reg;

    } catch (error) {
        console.error("Student approval error:", error);
        throw error;
    }
}

/* ---------- Reject registration ---------- */

async function rejectRegistration(id, reason) {
    try {
        const reg = findRegistration(id);

        if (!reg) {
            throw new Error("Registration not found.");
        }

        const rollNo = reg.roll_no || reg.roll;

        if (!rollNo) {
            throw new Error("Student Roll Number is missing.");
        }

        const token = sessionStorage.getItem("wardenAuthToken");

        const response = await fetch(
            `${REG_API_BASE}/api/students/${encodeURIComponent(rollNo)}/reject`,
            {
                method: "PATCH",

                headers: {
                    "Content-Type": "application/json",
                    ...(token
                        ? { "Authorization": `Bearer ${token}` }
                        : {})
                },

                body: JSON.stringify({
                    reason: reason || "Rejected by Warden"
                })
            }
        );

        const result = await response.json();

        if (!response.ok || !result.success) {
            throw new Error(result.message || "Student rejection failed.");
        }

        reg.status = "Rejected";
        reg.rejectionReason = reason || "Rejected by Warden";

        await fetchRegistrationsFromBackend();

        return reg;

    } catch (error) {
        console.error("Student rejection error:", error);
        throw error;
    }
}

/* ---------- Sidebar registration badge ---------- */

function refreshRegBadge() {
    const count = pendingRegistrationCount();
    const badge = document.getElementById("sidebarRegBadge");

    if (badge) {
        badge.style.display = count > 0 ? "inline-flex" : "none";
        badge.textContent = count > 99 ? "99+" : count;
    }
}

/* ---------- Auto-fetch registrations on load ---------- */

fetchRegistrationsFromBackend().then(() => {
    refreshRegBadge();
});

loadRegistrationDepartments();