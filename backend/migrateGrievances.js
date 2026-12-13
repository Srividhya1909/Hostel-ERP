
const fs = require("fs");
const path = require("path");

const { readCSV, writeCSV } = require("./services/csvService");

const {
    GRIEVANCES_CSV,
    grievanceHeaders
} = require("./services/dbInit");

async function migrateGrievances() {
    try {
        if (!fs.existsSync(GRIEVANCES_CSV)) {
            console.log("grievances.csv not found.");
            return;
        }

        // Automatically create a backup before migration
        const backupPath = path.join(
            __dirname,
            "database",
            `grievances_backup_${Date.now()}.csv`
        );

        fs.copyFileSync(GRIEVANCES_CSV, backupPath);

        console.log("Backup created:", backupPath);

        const oldRecords = await readCSV(GRIEVANCES_CSV);

        const migratedRecords = oldRecords.map(row => {
            // New-format records were previously saved
            // under the old 13-column CSV header.
            const isNewFormat =
                ["room", "common_area"].includes(
                    String(row.room_no || "").trim()
                );

            if (isNewFormat) {
                return {
                    grievance_id: row.grievance_id || "",
                    location_type: row.room_no || "",
                    location_details: row.block || "",
                    room_no: row.floor || "",
                    block: row.amenity || "",
                    floor: row.issue_category || "",
                    amenity: row.description || "",
                    issue_category: row.severity || "",
                    description: row.inspection_date || "",
                    severity: row.submitted_by_name || "",
                    inspection_date: row.submitted_by_id || "",
                    submitted_by_name: row.submitted_at || "",
                    submitted_by_id: row.status || "",
                    submitted_at: row._13 || "",
                    status: row._14 || ""
                };
            }

            // Convert older 13-column Warden records.
            return {
                grievance_id: row.grievance_id || "",
                location_type: "room",
                location_details:
                    `Block ${row.block || ""} - Room ${row.room_no || ""}`,
                room_no: row.room_no || "",
                block: row.block || "",
                floor: row.floor || "",
                amenity: row.amenity || "",
                issue_category: row.issue_category || "",
                description: row.description || "",
                severity: row.severity || "",
                inspection_date: row.inspection_date || "",
                submitted_by_name: row.submitted_by_name || "",
                submitted_by_id: row.submitted_by_id || "",
                submitted_at: row.submitted_at || "",
                status: row.status || "Pending"
            };
        });

        await writeCSV(
            GRIEVANCES_CSV,
            grievanceHeaders,
            migratedRecords
        );

        console.log("Grievance migration completed!");
        console.log("Total records migrated:", migratedRecords.length);

    } catch (error) {
        console.error("Migration failed:", error);
    }
}

migrateGrievances();
