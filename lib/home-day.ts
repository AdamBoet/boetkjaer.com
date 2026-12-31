import { HABIT_TZ } from "./habits";

// Calendar days in Copenhagen, for pages rendered on the server, whose own
// clock runs in UTC.
const isoDay = new Intl.DateTimeFormat("en-CA", { timeZone: HABIT_TZ, year: "numeric", month: "2-digit", day: "2-digit" });

// "2026-12-31"
export const homeDayISO = (t: number | Date = Date.now()) => isoDay.format(t);

// Days since 1970, so two days can be subtracted.
export const homeDayNumber = (t: number | Date = Date.now()) => Date.parse(homeDayISO(t)) / 86400_000;
