document.getElementById("forgotForm").addEventListener("submit", function(e) {
    e.preventDefault();

    let email = document.getElementById("email").value.trim();

    // Check if user exists
    let storedUser = localStorage.getItem(email);

    if (!storedUser) {
        alert("Email not found! Please enter a registered email.");
        return;
    }

    storedUser = JSON.parse(storedUser);

    // Ask user for new password
    let newPassword = prompt("Enter your new password:");

    if (!newPassword || newPassword.trim() === "") {
        alert("Password reset cancelled!");
        return;
    }

    // Update password
    storedUser.password = newPassword.trim();

    // Save updated user
    localStorage.setItem(email, JSON.stringify(storedUser));

    alert("Password updated successfully!");

    // Redirect to login
    window.location.href = "login.html";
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
