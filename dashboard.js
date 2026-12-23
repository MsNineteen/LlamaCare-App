"use strict";

(async function () {
    const patient = await LlamaCare.requirePatient();
    if (!patient) return;
    const heading = document.querySelector(".top-header h2");
    if (heading) heading.textContent = "Welcome to LlamaCare, " + patient.name;
})().catch(error => {
    console.error("Could not load the dashboard.", error);
});
