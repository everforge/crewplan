const DAY_MS = 86_400_000;

function epochDay(date: string): number {
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new Error(`bad date: ${date}`);
  return Math.round(ms / DAY_MS);
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return epochDay(to) - epochDay(from);
}

export function addDays(date: string, n: number): string {
  return new Date((epochDay(date) + n) * DAY_MS).toISOString().slice(0, 10);
}

/** 0 = Monday ... 6 = Sunday. */
export function weekday(date: string): number {
  return (new Date(epochDay(date) * DAY_MS).getUTCDay() + 6) % 7;
}

export const isWeekend = (date: string) => weekday(date) >= 5;

/** "HH:MM" for minutes after midnight; values past 1440 wrap ("+1" is left to the caller). */
export function hhmm(minutes: number): string {
  const m = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function parseHhmm(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min > 0)) return null;
  return h * 60 + min;
}

/** Absolute minute on a timeline whose zero is midnight of `origin`. */
export function absMinute(origin: string, date: string, minute: number): number {
  return daysBetween(origin, date) * 1440 + minute;
}
