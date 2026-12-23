"use strict";

(async function () {
    const patient = await LlamaCare.requirePatient();
    if (!patient) return;

    document.getElementById("patientName").value = patient.name;
    document.getElementById("patientEmail").value = patient.email;
    document.getElementById("patientGender").value = patient.gender || "";
    document.getElementById("patientLocation").value = patient.location || "";
    document.getElementById("patientAge").value = patient.dateOfBirth
        ? String(ageOnDate(patient.dateOfBirth))
        : "";
    document.getElementById("patientInitials").textContent = patient.name
        .split(/\s+/).map(part => part[0] || "").join("").toUpperCase();
})().catch(error => {
    console.error("Could not load the patient profile.", error);
});

function ageOnDate(dateOfBirth) {
    const birthDate = new Date(`${dateOfBirth}T00:00:00`);
    if (Number.isNaN(birthDate.getTime()) || birthDate > new Date()) return "";
    const today = new Date();
    let age = today.getFullYear() - birthDate.getFullYear();
    if (today.getMonth() < birthDate.getMonth() ||
        (today.getMonth() === birthDate.getMonth() && today.getDate() < birthDate.getDate())) {
        age--;
    }
    return age;
}
