import type { TimeInfo } from "./api";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Parts of the server's local ISO time ("2026-12-09T10:55-07:00"), read as written: never the browser's zone. */
function parts(t: TimeInfo) {
  const [date, rest] = t.local.split("T");
  const [y, m, d] = date.split("-").map(Number);
  return { y, m, d, time: rest.slice(0, 5), weekday: WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] };
}

/** "10:55 MST" */
export function clock(t: TimeInfo) {
  return `${parts(t).time} ${t.abbreviation}`;
}

/** "Wed Dec 9, 10:55 MST" */
export function dayClock(t: TimeInfo) {
  const p = parts(t);
  return `${p.weekday} ${MONTHS[p.m - 1]} ${p.d}, ${p.time} ${t.abbreviation}`;
}

/** "Wed 10:55 MST" */
export function shortDayClock(t: TimeInfo) {
  const p = parts(t);
  return `${p.weekday} ${p.time} ${t.abbreviation}`;
}

/** "9 h 5 min". Rounds half up to the minute, like every time the server displays, so
 * departure plus the duration shown equals the arrival shown. */
export function duration(seconds: number) {
  const minutes = Math.floor(seconds / 60 + 0.5);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function miles(n: number) {
  if (n === 0) return "0";
  return n < 10 ? n.toFixed(1) : Math.round(n).toLocaleString("en-US");
}

/** Miles at a risk level, to 0.1 like the ranking, so the reason can be checked against them. */
export function levelMiles(n: number) {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? r.toLocaleString("en-US") : r.toLocaleString("en-US", { minimumFractionDigits: 1 });
}

/** "Chicago, IL" from "Chicago, IL, United States": every place is in the US. */
export const shortLabel = (label: string) => label.replace(/, United States$/, "");

/** "Chicago" from "Chicago, IL, United States". */
export const cityOf = (label: string) => label.split(",")[0].trim();

export function pounds(n: number) {
  return Math.round(n).toLocaleString("en-US");
}

/** Wall-clock parts of `date` in an IANA zone. */
function zoneParts(zone: string, date: Date) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    hourCycle: "h23",
  });
  const get = (type: string) => Number(f.formatToParts(date).find((p) => p.type === type)!.value);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour"), mi: get("minute") };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DDTHH:MM" for now in the zone, for the departure field's minimum. */
export function nowInZone(zone: string, now = new Date()) {
  const p = zoneParts(zone, now);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

/** Tomorrow at `hour`:00 in the zone, so example departures are always in the future. */
export function tomorrowAt(zone: string, hour: number, now = new Date()) {
  const p = zoneParts(zone, now);
  const next = new Date(Date.UTC(p.y, p.m - 1, p.d + 1));
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}T${pad(hour)}:00`;
}

/** "CST" or "CDT" for the zone on the given local date (defaults to now). */
export function zoneAbbreviation(zone: string, localDateTime?: string) {
  let at = new Date();
  if (localDateTime) {
    // Close enough to pick standard or daylight time: offsets differ by at most a day from UTC.
    const guess = new Date(localDateTime + ":00Z");
    if (!Number.isNaN(guess.getTime())) at = guess;
  }
  const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName");
  return name?.value ?? zone;
}
