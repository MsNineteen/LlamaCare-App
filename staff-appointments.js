"use strict";

(function () {
    const status = document.getElementById("staffStatus");
    const staffSlots = document.getElementById("staffSlots");
    const staffQueue = document.getElementById("staffQueue");
    let selectedPatient = null;
    let staffRole = "";

    function setStatus(message, isError) {
        status.textContent = message;
        status.dataset.error = String(Boolean(isError));
    }

    function addText(parent, tag, text, className) {
        const element = document.createElement(tag);
        element.textContent = text;
        if (className) element.className = className;
        parent.appendChild(element);
        return element;
    }

    function dateTimeToSouthAfricanIso(value) {
        const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
        if (!match) throw new Error("Enter a valid appointment date and time.");
        const desired = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]));
        let candidate = desired;
        const formatter = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Africa/Johannesburg",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23"
        });
        for (let attempt = 0; attempt < 2; attempt++) {
            const parts = Object.fromEntries(formatter.formatToParts(new Date(candidate)).map(part => [part.type, part.value]));
            const displayed = Date.UTC(
                Number(parts.year), Number(parts.month) - 1, Number(parts.day),
                Number(parts.hour), Number(parts.minute)
            );
            candidate += desired - displayed;
        }
        return new Date(candidate).toISOString();
    }

    function formatDate(value) {
        return new Intl.DateTimeFormat(LlamaCare.getLanguage(), {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "Africa/Johannesburg"
        }).format(new Date(value));
    }

    function selectedOpenDays() {
        return [...document.querySelectorAll('input[name="openDay"]:checked')]
            .map(input => Number(input.value));
    }

    function showClinic(clinic) {
        if (!clinic || staffRole !== "doctor") return;
        document.getElementById("clinicNameInput").value = clinic.name || clinic.clinic_name || "";
        document.getElementById("clinicLocationInput").value = clinic.location || "";
        const hours = clinic.openingHours || clinic.opening_hours || {};
        document.getElementById("clinicOpen").value = hours.open || "";
        document.getElementById("clinicClose").value = hours.close || "";
        document.querySelectorAll('input[name="openDay"]').forEach(input => {
            input.checked = Array.isArray(hours.openDays) && hours.openDays.includes(Number(input.value));
        });
    }

    function renderSlots(slots) {
        staffSlots.replaceChildren();
        const bookable = slots.filter(slot => slot.available !== false && !slot.patient_name);
        const select = document.getElementById("staffSlotSelect");
        select.replaceChildren();
        bookable.forEach(slot => {
            const option = document.createElement("option");
            option.value = slot.id;
            option.textContent = `${formatDate(slot.starts_at)} — ${slot.service_name} — ${slot.staff_name} (${slot.staff_role})`;
            select.appendChild(option);
        });
        document.getElementById("staffBookingForm").hidden = !selectedPatient || !bookable.length;

        if (!slots.length) {
            addText(staffSlots, "p", "No appointment times are published.");
            return;
        }
        slots.forEach(slot => {
            const card = document.createElement("article");
            card.className = "appointment-card";
            addText(card, "h3", slot.service_name);
            addText(card, "p", `${formatDate(slot.starts_at)} · ${slot.duration_minutes} minutes`);
            addText(card, "p", `Clinician: ${slot.staff_name} (${slot.staff_role})`);
            addText(card, "p", slot.available === false || slot.patient_name
                ? `Booked for ${slot.patient_name || "a patient"}`
                : "Available");
            staffSlots.appendChild(card);
        });
    }

    async function loadSlots() {
        const result = await LlamaCare.api("/api/staff/appointment-slots");
        renderSlots(result.slots || []);
    }

    async function loadQueue() {
        const result = await LlamaCare.api("/api/staff/queue");
        staffQueue.replaceChildren();
        const queue = result.queue || [];
        if (!queue.length) {
            addText(staffQueue, "p", "There are no patients currently waiting.");
            return;
        }
        queue.forEach((entry, index) => {
            const card = document.createElement("article");
            card.className = "appointment-card";
            addText(card, "h3", `${index + 1}. ${entry.patient_name}`);
            addText(card, "p", `Line: ${entry.queue_type === "appointment" ? "Appointment" : "Consultation"}`);
            addText(card, "p", `Checked in: ${formatDate(entry.entered_at)}`);
            staffQueue.appendChild(card);
        });
    }

    document.getElementById("clinicSettingsForm").addEventListener("submit", async event => {
        event.preventDefault();
        const button = event.submitter;
        button.disabled = true;
        try {
            await LlamaCare.api("/api/staff/clinic", {
                method: "POST",
                body: JSON.stringify({
                    name: document.getElementById("clinicNameInput").value.trim(),
                    location: document.getElementById("clinicLocationInput").value.trim(),
                    openingHours: {
                        openDays: selectedOpenDays(),
                        open: document.getElementById("clinicOpen").value,
                        close: document.getElementById("clinicClose").value
                    },
                    timeZone: "Africa/Johannesburg"
                })
            });
            setStatus("Clinic details and hours saved.");
        } catch (error) {
            setStatus(error.message || "Clinic details could not be saved.", true);
        } finally {
            button.disabled = false;
        }
    });

    document.getElementById("availabilityForm").addEventListener("submit", async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const button = event.submitter;
        button.disabled = true;
        try {
            await LlamaCare.api("/api/staff/appointment-slots", {
                method: "POST",
                body: JSON.stringify({
                    serviceName: document.getElementById("serviceName").value.trim(),
                    startsAt: dateTimeToSouthAfricanIso(document.getElementById("slotStartsAt").value),
                    durationMinutes: Number(document.getElementById("slotDuration").value),
                    recommended: document.getElementById("slotRecommended").checked
                })
            });
            setStatus("Appointment time published.");
            form.reset();
            document.getElementById("slotDuration").value = "30";
            await loadSlots();
        } catch (error) {
            setStatus(error.message || "Appointment time could not be published.", true);
        } finally {
            button.disabled = false;
        }
    });

    document.getElementById("patientLookupForm").addEventListener("submit", async event => {
        event.preventDefault();
        const button = event.submitter;
        button.disabled = true;
        const selectedLabel = document.getElementById("selectedPatient");
        try {
            const result = await LlamaCare.api("/api/staff/patient-lookup", {
                method: "POST",
                body: JSON.stringify({
                    identifierType: document.getElementById("identifierType").value,
                    identifier: document.getElementById("patientIdentifier").value.trim()
                })
            });
            selectedPatient = result.patient;
            selectedLabel.textContent = `Verified patient: ${result.patient.name}`;
            document.getElementById("patientIdentifier").value = "";
            document.getElementById("staffBookingForm").hidden = false;
            await loadSlots();
            document.getElementById("staffBookingForm").hidden = !document.getElementById("staffSlotSelect").options.length;
        } catch (error) {
            selectedPatient = null;
            selectedLabel.textContent = "";
            document.getElementById("staffBookingForm").hidden = true;
            setStatus(error.message || "The verified patient could not be found.", true);
        } finally {
            button.disabled = false;
        }
    });

    document.getElementById("staffBookingForm").addEventListener("submit", async event => {
        event.preventDefault();
        if (!selectedPatient) return;
        const button = event.submitter;
        button.disabled = true;
        try {
            await LlamaCare.api("/api/staff/appointments", {
                method: "POST",
                body: JSON.stringify({
                    patientId: selectedPatient.id,
                    slotId: document.getElementById("staffSlotSelect").value
                })
            });
            setStatus("Appointment booked for the verified patient.");
            selectedPatient = null;
            document.getElementById("selectedPatient").textContent = "";
            document.getElementById("staffBookingForm").hidden = true;
            await Promise.all([loadSlots(), loadQueue()]);
        } catch (error) {
            setStatus(error.message || "The appointment could not be booked.", true);
            await loadSlots();
        } finally {
            button.disabled = false;
        }
    });

    document.getElementById("staffLogout").addEventListener("click", async event => {
        event.currentTarget.disabled = true;
        try {
            await LlamaCare.api("/api/staff/logout", { method: "POST" });
            window.location.replace("staff-login.html");
        } catch (error) {
            setStatus(error.message || "Sign out could not be completed.", true);
            event.currentTarget.disabled = false;
        }
    });

    document.addEventListener("DOMContentLoaded", async () => {
        try {
            const result = await LlamaCare.api("/api/staff/me");
            staffRole = result.staff.role;
            document.getElementById("staffWelcome").textContent = `${result.staff.name} · ${staffRole}`;
            document.getElementById("staffBookingSection").hidden = false;
            if (["doctor", "nurse"].includes(staffRole)) {
                document.getElementById("availabilitySection").hidden = false;
            }
            if (staffRole === "doctor") {
                document.getElementById("clinicSettingsSection").hidden = false;
                try {
                    const clinicResult = await LlamaCare.api("/api/staff/clinic");
                    showClinic(clinicResult.clinic);
                } catch (error) {
                    setStatus(error.message || "Clinic settings could not be loaded.", true);
                }
            }
            await Promise.all([loadSlots(), loadQueue()]);
        } catch (error) {
            if (error.status === 401) {
                window.location.replace("staff-login.html");
                return;
            }
            setStatus(error.message || "Staff scheduling is unavailable.", true);
        }
    });
})();
