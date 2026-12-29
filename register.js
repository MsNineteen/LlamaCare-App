"use strict";

(function () {
    const form = document.getElementById("registerForm");
    if (!form) {
        console.error("Registration form could not be found.");
        return;
    }

    const firstName = document.getElementById("name");
    const surname = document.getElementById("surname");
    const identifierType = document.getElementById("identifierType");
    const identifier = document.getElementById("identifier");
    const phone = document.getElementById("phone");
    const otpSection = document.getElementById("otpSection");
    const otpCode = document.getElementById("otpCode");
    const statusMessage = document.getElementById("registerStatus");
    const submitButton = document.getElementById("registerButton") || form.querySelector('button[type="submit"]');
    const resendButton = document.getElementById("registerResend");

    let challenge = "";
    let isSubmitting = false;

    function setStatus(message, isError = false) {
        statusMessage.textContent = message;
        statusMessage.dataset.error = isError ? "true" : "false";
    }

    function setBusy(busy) {
        isSubmitting = busy;
        if (submitButton) submitButton.disabled = busy;
        if (resendButton) resendButton.disabled = busy;
    }

    function resetOtpStep() {
        challenge = "";
        otpSection.hidden = true;
        resendButton.hidden = true;
        otpCode.required = false;
        otpCode.value = "";
        if (submitButton) submitButton.textContent = "Register";
    }

    // Convert South African and 00-prefixed numbers to E.164 international format
    function normalizePhone(value) {
        let number = String(value || "").trim().replace(/[\s()-]/g, "");

        // Example: 0821234567 -> +27821234567
        if (/^0[0-9]{9}$/.test(number)) {
            return "+27" + number.slice(1);
        }

        // Example: 27821234567 -> +27821234567
        if (/^27[0-9]{9}$/.test(number)) {
            return "+" + number;
        }

        // Example: 0027821234567 -> +27821234567
        if (number.startsWith("00")) {
            number = "+" + number.slice(2);
        }

        return number;
    }

    function isValidPhone(number) {
        if (number.startsWith("+27")) {
            return /^\+27[1-9][0-9]{8}$/.test(number);
        }
        return /^\+[1-9][0-9]{7,14}$/.test(number);
    }

    function isValidSouthAfricanId(value) {
        if (!/^[0-9]{13}$/.test(value)) return false;
        const digits = [...value].map(Number);
        const oddSum = digits.slice(0, 12)
            .filter((_, index) => index % 2 === 0)
            .reduce((sum, digit) => sum + digit, 0);
        const evenDigits = digits.slice(0, 12)
            .filter((_, index) => index % 2 === 1)
            .join("");
        const doubledSum = [...String(Number(evenDigits) * 2)]
            .reduce((sum, digit) => sum + Number(digit), 0);
        return (10 - ((oddSum + doubledSum) % 10)) % 10 === digits[12];
    }

    function normalizeIdentifierValue(type, value) {
        const normalized = String(value || "").trim().replace(/\s+/g, "").toUpperCase();
        return type === "sa_id" ? normalized.replace(/\D/g, "") : normalized;
    }

    function updateIdentifierType() {
        const isSaId = identifierType.value === "sa_id";
        identifier.placeholder = isSaId ? "Enter 13-digit SA ID" : "Enter passport number";
        identifier.inputMode = isSaId ? "numeric" : "text";
        identifier.maxLength = isSaId ? 13 : 20;
        identifier.title = isSaId
            ? "Enter a valid 13-digit South African ID number."
            : "Enter 5 to 20 letters, numbers, or hyphens.";
        if (isSaId) {
            identifier.pattern = "[0-9]{13}";
        } else {
            identifier.removeAttribute("pattern");
        }
    }

    function validateDetails() {
        const cleanName = firstName.value.trim();
        const cleanSurname = surname.value.trim();
        const cleanType = identifierType.value;
        const cleanIdentifier = normalizeIdentifierValue(cleanType, identifier.value);
        const cleanPhone = normalizePhone(phone.value);

        firstName.value = cleanName;
        surname.value = cleanSurname;
        identifier.value = cleanIdentifier;

        if (cleanName.length < 2 || cleanName.length > 80) {
            setStatus("Please enter your first name (2 to 80 characters).", true);
            firstName.focus();
            return null;
        }

        if (cleanSurname.length < 2 || cleanSurname.length > 80) {
            setStatus("Please enter your surname (2 to 80 characters).", true);
            surname.focus();
            return null;
        }

        if (cleanType === "sa_id") {
            if (!/^[0-9]{13}$/.test(cleanIdentifier)) {
                setStatus("Please enter exactly 13 digits for your South African ID number.", true);
                identifier.focus();
                return null;
            }
        } else if (!/^[A-Z0-9-]{5,20}$/.test(cleanIdentifier)) {
            setStatus("Please enter a valid passport number (5 to 20 letters, numbers, or hyphens).", true);
            identifier.focus();
            return null;
        }

        if (!isValidPhone(cleanPhone)) {
            setStatus("Enter a valid mobile number, e.g. 0821234567 or +27821234567.", true);
            phone.focus();
            return null;
        }

        phone.value = cleanPhone;

        return {
            name: cleanName,
            surname: cleanSurname,
            identifierType: cleanType,
            identifier: cleanIdentifier,
            phone: cleanPhone
        };
    }

    async function registerPatient() {
        if (isSubmitting) return;
        const details = validateDetails();
        if (!details) return;

        setBusy(true);
        setStatus("Creating your account...", false);

        try {
            await LlamaCare.api("/api/patient/register", {
                method: "POST",
                body: JSON.stringify({
                    ...details,
                    language: LlamaCare.getLanguage()
                })
            });
            window.location.replace("waitmate.html");
        } catch (error) {
            setStatus(
                error.message || "Your account could not be created. Please try again.",
                true
            );
        } finally {
            setBusy(false);
        }
    }

    identifierType.addEventListener("change", updateIdentifierType);
    updateIdentifierType();

    phone.addEventListener("blur", () => {
        const number = normalizePhone(phone.value);
        if (isValidPhone(number)) {
            phone.value = number;
        }
    });

    form.addEventListener("submit", async event => {
        event.preventDefault();
        await registerPatient();
    });

    if (resendButton) {
        resendButton.hidden = true;
    }
    if (otpSection) {
        otpSection.hidden = true;
    }
    if (otpCode) {
        otpCode.required = false;
    }
})();