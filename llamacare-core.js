(function () {
    "use strict";

    const LANGUAGE_KEY = "llamacare.language";
    const LANGUAGES = [
        ["en-ZA", "English", "en-ZA"],
        ["af-ZA", "Afrikaans", "af-ZA"],
        ["zu-ZA", "isiZulu", "zu-ZA"],
        ["xh-ZA", "isiXhosa", "xh-ZA"],
        ["nso-ZA", "Sepedi", "nso-ZA"],
        ["st-ZA", "Sesotho", "st-ZA"],
        ["tn-ZA", "Setswana", "tn-ZA"],
        ["ss-ZA", "siSwati", null],
        ["nr-ZA", "isiNdebele", null],
        ["ts-ZA", "itsonga", "ts-ZA"],
        ["ve-ZA", "Tshivenda", "ve-ZA"]
    ];

    let patient = null;
    let csrfToken = "";
    let patientRequest;

    function clearNonPreferenceStorage() {
        const preferenceKeys = new Set([
            LANGUAGE_KEY,
            "llamacare.theme",
            "darkMode",
            "llamacareTheme"
        ]);
        const keys = [];
        for (let index = 0; index < localStorage.length; index++) {
            const key = localStorage.key(index);
            if (key && !preferenceKeys.has(key)) keys.push(key);
        }
        keys.forEach(key => localStorage.removeItem(key));
    }

    async function api(endpoint, options) {
        const requestOptions = Object.assign({ credentials: "same-origin" }, options || {});
        const method = (requestOptions.method || "GET").toUpperCase();
        const headers = new Headers(requestOptions.headers || {});
        if (requestOptions.body && !headers.has("Content-Type")) {
            headers.set("Content-Type", "application/json");
        }
        if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && csrfToken) {
            headers.set("X-CSRF-Token", csrfToken);
        }
        requestOptions.method = method;
        requestOptions.headers = headers;

        const response = await fetch(endpoint, requestOptions);
        const text = await response.text();
        let body = {};
        if (text) {
            try {
                body = JSON.parse(text);
            } catch {
                const contentType = response.headers.get("content-type") || "unknown content type";
                const message = response.status === 403
                    ? "The hosting platform blocked this API request (HTTP 403). Check Netlify deploy protection or access controls and confirm that /api/* is routed to the api Function."
                    : `The LlamaCare API returned a non-JSON response (HTTP ${response.status}, ${contentType}). ` +
                      "Use the Node server or check that the Netlify Function and /api redirect are deployed.";
                const error = new Error(
                    message
                );
                error.status = response.status;
                throw error;
            }
        }
        if (body.csrfToken) csrfToken = body.csrfToken;
        if (!response.ok) {
            let message;
            if (response.status === 405) {
                message = "The registration API is not accepting POST requests (HTTP 405). Run the app with npm start, or deploy it with the Netlify API function and /api/* redirect enabled.";
            } else if (typeof body.error === "string" && body.error) {
                message = body.error;
            } else if (typeof body.message === "string" && body.message) {
                message = body.message;
            } else {
                message = `The request failed (HTTP ${response.status}). Check the API server and database configuration.`;
            }
            const error = new Error(message);
            error.status = response.status;
            throw error;
        }
        return body;
    }

    async function getCurrentPatient() {
        if (patient) return patient;
        if (!patientRequest) {
            patientRequest = api("/api/patient/me")
                .then(result => {
                    patient = result.patient || null;
                    return patient;
                })
                .catch(error => {
                    patientRequest = null;
                    if (error.status === 401) {
                        patient = null;
                        return null;
                    }
                    throw error;
                });
        }
        return patientRequest;
    }

    async function requirePatient() {
        const currentPatient = await getCurrentPatient();
        if (!currentPatient) {
            window.location.replace("login.html");
            return null;
        }
        return currentPatient;
    }

    async function logout() {
        try {
            await api("/api/patient/logout", { method: "POST" });
        } catch (error) {
            if (error.status !== 401) throw error;
        } finally {
            patient = null;
            patientRequest = null;
            csrfToken = "";
        }
        window.location.replace("login.html");
    }

    function getLanguage() {
        return localStorage.getItem(LANGUAGE_KEY) || "en-ZA";
    }

    function setLanguage(code) {
        if (!LANGUAGES.some(language => language[0] === code)) {
            throw new Error("Unsupported language selection.");
        }
        localStorage.setItem(LANGUAGE_KEY, code);
        document.documentElement.lang = code.slice(0, 2);
    }

    function escapeHtml(value) {
        return String(value == null ? "" : value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }

    class VoiceAssistance {
        constructor(options) {
            this.enabled = false;
            this.recognising = false;
            this.speaking = false;
            this.recognizer = null;
            this.target = options && options.target;
            this.language = getLanguage();
        }

        init() {
            const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
            if (SpeechRecognition) {
                this.recognizer = new SpeechRecognition();
                this.recognizer.continuous = false;
                this.recognizer.interimResults = false;
                this.recognizer.maxAlternatives = 1;
            }
            this.setState("Inactive");
        }

        setLanguage(code) {
            this.language = code;
            if (this.recognizer) this.recognizer.lang = code;
        }

        setState(state) {
            if (this.target) {
                this.target.textContent = "Voice: " + state;
                this.target.setAttribute("aria-live", "polite");
            }
        }

        enable() {
            this.enabled = true;
            this.speak("Voice assistance enabled. Use the microphone button for one spoken command. Manual keyboard and touchscreen input remain available.");
        }

        disable() {
            this.enabled = false;
            if (this.recognizer && this.recognising) this.recognizer.abort();
            this.recognising = false;
            if ("speechSynthesis" in window) window.speechSynthesis.cancel();
            this.speaking = false;
            this.setState("Inactive");
        }

        speak(text) {
            if (!this.enabled || !("speechSynthesis" in window)) return;
            window.speechSynthesis.cancel();
            const locale = LANGUAGES.find(item => item[0] === this.language);
            const utterance = new SpeechSynthesisUtterance(text);
            utterance.lang = locale && locale[2] ? locale[2] : "en-ZA";
            utterance.rate = 0.95;
            this.speaking = true;
            this.setState("Speaking");
            utterance.onend = () => {
                this.speaking = false;
                this.setState(this.recognising ? "Listening" : "Inactive");
            };
            window.speechSynthesis.speak(utterance);
        }

        listen(field, callback) {
            if (!this.enabled) {
                alert("Enable voice assistance before using the microphone.");
                return;
            }
            const locale = LANGUAGES.find(item => item[0] === this.language);
            if (!this.recognizer || !locale || !locale[2]) {
                this.setState("Inactive");
                alert("Speech recognition is not verified for this language in this browser. Please use manual text input.");
                return;
            }
            this.recognizer.abort();
            if ("speechSynthesis" in window) window.speechSynthesis.cancel();
            this.speaking = false;
            this.recognizer.lang = locale[2];
            this.recognizer.onstart = () => {
                this.recognising = true;
                this.setState("Listening");
            };
            this.recognizer.onresult = event => {
                this.recognising = false;
                this.setState("Processing");
                const transcript = event.results[0][0].transcript;
                if (field) field.value = transcript;
                if (callback) callback(transcript);
                this.setState("Inactive");
            };
            this.recognizer.onerror = event => {
                this.recognising = false;
                this.setState("Inactive");
                if (event.error !== "aborted") alert("Voice input was unavailable. Please use manual text input.");
            };
            this.recognizer.onend = () => {
                this.recognising = false;
                if (!this.speaking) this.setState("Inactive");
            };
            this.recognizer.start();
        }
    }

    clearNonPreferenceStorage();
    window.LlamaCare = {
        LANGUAGES,
        api,
        getCurrentPatient,
        requirePatient,
        logout,
        getLanguage,
        setLanguage,
        escapeHtml,
        VoiceAssistance
    };
})();
