document.getElementById("registerForm").addEventListener("submit", function(e){
    e.preventDefault();

    let name = document.getElementById("name").value;
    let email = document.getElementById("email").value;
    let password = document.getElementById("password").value;
    let location = document.getElementById("location").value;
    let gender = document.getElementById("gender").value;
    let profileFile = document.getElementById("profile").files[0];

    // Check existing user
    if(localStorage.getItem(email)){
        alert("User already exists!");
        return;
    }

    // Convert image to Base64
    const reader = new FileReader();

    reader.onload = function(){
        const profileBase64 = reader.result;

        const user = {
            name,
            email,
            password,
            location,
            gender,
            profile: profileBase64
        };

        localStorage.setItem(email, JSON.stringify(user));

        alert("Registration Successful!");
        window.location.href = "login.html";
    };

    reader.readAsDataURL(profileFile);
});

const body = document.body;
const themeBtn = document.getElementById("themeToggle");

// Load saved theme
document.getElementById('themeToggle').addEventListener('click', function() {
        const body = document.body;
        const currentTheme = this.textContent;
        
        // Toggle between moon and sun
        if (currentTheme === '🌙') {
            this.textContent = '☀️';
            // For a full theme toggle, you would change CSS variables here
            // This is a simplified version that just changes body background
            body.style.backgroundColor = '#1a1a2e';
            body.style.color = '#e6e6e6';
        } else {
            this.textContent = '🌙';
            body.style.backgroundColor = '';
            body.style.color = '';
        }
    });

// Speech Synthesis
function speak(text) {
    const speech = new SpeechSynthesisUtterance(text);
    speech.lang = "en-US";
    speech.rate = 1;
    speech.pitch = 1;
    window.speechSynthesis.speak(speech);
}

// Speech Recognition
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recorder;

if (SpeechRecognition) {
    recorder = new SpeechRecognition();
    recorder.lang = "en-US";
    recorder.interimResults = false;
    recorder.maxAlternatives = 1;
}

document.getElementById("voiceAssist").addEventListener("click", () => {
    speak("Voice assistance activated. Tap any field and speak.");
});

// Auto-listen when user focuses input
document.querySelectorAll("input, select").forEach(field => {
    field.addEventListener("focus", () => {
        speak("Please enter" + field.placeholder);

        if (recorder) {
            recorder.start();

            recorder.onresult = (event) => {
                field.value = event.results[0][0].transcript;
                speak(field.placeholder + " received.");
            };
        }
    });
});
