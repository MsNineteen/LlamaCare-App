"use strict";

(function () {
    const status = document.getElementById("pageStatus");
    const appointmentsList = document.getElementById("appointmentsList");
    const slotSelect = document.getElementById("slotSelect");
    const bookButton = document.getElementById("bookButton");
    const availabilityMessage = document.getElementById("availabilityMessage");
    let patientName = "";
    const locale = () => LlamaCare.getLanguage() || "en-ZA";

    function setStatus(message, isError) {
        status.textContent = message;
        status.dataset.error = String(Boolean(isError));
    }

    function formatDate(value) {
        return new Intl.DateTimeFormat(locale(), {
            dateStyle: "full",
            timeStyle: "short",
            timeZone: "Africa/Johannesburg"
        }).format(new Date(value));
    }

    function addText(parent, tag, text, className) {
        const element = document.createElement(tag);
        element.textContent = text;
        if (className) element.className = className;
        parent.appendChild(element);
        return element;
    }

    function clinicHoursText(hours) {
        if (!hours || !Array.isArray(hours.openDays)) return "Clinic hours have not been configured.";
        const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
        return `${hours.openDays.map(day => weekdays[day]).join(", ")} · ${hours.open}–${hours.close} (South African time)`;
    }

    async function loadClinic() {
        const result = await LlamaCare.api("/api/clinic");
        const clinic = result.clinic;
        if (!clinic) {
            document.getElementById("clinicName").textContent = "Clinic details have not been configured yet.";
            availabilityMessage.textContent = "Appointment booking will be available after clinic staff configure the clinic.";
            return;
        }
        document.getElementById("clinicName").textContent = clinic.name || clinic.clinic_name;
        document.getElementById("clinicLocation").textContent = clinic.location || "";
        document.getElementById("clinicHours").textContent = clinicHoursText(clinic.openingHours || clinic.opening_hours);
    }

    function renderAppointments(appointments, patientName) {
        appointmentsList.replaceChildren();
        if (!appointments.length) {
            addText(appointmentsList, "p", "You do not have any upcoming appointments.");
            return;
        }

        appointments.forEach(appointment => {
            const card = document.createElement("article");
            card.className = "appointment-card";
            addText(card, "h3", patientName);
            addText(card, "p", `Appointment: ${appointment.service_name}`);
            addText(card, "p", `Time: ${formatDate(appointment.starts_at)}`);
            addText(card, "p", `Duration: ${appointment.duration_minutes} minutes`);
            addText(card, "p", `Clinician: ${appointment.staff_name} (${appointment.staff_role})`);
            if (appointment.recommended) addText(card, "p", "Recommended appointment time");

            if (appointment.status === "checked_in") {
                const line = appointment.queue_type === "appointment" ? "appointment line" : "consultation line";
                const timing = appointment.is_on_time
                    ? "✓ Checked in on time."
                    : "You arrived more than 15 minutes after the appointment time.";
                addText(card, "p", `${timing} You are in the ${line}. Clinic staff will call you.`, "checkin-result");
            } else {
                const checkIn = document.createElement("button");
                checkIn.className = "appointment-action";
                checkIn.type = "button";
                checkIn.textContent = "Confirm these details and check in";
                checkIn.addEventListener("click", async () => {
                    checkIn.disabled = true;
                    setStatus("Checking you in…");
                    try {
                        const result = await LlamaCare.api(
                            `/api/patient/appointments/${encodeURIComponent(appointment.id)}/check-in`,
                            { method: "POST", body: JSON.stringify({}) }
                        );
                        const line = result.queueType === "appointment" ? "appointment line" : "consultation line";
                        setStatus(`You are in the ${line}. Clinic staff will call you when available.`);
                        await loadAppointments(patientName);
                    } catch (error) {
                        setStatus(error.message || "Check-in could not be completed.", true);
                        checkIn.disabled = false;
                    }
                });
                card.appendChild(checkIn);
            }
            appointmentsList.appendChild(card);
        });
    }

    async function loadAppointments(patientName) {
        const result = await LlamaCare.api("/api/patient/appointments");
        renderAppointments(result.appointments || [], patientName);
    }

    async function loadSlots() {
        const result = await LlamaCare.api("/api/patient/appointment-slots");
        const slots = result.slots || [];
        slotSelect.replaceChildren();
        if (!slots.length) {
            const option = document.createElement("option");
            option.value = "";
            option.textContent = "No appointment times are published";
            slotSelect.appendChild(option);
            slotSelect.disabled = true;
            bookButton.disabled = true;
            availabilityMessage.textContent = "Please check again later or continue to the consultation workflow.";
            return;
        }
        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "Choose an appointment time";
        slotSelect.appendChild(placeholder);
        slots.forEach(slot => {
            const option = document.createElement("option");
            option.value = slot.id;
            option.textContent = `${formatDate(slot.starts_at)} — ${slot.service_name} — ${slot.staff_name} (${slot.staff_role})`;
            slotSelect.appendChild(option);
        });
        slotSelect.disabled = false;
        bookButton.disabled = false;
        availabilityMessage.textContent = "";
    }

    document.getElementById("bookingForm").addEventListener("submit", async event => {
        event.preventDefault();
        if (!slotSelect.value) return;
        bookButton.disabled = true;
        setStatus("Booking your appointment…");
        try {
            await LlamaCare.api("/api/patient/appointments", {
                method: "POST",
                body: JSON.stringify({ slotId: slotSelect.value })
            });
            setStatus("Appointment booked. Review the details below and check in on the appointment day.");
            await Promise.all([loadAppointments(patientName), loadSlots()]);
        } catch (error) {
            setStatus(error.message || "The appointment could not be booked.", true);
            await loadSlots();
        } finally {
            bookButton.disabled = slotSelect.disabled;
        }
    });

    document.addEventListener("DOMContentLoaded", async () => {
        try {
            const patient = await LlamaCare.requirePatient();
            if (!patient) return;
            patientName = patient.name;
            await Promise.all([
                loadClinic(),
                loadAppointments(patient.name),
                loadSlots()
            ]);
            setStatus("");
        } catch (error) {
            setStatus(error.message || "Appointment information could not be loaded.", true);
        }
    });
})();
