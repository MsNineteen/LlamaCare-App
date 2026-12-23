(function () {
    "use strict";

    const THEME_KEY = "llamacare.theme";

    function getTheme() {
        const theme = localStorage.getItem(THEME_KEY);
        if (theme) return theme === "dark";
        const legacyDark = localStorage.getItem("darkMode") === "true" ||
            localStorage.getItem("llamacareTheme") === "dark";
        if (legacyDark) setTheme(true);
        if (legacyDark) return true;
        setTheme(true);
        return true;
    }

    function applyTheme(isDark) {
        document.body.classList.toggle("dark-mode", isDark);
        document.body.classList.toggle("dark", isDark);
        document.querySelectorAll("#themeToggle, #modeToggle").forEach(button => {
            if (button.id === "modeToggle") {
                button.innerHTML = isDark
                    ? '<i class="fas fa-sun"></i> Light Mode'
                    : '<i class="fas fa-moon"></i> Dark Mode';
            } else {
                button.textContent = isDark ? "☀️" : "🌙";
            }
            button.setAttribute("aria-pressed", String(isDark));
        });
    }

    function setTheme(isDark) {
        localStorage.setItem(THEME_KEY, isDark ? "dark" : "light");
        applyTheme(isDark);
    }

    function toggleTheme() {
        setTheme(!document.body.classList.contains("dark-mode"));
    }

    const themeStyle = document.createElement("style");
    themeStyle.textContent = `
        body.dark-mode {
            --dark-text: #f3f4f6;
            --light-text: #cbd5e1;
            --background: #111827;
            --white: #1f2937;
            --card-bg: #1f2937;
            --input-bg: #1f2937;
            --input-border: #475569;
            --border-color: #475569;
            background-color: #111827 !important;
            background-image: none !important;
            color: #f3f4f6;
        }
        body.dark-mode .container,
        body.dark-mode .features,
        body.dark-mode .card,
        body.dark-mode .modal-content,
        body.dark-mode .summary-container,
        body.dark-mode .edit-summary,
        body.dark-mode .upload-section,
        body.dark-mode .ocr-processing {
            background-color: #1f2937 !important;
            color: #f3f4f6;
        }
        body.dark-mode button {
            background-color: #334155 !important;
            border-color: #64748b;
            color: #f8fafc !important;
        }
        body.dark-mode input,
        body.dark-mode select,
        body.dark-mode textarea {
            background-color: #1f2937;
            border-color: #64748b;
            color: #f8fafc;
        }
        body.dark-mode input::placeholder,
        body.dark-mode textarea::placeholder {
            color: #cbd5e1;
        }
    `;
    document.head.appendChild(themeStyle);
    applyTheme(getTheme());

    function initLanguageSelector() {
        const selector = document.getElementById("languageSelect");
        if (!selector) return;
        LlamaCare.LANGUAGES.forEach(item => {
            const option = document.createElement("option");
            option.value = item[0];
            option.textContent = item[1];
            selector.appendChild(option);
        });
        selector.value = LlamaCare.getLanguage();
        selector.addEventListener("change", () => {
            LlamaCare.setLanguage(selector.value);
            window.dispatchEvent(new CustomEvent("llamacare-language-change", { detail: { code: selector.value } }));
        });
    }

    function initVoiceControls() {
        const button = document.getElementById("voiceAssist") || document.getElementById("voiceBtn");
        if (!button) return;
        const state = document.getElementById("voiceState") || document.createElement("span");
        if (!state.id) state.id = "voiceState";
        state.setAttribute("role", "status");
        state.setAttribute("aria-live", "polite");
        if (!state.parentNode) button.insertAdjacentElement("afterend", state);

        const voice = new LlamaCare.VoiceAssistance({ target: state });
        voice.init();
        voice.setLanguage(LlamaCare.getLanguage());
        button.setAttribute("aria-pressed", "false");
        button.setAttribute("aria-label", "Enable Voice Assistance");
        button.title = "Enable Voice Assistance";
        button.textContent = "🔊";

        button.addEventListener("click", () => {
            if (!voice.enabled) {
                voice.enable();
                button.setAttribute("aria-pressed", "true");
                button.setAttribute("aria-label", "Disable Voice Assistance");
                button.title = "Disable Voice Assistance";
                button.textContent = "⏹";
            } else {
                voice.disable();
                button.setAttribute("aria-pressed", "false");
                button.setAttribute("aria-label", "Enable Voice Assistance");
                button.title = "Enable Voice Assistance";
                button.textContent = "🔊";
            }
        });

        window.addEventListener("llamacare-language-change", event => voice.setLanguage(event.detail.code));
        window.LlamaCareVoice = voice;
    }

    function initThemeControls() {
        document.querySelectorAll("#themeToggle, #modeToggle").forEach(button => {
            if (button.dataset.themeManaged === "true") return;
            button.addEventListener("click", toggleTheme);
        });
        applyTheme(getTheme());
    }

    document.addEventListener("DOMContentLoaded", () => {
        initLanguageSelector();
        initVoiceControls();
        initThemeControls();
        if (!document.querySelector("[data-current-patient-name]")) return;
        LlamaCare.getCurrentPatient()
            .then(patient => {
                if (!patient) return;
                document.querySelectorAll("[data-current-patient-name]").forEach(el => {
                    el.textContent = patient.name;
                });
            })
            .catch(error => console.error("Could not load the current patient.", error));
    });

    window.LlamaCareTheme = { get: getTheme, set: setTheme, toggle: toggleTheme };
})();
