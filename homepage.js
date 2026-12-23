"use strict";

(function () {
    const languageSelect = document.getElementById("languageSelect");
    const themeToggle = document.getElementById("themeToggle");
    const themeLabel = document.getElementById("themeLabel");
    const blindAssistance = document.getElementById("blindAssistance");
    const accessibilityStatus = document.getElementById("accessibilityStatus");
    const signLanguageButton = document.getElementById("signLanguageAssistance");
    const signLanguageDialog = document.getElementById("signLanguageDialog");
    const closeSignLanguageDialog = document.getElementById("closeSignLanguageDialog");
    let activeUtterance = null;

    LlamaCare.LANGUAGES.forEach(([code, name]) => {
        const option = document.createElement("option");
        option.value = code;
        option.textContent = name;
        languageSelect.appendChild(option);
    });

    function saveLanguagePreference(code) {
        LlamaCare.setLanguage(code);
        document.documentElement.lang = "en";
    }

    const savedLanguage = LlamaCare.getLanguage();
    languageSelect.value = LlamaCare.LANGUAGES.some(([code]) => code === savedLanguage)
        ? savedLanguage
        : "en-ZA";
    saveLanguagePreference(languageSelect.value);
    languageSelect.addEventListener("change", () => {
        saveLanguagePreference(languageSelect.value);
        accessibilityStatus.textContent =
            `${languageSelect.options[languageSelect.selectedIndex].text} selected. Homepage text remains in English.`;
    });

    function setTheme(isDark) {
        document.body.classList.toggle("dark-mode", isDark);
        themeToggle.setAttribute("aria-pressed", String(isDark));
        themeLabel.textContent = isDark ? "Light mode" : "Dark mode";
        localStorage.setItem("llamacare.theme", isDark ? "dark" : "light");
    }

    setTheme(localStorage.getItem("llamacare.theme") === "dark");
    themeToggle.addEventListener("click", () => {
        setTheme(!document.body.classList.contains("dark-mode"));
    });

    function stopSpeech() {
        if ("speechSynthesis" in window) window.speechSynthesis.cancel();
        activeUtterance = null;
        blindAssistance.setAttribute("aria-pressed", "false");
    }

    blindAssistance.addEventListener("click", () => {
        if (activeUtterance) {
            stopSpeech();
            accessibilityStatus.textContent = "Spoken assistance stopped.";
            return;
        }
        if (!("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) {
            accessibilityStatus.textContent = "Spoken assistance is unavailable in this browser. Use Tab to move through controls and Enter or Space to activate them.";
            return;
        }
        activeUtterance = new SpeechSynthesisUtterance(
            "Welcome to LlamaCare. Where understanding meets comfort. " +
            "WaitMate offers a pre-consult interview summary. LingoPrep explains consent forms in accessible language. " +
            "Pre-op Prep provides general surgery preparation information. Anaesthesia Buddy offers calming support. " +
            "CareRoom provides general post-operative guidance. " +
            "Choose Patient Login or Check In to sign in. Healthcare Staff Portal is for healthcare employees. " +
            "Use the language selector to save your preferred language. Homepage text remains in English."
        );
        activeUtterance.lang = "en-ZA";
        activeUtterance.rate = 0.92;
        activeUtterance.onend = stopSpeech;
        activeUtterance.onerror = () => {
            stopSpeech();
            accessibilityStatus.textContent = "Spoken assistance could not start. Use your device screen reader or keyboard navigation.";
        };
        blindAssistance.setAttribute("aria-pressed", "true");
        accessibilityStatus.textContent = "Reading homepage information. Activate I am blind again to stop.";
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(activeUtterance);
    });

    signLanguageButton.addEventListener("click", () => {
        signLanguageDialog.showModal();
        closeSignLanguageDialog.focus();
    });
    closeSignLanguageDialog.addEventListener("click", () => signLanguageDialog.close());
    signLanguageDialog.addEventListener("cancel", event => {
        event.preventDefault();
        signLanguageDialog.close();
    });
    signLanguageDialog.addEventListener("keydown", event => {
        if (event.key === "Escape") {
            event.preventDefault();
            signLanguageDialog.close();
        }
    });
    signLanguageDialog.addEventListener("close", () => signLanguageButton.focus());
})();
