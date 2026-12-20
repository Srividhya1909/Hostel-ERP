const path = require("path");
const { readCSV, writeCSV } = require("../services/csvService");
const { notificationHeaders } = require("../services/dbInit");
const { withLock } = require("../services/asyncLock");
const {
    hasEarlyReturnNotificationForLeave,
    isStudentOutOnOutpass
} = require("./leaveController");

const notifCsv = path.join(__dirname, "../database/notifications.csv");
const leaveCsv = path.join(__dirname, "../database/leave_requests.csv");

function parseLeaveDate(value) {
    const raw = String(value || "").trim();
    let match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);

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

    return null;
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

// GET /api/notifications
const getNotifications = async (req, res) => {
    try {
        const { audience, roll, read } = req.query;
        let notifs = await readCSV(notifCsv);
        const wardenAudience = String(audience || "").toLowerCase() === "warden";

        if (audience) {
            notifs = notifs.filter(n => String(n.audience || "").toLowerCase() === audience.toLowerCase());
        }
        const targetRoll = wardenAudience && req.warden
            ? String(req.warden.employee_id || "").toLowerCase()
            : String(roll || "").toLowerCase();
        if (targetRoll) {
            notifs = notifs.filter(n =>
                String(n.roll || "").toLowerCase() === targetRoll ||
                String(n.audience || "").toLowerCase() === "all" ||
                (wardenAudience && !String(n.roll || "").trim())
            );
        }
        if (read !== undefined) {
            notifs = notifs.filter(n => String(n.read || "false").toLowerCase() === String(read).toLowerCase());
        }

        // Sort latest first
        notifs.sort((a, b) => new Date(b.time || 0) - new Date(a.time || 0));

        return res.status(200).json({
            success: true,
            total: notifs.length,
            notifications: notifs
        });
    } catch (error) {
        console.error("Get notifications error:", error);
        return res.status(500).json({ success: false, message: "Server Error" });
    }
};

// POST /api/notifications
const createNotification = async (req, res) => {
    try {
        const { type, title, text, roll, audience, leave_id } = req.body;
        if (!text) {
            return res.status(400).json({ success: false, message: "Notification text is required." });
        }

        let earlyReturnLeave = null;
        const isEarlyReturnNotification =
            String(title || "").trim().toLowerCase() === "early return notification";

        if (isEarlyReturnNotification) {
            if (!leave_id || !roll) {
                return res.status(400).json({
                    success: false,
                    message: "A valid approved leave is required for an early return notification."
                });
            }

            const leaves = await readCSV(leaveCsv);
            earlyReturnLeave = leaves.find(item =>
                String(item.id || "") === String(leave_id) &&
                (
                    String(item.student_id || "").toLowerCase() === String(roll).toLowerCase() ||
                    String(item.roll_no || "").toLowerCase() === String(roll).toLowerCase()
                )
            );

            if (
                !earlyReturnLeave ||
                String(earlyReturnLeave.status || "").toLowerCase() !== "approved" ||
                !isLeaveCurrentlyActive(earlyReturnLeave)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Early return is available only during an approved leave period."
                });
            }

            const leaveIdLine = String(text)
                .split(/\r?\n/)
                .find(line => /^leave id\s*:/i.test(line));
            if (
                !leaveIdLine ||
                leaveIdLine.slice(leaveIdLine.indexOf(":") + 1).trim() !== String(earlyReturnLeave.id)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "The notification must include the correct leave ID."
                });
            }

            if (await isStudentOutOnOutpass([roll, earlyReturnLeave.student_id, earlyReturnLeave.roll_no])) {
                return res.status(403).json({
                    success: false,
                    message: "Leave actions are unavailable while you are outside the hostel. A Gatekeeper must scan your return QR code first."
                });
            }
        }

        const create = async () => {
            const notifs = await readCSV(notifCsv);
            if (
                earlyReturnLeave &&
                hasEarlyReturnNotificationForLeave(notifs, earlyReturnLeave)
            ) {
                return { duplicate: true };
            }

            const nextId = String(notifs.reduce((max, n) => Math.max(max, parseInt(n.id || 0)), 0) + 1);
            const newNotif = {
                id: nextId,
                type: type || "info",
                title: title || "",
                text: text,
                time: new Date().toISOString(),
                read: "false",
                roll: earlyReturnLeave
                    ? earlyReturnLeave.roll_no || earlyReturnLeave.student_id
                    : roll || "",
                audience: earlyReturnLeave ? "warden" : audience || "all"
            };

            notifs.unshift(newNotif);
            await writeCSV(notifCsv, notificationHeaders, notifs);
            return { notification: newNotif };
        };

        const result = await withLock(notifCsv, create);

        if (result.duplicate) {
            return res.status(409).json({
                success: false,
                message: "An Early Return Notification has already been submitted for this leave."
            });
        }

        return res.status(201).json({
            success: true,
            message: "Notification created successfully.",
            notification: result.notification
        });
    } catch (error) {
        console.error("Create notification error:", error);
        return res.status(500).json({ success: false, message: "Server Error" });
    }
};

// PATCH /api/notifications/:id/read
const markAsRead = async (req, res) => {
    try {
        return await withLock(notifCsv, async () => {
            const { id } = req.params;
            const notifs = await readCSV(notifCsv);
            const idx = notifs.findIndex(n => String(n.id) === String(id));

            if (idx !== -1) {
                const notification = notifs[idx];
                if (String(notification.audience || "").toLowerCase() === "warden") {
                    if (!req.warden) {
                        return res.status(401).json({
                            success: false,
                            message: "Warden authentication required."
                        });
                    }

                    if (
                        String(notification.roll || "").trim() &&
                        String(notification.roll).toLowerCase() !==
                            String(req.warden.employee_id || "").toLowerCase()
                    ) {
                        return res.status(403).json({
                            success: false,
                            message: "This notification belongs to another Warden."
                        });
                    }
                }

                notifs[idx].read = "true";
                await writeCSV(notifCsv, notificationHeaders, notifs);
            }

            return res.status(200).json({
                success: true,
                message: "Notification marked as read."
            });
        });
    } catch (error) {
        console.error("Mark notification read error:", error);
        return res.status(500).json({ success: false, message: "Server Error" });
    }
};

// PATCH /api/notifications/read-all
const markAllAsRead = async (req, res) => {
    try {
        return await withLock(notifCsv, async () => {
            const { audience, roll } = req.body;
            let notifs = await readCSV(notifCsv);
            const wardenAudience = String(audience || "").toLowerCase() === "warden";
            if (wardenAudience && !req.warden) {
                return res.status(401).json({
                    success: false,
                    message: "Warden authentication required."
                });
            }
            const targetRoll = wardenAudience
                ? String(req.warden.employee_id || "").toLowerCase()
                : String(roll || "").toLowerCase();

            notifs = notifs.map(n => {
                if (audience && String(n.audience).toLowerCase() !== audience.toLowerCase()) return n;
                if (
                    targetRoll &&
                    String(n.roll || "").toLowerCase() !== targetRoll &&
                    !(wardenAudience && !String(n.roll || "").trim())
                ) return n;
                return { ...n, read: "true" };
            });

            await writeCSV(notifCsv, notificationHeaders, notifs);

            return res.status(200).json({
                success: true,
                message: "All notifications marked as read."
            });
        });
    } catch (error) {
        console.error("Mark all read error:", error);
        return res.status(500).json({ success: false, message: "Server Error" });
    }
};

module.exports = {
    getNotifications,
    createNotification,
    markAsRead,
    markAllAsRead
};
