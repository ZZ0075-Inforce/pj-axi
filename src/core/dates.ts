// 日期工具。LawPJ 的時間戳是 UTC（`2026-09-22T17:27:52Z`），而「今天」一律以台灣時間（UTC+8）判定。

export const TW_OFFSET_HOURS = 8;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDate(s: unknown): s is string {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 把某個時刻換成 UTC+offset 的 `YYYY-MM-DD HH:mm`。 */
export function toLocal(iso: string | Date, offsetHours = TW_OFFSET_HOURS): { date: string; time: string } {
  const t = (typeof iso === "string" ? new Date(iso) : iso).getTime() + offsetHours * 3600_000;
  const d = new Date(t);
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
  };
}

/** 時間戳 → 台灣時間 `YYYY-MM-DD HH:mm`，給人看的輸出用；沒有值回 undefined，解析不了的原樣回。 */
export function formatLocal(iso: string | undefined): string | undefined {
  if (!iso || Number.isNaN(Date.parse(iso))) return iso || undefined;
  const { date, time } = toLocal(iso);
  return `${date} ${time}`;
}

export function todayLocal(now: Date = new Date(), offsetHours = TW_OFFSET_HOURS): string {
  return toLocal(now, offsetHours).date;
}

/** 日期字串加減天數。 */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 0＝週日 … 6＝週六。 */
export function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export function isWeekend(date: string): boolean {
  const w = weekday(date);
  return w === 0 || w === 6;
}

/** 從 `start`（含）起算的 `count` 個工作日（只跳週六日；國定假日沒有資料來源）。 */
export function workdays(start: string, count: number): string[] {
  const out: string[] = [];
  let d = start;
  while (out.length < count) {
    if (!isWeekend(d)) out.push(d);
    d = addDays(d, 1);
  }
  return out;
}

/** 浮點時數格式化：13.899999 → 13.9、1.0 → 1。 */
export function roundHours(h: number): number {
  return Math.round(h * 100) / 100;
}
