"use strict";

const WEEKDAY_INDEX = new Map([
    ["Sun", 0], ["Mon", 1], ["Tue", 2], ["Wed", 3],
    ["Thu", 4], ["Fri", 5], ["Sat", 6]
]);
const TIME_ZONE = "Africa/Johannesburg";
const LATE_GRACE_MINUTES = 15;

function normalizeClinicHours(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const openDays = value.openDays;
    const open = value.open;
    const close = value.close;
    if (!Array.isArray(openDays) || openDays.length === 0 ||
        openDays.some(day => !Number.isInteger(day) || day < 0 || day > 6) ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(open || "") ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(close || "") ||
        open >= close) {
        return null;
    }
    return { openDays: [...new Set(openDays)], open, close };
}

function slotFitsClinicHours(startsAt, durationMinutes, hours) {
    const start = new Date(startsAt);
    if (!Number.isFinite(start.getTime()) || !Number.isInteger(durationMinutes) ||
        durationMinutes < 10 || durationMinutes > 120) {
        return false;
    }
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: TIME_ZONE,
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
    }).formatToParts(start);
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    const weekday = WEEKDAY_INDEX.get(values.weekday);
    const startMinutes = Number(values.hour) * 60 + Number(values.minute);
    const closeMinutes = Number(hours.close.slice(0, 2)) * 60 + Number(hours.close.slice(3));
    const openMinutes = Number(hours.open.slice(0, 2)) * 60 + Number(hours.open.slice(3));
    return hours.openDays.includes(weekday) &&
        startMinutes >= openMinutes &&
        startMinutes + durationMinutes <= closeMinutes;
}

function isSameClinicDay(first, second) {
    const formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone: TIME_ZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    });
    return formatter.format(new Date(first)) === formatter.format(new Date(second));
}

function classifyAppointmentArrival(now, startsAt) {
    const isOnTime = new Date(now).getTime() <=
        new Date(startsAt).getTime() + LATE_GRACE_MINUTES * 60 * 1000;
    return {
        isOnTime,
        queueType: isOnTime ? "appointment" : "consultation"
    };
}

module.exports = {
    classifyAppointmentArrival,
    isSameClinicDay,
    LATE_GRACE_MINUTES,
    normalizeClinicHours,
    slotFitsClinicHours,
    TIME_ZONE
};
