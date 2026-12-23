(function () {
  const eyeIcon = `
    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"
      viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
      aria-hidden="true" focusable="false">
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/>
      <circle cx="12" cy="12" r="3"/>
    </svg>`;
  const eyeOffIcon = `
    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"
      viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
      aria-hidden="true" focusable="false">
      <path d="M3 3l18 18"/>
      <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/>
      <path d="M9.9 5.2A11 11 0 0 1 12 5c6.4 0 10 7 10 7a15.5 15.5 0 0 1-3.1 3.8"/>
      <path d="M6.2 6.2C3.5 8 2 12 2 12s3.6 7 10 7c1.3 0 2.5-.3 3.6-.7"/>
    </svg>`;

  function updateToggle(button, input) {
    const isVisible = input.type === "text";
    const label = button.dataset.passwordLabel || "password";
    button.innerHTML = isVisible ? eyeOffIcon : eyeIcon;
    button.setAttribute("aria-label", `${isVisible ? "Hide" : "Show"} ${label}`);
    button.setAttribute("aria-pressed", String(isVisible));
  }

  function initializePasswordVisibilityToggles(root = document) {
    root.querySelectorAll(".toggle-pass[data-target]").forEach(button => {
      if (button.dataset.passwordVisibilityBound === "true") return;
      const input = document.getElementById(button.dataset.target);
      if (!input) return;

      button.dataset.passwordVisibilityBound = "true";
      button.type = "button";
      updateToggle(button, input);
      button.addEventListener("click", event => {
        event.preventDefault();
        input.type = input.type === "password" ? "text" : "password";
        updateToggle(button, input);
      });
    });
  }

  window.initializePasswordVisibilityToggles =
    initializePasswordVisibilityToggles;

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => initializePasswordVisibilityToggles()
    );
  } else {
    initializePasswordVisibilityToggles();
  }
})();
