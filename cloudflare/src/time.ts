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

/** The month after the given YYYY-MM key. */
export function nextMonthKey(monthKey: string): string {
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, "0")}`;
}

export function isoFromUnix(value: number | null): string | null {
  return value == null ? null : new Date(value * 1000).toISOString();
}

/** "2025-12-28" -> "12月28日" for LINE-facing messages. */
export function japaneseDateLabel(dateKey: string): string {
  const [, month, day] = dateKey.split("-");
  return `${Number(month)}月${Number(day)}日`;
}
