"use strict";

const crypto = require("node:crypto");
const SUPPORTED_LANGUAGES = new Set([
    "en-ZA", "af-ZA", "zu-ZA", "xh-ZA", "nso-ZA", "st-ZA",
    "tn-ZA", "ss-ZA", "nr-ZA", "ts-ZA", "ve-ZA"
]);

function getSecret(name) {
    const value = process.env[name];
    if (!value || Buffer.byteLength(value, "utf8") < 32) {
        throw Object.assign(new Error(`${name} must be configured with at least 32 characters.`), { status: 503 });
    }
    return value;
}

function isValidSouthAfricanId(value) {
    if (!/^\d{13}$/.test(value)) return false;
    const digits = [...value].map(Number);
    const oddSum = digits.slice(0, 12).filter((_, index) => index % 2 === 0)
        .reduce((sum, digit) => sum + digit, 0);
    const evenDigits = digits.slice(0, 12).filter((_, index) => index % 2 === 1).join("");
    const doubledSum = [...String(Number(evenDigits) * 2)]
        .reduce((sum, digit) => sum + Number(digit), 0);
    return (10 - ((oddSum + doubledSum) % 10)) % 10 === digits[12];
}

function normalizeIdentifier(type, value) {
    if (typeof value !== "string") return null;
    const normalized = value.trim().replace(/\s+/g, "").toUpperCase();
    if (type === "sa_id" && isValidSouthAfricanId(normalized)) return normalized;
    if (type === "passport" && /^[A-Z0-9-]{5,20}$/.test(normalized)) return normalized;
    return null;
}

function hashIdentifier(type, value) {
    return crypto.createHmac("sha256", getSecret("LLAMACARE_IDENTIFIER_KEY"))
        .update(`${type}:${value}`)
        .digest("hex");
}

function isValidPhone(value) {
    return typeof value === "string" && /^\+[1-9]\d{7,14}$/.test(value);
}

function isValidLanguage(value) {
    return SUPPORTED_LANGUAGES.has(value);
}

module.exports = {
    hashIdentifier,
    isValidPhone,
    isValidLanguage,
    normalizeIdentifier
};
