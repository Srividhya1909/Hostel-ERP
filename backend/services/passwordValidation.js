function getPasswordValidationMessage(password) {
    const value = typeof password === "string" ? password : "";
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

module.exports = { getPasswordValidationMessage };
