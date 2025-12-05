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
if (localStorage.getItem("hospitalTheme") === "dark") {
    body.classList.add("dark");
    themeBtn.textContent = "☀️ Light Mode";
}

// Toggle theme
themeBtn.addEventListener("click", () => {
    body.classList.toggle("dark");

    if (body.classList.contains("dark")) {
        themeBtn.textContent = "☀️ Light Mode";
        localStorage.setItem("hospitalTheme", "dark");
    } else {
        themeBtn.textContent = "🌙 Dark Mode";
        localStorage.setItem("hospitalTheme", "light");
    }
});
