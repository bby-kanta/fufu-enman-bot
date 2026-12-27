// Pure date/cycle computation for meeting candidate dates.
// All date strings are YYYY-MM-DD and arithmetic is done in UTC to stay
// timezone-independent.

export interface CycleRecordInput {
  startDate: string;
  endDate: string | null;
}

export interface CycleWindow {
  kind: "period" | "pms";
  start: string;
  end: string;
  predicted: boolean;
}

export const DEFAULT_CYCLE_LENGTH_DAYS = 28;
export const MIN_RELIABLE_CYCLE_DAYS = 21;
export const MAX_RELIABLE_CYCLE_DAYS = 40;
export const PERIOD_WINDOW_DAYS = 5;
export const PMS_WINDOW_DAYS = 5;

function parseDate(value: string): number {
  const parts = value.split("-").map((part) => Number(part));
  return Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!);
}

export function formatDate(epochMs: number): string {
  const d = new Date(epochMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function addDays(value: string, days: number): string {
  return formatDate(parseDate(value) + days * 86_400_000);
}

function daysBetween(a: string, b: string): number {
  return Math.round((parseDate(b) - parseDate(a)) / 86_400_000);
}

function monthBounds(monthKey: string): { first: string; last: string } {
  const parts = monthKey.split("-").map((part) => Number(part));
  const first = `${monthKey}-01`;
  const last = formatDate(Date.UTC(parts[0]!, parts[1]!, 0));
  return { first, last };
}

function sortedRecords(records: CycleRecordInput[]): CycleRecordInput[] {
  return [...records].sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
}

// Average gap between consecutive recorded starts. Gaps outside the reliable
// physiological range usually mean a record was missed, so they are excluded.
// Returns null when no trustworthy gap exists.
export function averageCycleLength(records: CycleRecordInput[]): number | null {
  const sorted = sortedRecords(records);
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const gap = daysBetween(sorted[i - 1]!.startDate, sorted[i]!.startDate);
    if (gap >= MIN_RELIABLE_CYCLE_DAYS && gap <= MAX_RELIABLE_CYCLE_DAYS) {
      gaps.push(gap);
    }
  }
  if (gaps.length === 0) return null;
  return Math.round(gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length);
}

function overlaps(windowStart: string, windowEnd: string, first: string, last: string): boolean {
  return windowStart <= last && windowEnd >= first;
}

export function cycleWindows(records: CycleRecordInput[], monthKey: string): CycleWindow[] {
  const { first, last } = monthBounds(monthKey);
  const sorted = sortedRecords(records);
  const windows: CycleWindow[] = [];

  for (const record of sorted) {
    const periodEnd = record.endDate ?? addDays(record.startDate, PERIOD_WINDOW_DAYS - 1);
    if (overlaps(record.startDate, periodEnd, first, last)) {
      windows.push({ kind: "period", start: record.startDate, end: periodEnd, predicted: false });
    }
    const pmsStart = addDays(record.startDate, -PMS_WINDOW_DAYS);
    const pmsEnd = addDays(record.startDate, -1);
    if (overlaps(pmsStart, pmsEnd, first, last)) {
      windows.push({ kind: "pms", start: pmsStart, end: pmsEnd, predicted: false });
    }
  }

  if (sorted.length === 0) return windows;

  const cycleLength = averageCycleLength(sorted) ?? DEFAULT_CYCLE_LENGTH_DAYS;
  const lastStart = sorted[sorted.length - 1]!.startDate;
  // Step forward cycle by cycle until predictions pass the end of the month.
  for (let i = 1; ; i += 1) {
    const predictedStart = addDays(lastStart, cycleLength * i);
    const pmsStart = addDays(predictedStart, -PMS_WINDOW_DAYS);
    if (pmsStart > last) break;
    if (i > 12) break;
    const periodEnd = addDays(predictedStart, PERIOD_WINDOW_DAYS - 1);
    const pmsEnd = addDays(predictedStart, -1);
    if (overlaps(pmsStart, pmsEnd, first, last)) {
      windows.push({ kind: "pms", start: pmsStart, end: pmsEnd, predicted: true });
    }
    if (overlaps(predictedStart, periodEnd, first, last)) {
      windows.push({ kind: "period", start: predictedStart, end: periodEnd, predicted: true });
    }
  }

  return windows.sort((a, b) => (a.start < b.start ? -1 : 1));
}

export type CandidateReliability = "insufficient_data" | "low" | "medium" | "high";

export interface MeetingCandidates {
  candidates: string[];
  windows: CycleWindow[];
  cycleLengthDays: number;
  validGapCount: number;
  reliability: CandidateReliability;
}

export function meetingCandidates(
  records: CycleRecordInput[],
  monthKey: string,
  today: string
): MeetingCandidates {
  const { first, last } = monthBounds(monthKey);
  const sorted = sortedRecords(records);
  const validGaps: number[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const gap = daysBetween(sorted[i - 1]!.startDate, sorted[i]!.startDate);
    if (gap >= MIN_RELIABLE_CYCLE_DAYS && gap <= MAX_RELIABLE_CYCLE_DAYS) {
      validGaps.push(gap);
    }
  }
  const reliability: CandidateReliability =
    validGaps.length >= 3 ? "high" : validGaps.length === 2 ? "medium" : validGaps.length === 1 ? "low" : "insufficient_data";
  const cycleLengthDays = averageCycleLength(sorted) ?? DEFAULT_CYCLE_LENGTH_DAYS;
  const windows = cycleWindows(sorted, monthKey);

  const candidates: string[] = [];
  const startFrom = today > first ? today : first;
  for (let day = startFrom; day <= last; day = addDays(day, 1)) {
    const covered = windows.some((window) => day >= window.start && day <= window.end);
    if (!covered) candidates.push(day);
  }

  return { candidates, windows, cycleLengthDays, validGapCount: validGaps.length, reliability };
}
