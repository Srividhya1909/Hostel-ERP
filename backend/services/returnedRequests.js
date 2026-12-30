const path = require("path");
const { readCSV } = require("./csvService");

const movementsCsv = path.join(__dirname, "../database/movements.csv");
const clean = value => String(value || "").trim().toLowerCase();

// Gives back a function that answers: has this request's student come back IN?
async function returnedChecker(requestType) {
    const movements = await readCSV(movementsCsv);
    return request => movements.some(m =>
        clean(m.request_type) === requestType &&
        clean(m.status) === "in" &&
        clean(m.request_id) === clean(request.id) &&
        clean(m.roll_no) === clean(request.roll_no)
    );
}

module.exports = { returnedChecker };