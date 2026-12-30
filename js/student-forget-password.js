const isLocalPreview = ["localhost", "127.0.0.1"].includes(window.location.hostname) &&
  window.location.port !== "3000";
const STUDENT_RECOVERY_API = isLocalPreview ? "http://localhost:3000" : "";
const recoveryAlert = document.getElementById("recoveryAlert");
const requestStep = document.getElementById("requestStep");
const emailSentStep = document.getElementById("emailSentStep");
const resetStep = document.getElementById("resetStep");
const successStep = document.getElementById("successStep");
const requestForm = document.getElementById("requestForm");
const resetForm = document.getElementById("resetForm");
const requestButton = document.getElementById("requestButton");
const resetButton = document.getElementById("resetButton");
const resetToken = new URLSearchParams(window.location.search).get("token") || "";
initializePasswordValidation("newPassword", "studentResetPasswordHint");

function showRecoveryAlert(message, type = "error") {
  recoveryAlert.textContent = message;
  recoveryAlert.className = `alert show ${type}`;
}

function hideRecoveryAlert() {
  recoveryAlert.textContent = "";
  recoveryAlert.className = "alert";
}

async function postStudentRecovery(path, body) {
  const response = await fetch(`${STUDENT_RECOVERY_API}/api/students/password-reset/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok || !data.success) {
    throw new Error(data.message || "Password recovery request failed.");
  }
  return data;
}

requestForm.addEventListener("submit", async event => {
  event.preventDefault();
  hideRecoveryAlert();
  const email = document.getElementById("studentEmail").value.trim();
  if (!email) {
    showRecoveryAlert("Enter your registered email address.");
    return;
  }

  requestButton.disabled = true;
  requestButton.textContent = "Sending...";
  try {
    await postStudentRecovery("request", { email });
    requestStep.hidden = true;
    emailSentStep.hidden = false;
  } catch (error) {
    showRecoveryAlert(error.message);
  } finally {
    requestButton.disabled = false;
    requestButton.textContent = "Send Reset Link";
  }
});

resetForm.addEventListener("submit", async event => {
  event.preventDefault();
  hideRecoveryAlert();

  const newPasswordInput = document.getElementById("newPassword");
  const newPassword = newPasswordInput.value;
  const confirmPassword = document.getElementById("confirmPassword").value;
  const passwordError = getPasswordValidationMessage(newPassword);
  if (passwordError) {
    showRecoveryAlert(passwordError);
    newPasswordInput.focus();
    return;
  }
  if (newPassword !== confirmPassword) {
    showRecoveryAlert("Passwords do not match.");
    return;
  }
  if (!resetToken) {
    showRecoveryAlert("This reset link is invalid or has expired. Request a new link.");
    return;
  }

  resetButton.disabled = true;
  resetButton.textContent = "Updating...";
  try {
    await postStudentRecovery("complete", {
      token: resetToken,
      newPassword,
      confirmPassword
    });
    resetStep.hidden = true;
    successStep.hidden = false;
    window.setTimeout(() => {
      window.location.href = "student-login.html";
    }, 2500);
  } catch (error) {
    showRecoveryAlert(error.message);
  } finally {
    resetButton.disabled = false;
    resetButton.textContent = "Update Password";
  }
});

async function verifyResetLink() {
  if (!resetToken) {
    return;
  }

  requestStep.hidden = true;
  showRecoveryAlert("Verifying reset link...", "info");
  try {
    await postStudentRecovery("verify", { token: resetToken });
    history.replaceState(null, "", window.location.pathname);
    hideRecoveryAlert();
    resetStep.hidden = false;
  } catch (error) {
    showRecoveryAlert(error.message);
    requestStep.hidden = false;
  }
}

verifyResetLink();
