export function unixNow(): number {
  return Math.floor(Date.now() / 1000);
}

/** Japan has no DST, so UTC+9 is sufficient for the monthly meeting key. */
export function currentJapanMonthKey(now = new Date()): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

/** Today's date in Japan as YYYY-MM-DD. */
export function currentJapanDateKey(now = new Date()): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function isoFromUnix(value: number | null): string | null {
  return value == null ? null : new Date(value * 1000).toISOString();
}
