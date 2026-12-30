(function() {
  const REQUIREMENTS_HINT =
    "Password must include at least 8 characters, at least one uppercase letter (A-Z), at least one lowercase letter (a-z), and at least one special character (e.g. @, #, $, !).";

  function getPasswordValidationMessage(password) {
    const value = String(password || "");
    const unmetRules = [];

    if (value.length < 8) unmetRules.push("at least 8 characters");
    if (!/[A-Z]/.test(value)) unmetRules.push("at least one uppercase letter (A-Z)");
    if (!/[a-z]/.test(value)) unmetRules.push("at least one lowercase letter (a-z)");
    if (!/[^A-Za-z0-9\s]/.test(value)) {
      unmetRules.push("at least one special character (e.g. @, #, $, !)");
    }

    if (!unmetRules.length) return "";

    const finalRule = unmetRules[unmetRules.length - 1];
    const requiredRules = unmetRules.length === 1
      ? finalRule
      : `${unmetRules.slice(0, -1).join(", ")} and ${finalRule}`;
    return `Password must include ${requiredRules}.`;
  }

  function initializePasswordValidation(passwordInputId, hintId) {
    const input = document.getElementById(passwordInputId);
    const hint = document.getElementById(hintId);
    if (!input || !hint) return;

    const initialHint = REQUIREMENTS_HINT;
    hint.textContent = initialHint;
    input.addEventListener("input", () => {
      hint.textContent = getPasswordValidationMessage(input.value) ||
        "Password meets all requirements.";
    });

    if (input.form) {
      input.form.addEventListener("reset", () => {
        window.setTimeout(() => {
          hint.textContent = initialHint;
        }, 0);
      });
    }
  }

  window.getPasswordValidationMessage = getPasswordValidationMessage;
  window.initializePasswordValidation = initializePasswordValidation;
})();
