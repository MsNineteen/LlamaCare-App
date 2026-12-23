"use strict";

const form = document.getElementById("registerForm");
const statusMessage = document.getElementById("registerStatus");
const submitButton = document.getElementById("registerButton");
const identifierType = document.getElementById("identifierType");

function normalizePhone(value) {
    let number = value.trim().replace(/[\s()-]/g, "");
    if (/^0[0-9]{9}$/.test(number)) return `+27${number.slice(1)}`;
    if (/^27[0-9]{9}$/.test(number)) return `+${number}`;
    if (number.startsWith("00")) return `+${number.slice(2)}`;
    return number;
}

identifierType.addEventListener("change", function () {
    const identifier = document.getElementById("identifier");
    const isSaId = this.value === "sa_id";
    identifier.maxLength = isSaId ? 13 : 20;
    identifier.inputMode = isSaId ? "numeric" : "text";
    identifier.pattern = isSaId ? "[0-9]{13}" : "[A-Za-z0-9\\-]{5,20}";
});
identifierType.dispatchEvent(new Event("change"));

document.getElementById("phone").addEventListener("blur", function () {
    const number = normalizePhone(this.value);
    if (/^\+[1-9]\d{7,14}$/.test(number)) this.value = number;
});

form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!form.reportValidity() || submitButton.disabled) return;

    const phone = normalizePhone(document.getElementById("phone").value);
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
        statusMessage.textContent = "Enter a valid mobile number, e.g. 0821234567.";
        statusMessage.dataset.error = "true";
        document.getElementById("phone").focus();
        return;
    }

    submitButton.disabled = true;
    statusMessage.textContent = "";
    statusMessage.dataset.error = "false";
    try {
        await LlamaCare.api("/api/patient/register", {
            method: "POST",
            body: JSON.stringify({
                name: document.getElementById("name").value.trim(),
                surname: document.getElementById("surname").value.trim(),
                identifierType: identifierType.value,
                identifier: document.getElementById("identifier").value.trim(),
                phone,
                language: LlamaCare.getLanguage()
            })
        });
        window.location.replace("waitmate.html");
    } catch (error) {
        statusMessage.textContent = error.message || "Your account could not be created. Please try again.";
        statusMessage.dataset.error = "true";
    } finally {
        submitButton.disabled = false;
    }
});
