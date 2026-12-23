"use strict";

const form = document.getElementById("loginForm");
const statusMessage = document.getElementById("loginStatus");
const submitButton = document.getElementById("loginSubmit");

document.getElementById("identifierType").addEventListener("change", function () {
    const identifier = document.getElementById("identifier");
    const isSaId = this.value === "sa_id";
    identifier.maxLength = isSaId ? 13 : 20;
    identifier.inputMode = isSaId ? "numeric" : "text";
    identifier.pattern = isSaId ? "[0-9]{13}" : "[A-Za-z0-9\\-]{5,20}";
});
document.getElementById("identifierType").dispatchEvent(new Event("change"));

form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!form.reportValidity() || submitButton.disabled) return;

    submitButton.disabled = true;
    statusMessage.textContent = "";
    statusMessage.dataset.error = "false";
    try {
        await LlamaCare.api("/api/patient/login", {
            method: "POST",
            body: JSON.stringify({
                name: document.getElementById("name").value.trim(),
                surname: document.getElementById("surname").value.trim(),
                identifierType: document.getElementById("identifierType").value,
                identifier: document.getElementById("identifier").value.trim(),
                language: LlamaCare.getLanguage()
            })
        });
        window.location.replace("waitmate.html");
    } catch (error) {
        statusMessage.textContent = error.message || "No account matches those details.";
        statusMessage.dataset.error = "true";
    } finally {
        submitButton.disabled = false;
    }
});
