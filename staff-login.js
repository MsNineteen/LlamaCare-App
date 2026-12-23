"use strict";

(function () {
    const form = document.getElementById("staffLoginForm");
    const submitButton = document.getElementById("staffLoginButton");
    const status = document.getElementById("staffStatus");

    function showStaff(staff) {
        if (!staff || !["doctor", "nurse", "receptionist"].includes(staff.role)) {
            status.textContent = "This staff account is not authorized to use the staff portal.";
            return;
        }
        window.location.replace("staff-appointments.html");
    }

    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        submitButton.disabled = true;
        status.textContent = "Signing in…";
        try {
            const result = await LlamaCare.api("/api/staff/login", {
                method: "POST",
                body: JSON.stringify({
                    email: document.getElementById("email").value.trim(),
                    password: document.getElementById("password").value
                })
            });
            showStaff(result.staff);
        } catch (error) {
            status.textContent = error.status === 401
                ? "Email or password is incorrect."
                : error.message || "Staff sign-in is unavailable. Please try again later.";
        } finally {
            submitButton.disabled = false;
            document.getElementById("password").value = "";
        }
    });

    LlamaCare.api("/api/staff/me")
        .then(result => showStaff(result.staff))
        .catch(error => {
            if (error.status !== 401) {
                status.textContent = error.message || "Staff sign-in is unavailable. Please try again later.";
            }
        });
})();
