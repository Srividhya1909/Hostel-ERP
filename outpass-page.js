document.addEventListener("DOMContentLoaded", function () {
    const dateInput = document.getElementById("fromDate");
    const dateDisplay = document.getElementById("currentDateDisplay");
    const alertBox = document.getElementById("outpassAlert");
    const submitBtn = document.getElementById("outpassSubmitBtn");
    const proofInput = document.getElementById("proof");
    const uploadBox = document.getElementById("uploadBox");
    const chooseFileBtn = document.getElementById("chooseFileBtn");
    const selectedFile = document.getElementById("selectedFile");
    const selectedFileName = document.getElementById("selectedFileName");
    const clearProofBtn = document.getElementById("clearProofBtn");
    const returnTimeHelp = document.getElementById("returnTimeHelp");
    let proofSubmitted = false;

    function formatLocalDate(date) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");

        return {
            value: `${year}-${month}-${day}`,
            display: `${day}-${month}-${year}`
        };
    }

    function updateDateDisplay() {
        if (!dateInput.value) {
            dateDisplay.value = "";
            return;
        }

        const [year, month, day] = dateInput.value.split("-");
        dateDisplay.value = `${day}-${month}-${year}`;
    }

    if (dateInput) {
        const today = formatLocalDate(new Date());
        dateInput.value = today.value;
        updateDateDisplay();
    }

    function configureTimeSelection(prefix, timeInputId) {
        const hourSelect = document.getElementById(`${prefix}Hour`);
        const minuteSelect = document.getElementById(`${prefix}Minute`);
        const periodSelect = document.getElementById(`${prefix}Period`);
        const timeInput = document.getElementById(timeInputId);

        for (let hour = 1; hour <= 12; hour += 1) {
            const option = document.createElement("option");
            option.value = String(hour);
            option.textContent = String(hour).padStart(2, "0");
            hourSelect.appendChild(option);
        }

        for (let minute = 0; minute < 60; minute += 1) {
            const option = document.createElement("option");
            option.value = String(minute).padStart(2, "0");
            option.textContent = String(minute).padStart(2, "0");
            minuteSelect.appendChild(option);
        }

        function updateTimeValue() {
            if (!hourSelect.value || !minuteSelect.value || !periodSelect.value) {
                timeInput.value = "";
                return;
            }

            let hour = Number(hourSelect.value);

            if (periodSelect.value === "AM") {
                hour = hour === 12 ? 0 : hour;
            } else {
                hour = hour === 12 ? 12 : hour + 12;
            }

            timeInput.value = `${String(hour).padStart(2, "0")}:${minuteSelect.value}`;
        }

        hourSelect.addEventListener("change", updateTimeValue);
        minuteSelect.addEventListener("change", updateTimeValue);
        periodSelect.addEventListener("change", updateTimeValue);
    }

    configureTimeSelection("out", "outTime");
    configureTimeSelection("return", "returnTime");

    function timeToMinutes(timeValue) {
        if (!timeValue) return null;

        const [hours, minutes] = timeValue.split(":").map(Number);
        return (hours * 60) + minutes;
    }

    function validateReturnTime() {
        const outMinutes = timeToMinutes(document.getElementById("outTime").value);
        const returnMinutes = timeToMinutes(document.getElementById("returnTime").value);

        if (outMinutes === null || returnMinutes === null) {
            returnTimeHelp.textContent = "Expected return time must be later than out time on the same date.";
            returnTimeHelp.classList.remove("invalid");
            return true;
        }

        const isValid = returnMinutes > outMinutes;

        if (isValid) {
            returnTimeHelp.textContent = "Return time is valid for the selected out time.";
            returnTimeHelp.classList.remove("invalid");
        } else {
            returnTimeHelp.textContent = "Expected return time must be later than out time on the same date.";
            returnTimeHelp.classList.add("invalid");
        }

        return isValid;
    }

    ["outHour", "outMinute", "outPeriod", "returnHour", "returnMinute", "returnPeriod"]
        .forEach(function (selectId) {
            document.getElementById(selectId).addEventListener("change", validateReturnTime);
        });

    function showValidationMessage(message) {
        alertBox.textContent = message;
        alertBox.className = "form-alert show error";
        window.scrollTo({ top: 0, behavior: "smooth" });
    }

    if (submitBtn) {
        submitBtn.addEventListener("click", function (event) {
            const outTime = document.getElementById("outTime").value;
            const returnTime = document.getElementById("returnTime").value;

            if (!outTime || !returnTime) return;

            if (!validateReturnTime()) {
                event.preventDefault();
                event.stopImmediatePropagation();
                showValidationMessage("Expected return time must be later than out time on the same date.");
            }
        });
    }

    function updateSelectedFile() {
        const file = proofInput.files && proofInput.files[0];

        if (!file) {
            selectedFile.hidden = true;
            selectedFileName.textContent = "";
            return;
        }

        selectedFileName.textContent = file.name;
        selectedFile.hidden = false;
    }

    function lockSubmittedProof(filename) {
        proofSubmitted = true;
        clearProofBtn.disabled = true;
        chooseFileBtn.disabled = true;
        proofInput.disabled = true;

        if (filename) {
            selectedFileName.textContent = filename;
            selectedFile.hidden = false;
        }
    }

    window.lockOutpassProof = lockSubmittedProof;

    if (proofInput && uploadBox) {
        chooseFileBtn.addEventListener("click", function () {
            if (proofSubmitted) return;
            proofInput.click();
        });

        uploadBox.addEventListener("click", function (event) {
            if (!proofSubmitted && event.target !== chooseFileBtn) {
                proofInput.click();
            }
        });

        proofInput.addEventListener("change", updateSelectedFile);

        ["dragenter", "dragover"].forEach(function (eventName) {
            uploadBox.addEventListener(eventName, function (event) {
                event.preventDefault();
                uploadBox.classList.add("dragging");
            });
        });

        ["dragleave", "drop"].forEach(function (eventName) {
            uploadBox.addEventListener(eventName, function (event) {
                event.preventDefault();
                uploadBox.classList.remove("dragging");
            });
        });

        uploadBox.addEventListener("drop", function (event) {
            if (proofSubmitted || !event.dataTransfer.files.length) return;

            const transfer = new DataTransfer();
            Array.from(event.dataTransfer.files).forEach(function (file) {
                transfer.items.add(file);
            });
            proofInput.files = transfer.files;
            updateSelectedFile();
        });

        clearProofBtn.addEventListener("click", function () {
            if (proofSubmitted) return;
            proofInput.value = "";
            updateSelectedFile();
        });
    }

    if (alertBox) {
        const observer = new MutationObserver(function () {
            if (alertBox.textContent.trim() !== "") {
                setTimeout(function () {
                    alertBox.scrollIntoView({
                        behavior: "smooth",
                        block: "center"
                    });
                }, 100);
            }
        });

        observer.observe(alertBox, {
            childList: true,
            subtree: true,
            characterData: true
        });
    }
});
