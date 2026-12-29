// Local business time as "YYYY-MM-DDTHH:MM". Plain minutes math, no time zone conversion (see README limits).

const RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export function isLocalDateTime(s: unknown): s is string {
  return typeof s === "string" && RE.test(s) && !Number.isNaN(toMinutes(s));
}

// Minutes since 1970-01-01 00:00 of the same wall clock. Good for ordering and differences.
export function toMinutes(s: string): number {
  const m = RE.exec(s);
  if (!m) return NaN;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return Math.round(ms / 60000);
}

export function fromMinutes(min: number): string {
  return new Date(min * 60000).toISOString().slice(0, 16);
}

// 1 = Monday .. 7 = Sunday.
export function weekdayOf(min: number): number {
  const d = new Date(min * 60000).getUTCDay();
  return d === 0 ? 7 : d;
}

export const minuteOfDay = (min: number) => ((min % 1440) + 1440) % 1440;

// "09:30" -> 570, "24:00" -> 1440.
export function hhmm(s: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m || +m[1] > 24 || +m[2] > 59 || (+m[1] === 24 && +m[2] !== 0)) return NaN;
  return +m[1] * 60 + +m[2];
}

export const isHhmm = (s: unknown): s is string => typeof s === "string" && !Number.isNaN(hhmm(s));
