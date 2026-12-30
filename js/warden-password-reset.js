(() => {
  const isLocalDevelopment = window.location.protocol === "file:" ||
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1";
  const apiBase = window.location.port === "3000" || !isLocalDevelopment
    ? ""
    : "http://localhost:3000";
  const alertBox = document.getElementById("formAlert");
  const form = document.getElementById("forgotPasswordForm") ||
    document.getElementById("resetPasswordForm");

  if (!form) {
    return;
  }

  function showAlert(message, type) {
    alertBox.textContent = message;
    alertBox.className = `alert show ${type}`;
  }

  function setLoading(button, isLoading) {
    button.disabled = isLoading;
    button.classList.toggle("is-loading", isLoading);
    button.setAttribute("aria-busy", String(isLoading));
    const label = button.querySelector(".button-label");
    if (label) {
      label.textContent = isLoading
        ? (button.dataset.loadingLabel || "Working...")
        : (button.dataset.defaultLabel || label.dataset.defaultLabel);
    }
  }

  async function postJson(path, data) {
    const response = await fetch(`${apiBase}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.message || "Unable to complete your request. Please try again.");
    }
    return result;
  }

  if (form.id === "forgotPasswordForm") {
    form.addEventListener("submit", async event => {
      event.preventDefault();
      alertBox.className = "alert";
      const emailInput = document.getElementById("wardenEmail");
      const email = emailInput.value.trim();
      if (!emailInput.checkValidity()) {
        emailInput.reportValidity();
        return;
      }

      const button = document.getElementById("submitButton");
      button.dataset.defaultLabel = "Send Reset Link";
      button.dataset.loadingLabel = "Sending...";
      setLoading(button, true);
      try {
        const result = await postJson("/api/warden/forgot-password", { email });
        showAlert(result.message, "success");
        form.reset();
      } catch (error) {
        showAlert(error.message, "error");
      } finally {
        setLoading(button, false);
      }
    });
    return;
  }

  const token = new URLSearchParams(window.location.search).get("token") || "";
  const passwordInput = document.getElementById("newPassword");
  const confirmInput = document.getElementById("confirmPassword");
  const submitButton = document.getElementById("submitButton");
  initializePasswordValidation("newPassword", "passwordHint");
  submitButton.dataset.defaultLabel = "Update Password";
  submitButton.dataset.loadingLabel = "Updating...";
  const toggleButtons = document.querySelectorAll(".toggle-pass");

  function setFormEnabled(enabled) {
    passwordInput.disabled = !enabled;
    confirmInput.disabled = !enabled;
    submitButton.disabled = !enabled;
    toggleButtons.forEach(button => {
      button.disabled = !enabled;
    });
  }

  async function verifyToken() {
    if (!token) {
      showAlert("This reset link is invalid or has expired. Request a new link.", "error");
      return;
    }
    try {
      await postJson("/api/warden/reset-password/verify", { token });
      setFormEnabled(true);
    } catch (error) {
      showAlert(error.message, "error");
    }
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    alertBox.className = "alert";

    const password = passwordInput.value;
    const confirmPassword = confirmInput.value;
    const passwordError = getPasswordValidationMessage(password);
    if (passwordError) {
      showAlert(passwordError, "error");
      passwordInput.focus();
      return;
    }
    if (new TextEncoder().encode(password).length > 72) {
      showAlert("Password must be 72 bytes or fewer.", "error");
      passwordInput.focus();
      return;
    }
    if (password !== confirmPassword) {
      showAlert("Passwords do not match.", "error");
      confirmInput.focus();
      return;
    }

    setLoading(submitButton, true);
    try {
      const result = await postJson("/api/warden/reset-password", {
        token,
        newPassword: password,
        confirmPassword
      });
      showAlert(result.message || "Password Changed Successfully", "success");
      form.reset();
      setLoading(submitButton, false);
      setFormEnabled(false);
      window.setTimeout(() => {
        window.location.assign("warden-login.html");
      }, 1800);
    } catch (error) {
      showAlert(error.message, "error");
      setLoading(submitButton, false);
    }
  });

  verifyToken();
})();
