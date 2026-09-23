// 填工時助手：「今天我動過哪些 issue」「每張我最近一筆工時」與預填演算法（純函式）。
// 消費者：SlimeKit 的填工時視窗（票 02）。碰 OS 的（Chrome History、Zoom）在 SlimeKit，這裡只吃整理好的資料。
//
// 實測（2026-09-24）：
// - `/issues.json?updated_by=me&updated_on=>=日期` 的日期依使用者時區判定（台灣 9/24 00:xx 的寫入在 `>=09-24` 裡），
//   但 updated_by 只代表「我曾經更新過」——9/23 的 80 張候選只有 2 張真的有我當天的 journal，所以一定要逐張比對。
// - 不用 `/activity.json`：不分頁（2540 筆、727 KB），time-entry 事件的時間是登錄時間、不是工作日。
// - `/time_entries.json` 的 `issue_id` **不吃多個 id**（逗號、`|`、`f[]`/`v[]` 都只取第一個或整個被忽略），
//   所以「最近一筆」先用近期窗一次撈我的工時，窗內沒有的才逐張補查。

import { type Client, LawpjError, type Query } from "./client.ts";
import { addDays, toLocal, todayLocal } from "./dates.ts";
import { getIssue, listIssues, type Named } from "./issues.ts";
import { listTimeEntries, normalizeTimeEntry, type RawTimeEntry, type TimeEntry } from "./time.ts";

/** 有限並行的 map（保留輸入順序）。 */
async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export type TouchedIssue = {
  id: number;
  subject: string;
  project: Named;
  /** 當天（台灣時間）我寫的 journal 數（討論或欄位變更都算）。 */
  journalCount: number;
  /** 當天我建立的 issue。 */
  created: boolean;
  /** 當天我最後一次動它的時間（UTC ISO）；排序用。 */
  lastAt: string;
};

/**
 * 某天（台灣時間 `YYYY-MM-DD`）「我」動過的 issue：當天有我寫的 journal，或當天我建立的。依最後動的時間新到舊。
 * 請求數＝2＋候選張數（候選＝我曾更新過、且當天之後有人更新過的 issue），逐張讀 journals 以 `concurrency` 並行。
 * 只登工時不算「動過」（工時不產生 journal）；要已登的看 `listTimeEntries`。
 */
export async function touchedIssues(
  client: Client,
  userId: number,
  date: string,
  opts: { concurrency?: number } = {},
): Promise<TouchedIssue[]> {
  const onDate = (iso?: string) => !!iso && toLocal(iso).date === date;
  const [{ issues: candidates }, { issues: authored }] = await Promise.all([
    listIssues(client, { updatedBy: userId, updatedSince: date, status: "all", limit: 1000 }),
    listIssues(client, { author: userId, createdSince: date, status: "all", limit: 1000 }),
  ]);
  const createdToday = new Map(authored.filter((i) => onDate(i.createdOn)).map((i) => [i.id, i]));
  const checked = await mapLimit(candidates, opts.concurrency ?? 6, async (c) => {
    const mine = ((await getIssue(client, c.id, ["journals"])).journals ?? []).filter((j) => j.user?.id === userId && onDate(j.createdOn));
    return { issue: c, mine };
  });
  const out = new Map<number, TouchedIssue>();
  for (const { issue, mine } of checked) {
    const created = createdToday.get(issue.id);
    if (mine.length === 0 && !created) continue;
    const times = [...mine.map((j) => j.createdOn), ...(created?.createdOn ? [created.createdOn] : [])].sort();
    out.set(issue.id, { id: issue.id, subject: issue.subject, project: issue.project, journalCount: mine.length, created: !!created, lastAt: times.at(-1)! });
  }
  for (const [id, i] of createdToday) {
    if (!out.has(id)) out.set(id, { id, subject: i.subject, project: i.project, journalCount: 0, created: true, lastAt: i.createdOn! });
  }
  return [...out.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

export type LatestTimeEntry = {
  issueId: number;
  entryId: number;
  activity: Named;
  comments: string;
  hours: number;
  spentOn: string;
};

const newerFirst = (a: TimeEntry, b: TimeEntry) =>
  b.spentOn.localeCompare(a.spentOn) || (b.createdOn ?? "").localeCompare(a.createdOn ?? "") || b.id - a.id;

const toLatest = (e: TimeEntry): LatestTimeEntry => ({
  issueId: e.issueId!,
  entryId: e.id,
  activity: e.activity,
  comments: e.comments,
  hours: e.hours,
  spentOn: e.spentOn,
});

/**
 * 每張 issue「我」最近一筆工時（活動＋備註），填工時時沿用。回傳順序同 `issueIds`；沒有歷史的 id 不回。
 * 先撈 `today` 往前 `windowDays` 天我的全部工時（通常 1 個請求），窗內沒有的再逐張查 1 筆。
 * 看不到（403）或不存在（404）的 issue 當作沒有歷史。
 */
export async function latestTimeEntryByIssue(
  client: Client,
  userId: number,
  issueIds: number[],
  opts: { today?: string; windowDays?: number; concurrency?: number } = {},
): Promise<LatestTimeEntry[]> {
  const ids = [...new Set(issueIds)];
  if (ids.length === 0) return [];
  const from = addDays(opts.today ?? todayLocal(), -(opts.windowDays ?? 30));
  const { entries } = await listTimeEntries(client, { userId, from });
  const found = new Map<number, TimeEntry>();
  for (const e of [...entries].sort(newerFirst)) {
    if (e.issueId !== undefined && ids.includes(e.issueId) && !found.has(e.issueId)) found.set(e.issueId, e);
  }
  const missing = ids.filter((id) => !found.has(id));
  await mapLimit(missing, opts.concurrency ?? 6, async (id) => {
    const q: Query = { user_id: userId, issue_id: id, sort: "spent_on:desc,created_on:desc", limit: 100 };
    let data: { time_entries?: RawTimeEntry[] };
    try {
      data = await client.get<{ time_entries?: RawTimeEntry[] }>("/time_entries.json", q);
    } catch (e) {
      // 看不到的 issue（403）或不存在的（404）就當沒有歷史
      if (e instanceof LawpjError && (e.code === "forbidden" || e.code === "not_found")) return;
      throw e;
    }
    // 防萬一（未實測）：若 issue_id 連子任務的工時一起回，只取這張自己的
    const e = (data.time_entries ?? []).map(normalizeTimeEntry).find((x) => x.issueId === id);
    if (e) found.set(id, e);
  });
  return ids.flatMap((id) => (found.has(id) ? [toLatest(found.get(id)!)] : []));
}

// ---- 純函式 ----

export type Visit = { issueId: number; durationSec: number };
export type BrowseTime = { issueId: number; seconds: number };

/**
 * Chrome 造訪依 issue 加總（純函式）。單次造訪以 `capSec`（預設 60 分）封頂；`durationSec` 為 0
 * （分頁還開著時 Chrome 一律記 0）或無效的不計秒數，但 issue 照樣列出、秒數 0。順序依第一次出現。
 */
export function aggregateVisits(visits: Visit[], capSec = 3600): BrowseTime[] {
  const by = new Map<number, number>();
  for (const v of visits) {
    const d = Number.isFinite(v.durationSec) && v.durationSec > 0 ? Math.min(v.durationSec, capSec) : 0;
    by.set(v.issueId, (by.get(v.issueId) ?? 0) + d);
  }
  return [...by].map(([issueId, seconds]) => ({ issueId, seconds }));
}

/** 會議時數（純函式）：實際起訖取到 0.5h、四捨五入（15 分以上進位到 0.5），最少 0.5。 */
export function meetingHours(startIso: string, endIso: string): number {
  const s = Date.parse(startIso);
  const e = Date.parse(endIso);
  if (Number.isNaN(s) || Number.isNaN(e)) throw new LawpjError("invalid_input", `會議起訖時間格式不對：${startIso} ~ ${endIso}`);
  if (e < s) throw new LawpjError("invalid_input", `會議結束早於開始：${startIso} ~ ${endIso}`);
  return Math.max(1, Math.round((e - s) / 1_800_000)) / 2;
}

export type WorklogInput = {
  targetHours: number;
  loggedHours: number;
  fixed: { issueId: number; hours: number }[];
  meetings: { hours: number }[];
  browse: BrowseTime[];
};

export type WorklogRow = { issueId: number; hours: number; source: "fixed" | "browse" };

export type WorklogPrediction = {
  /** 固定項照列，接著 browse（同一張合併、順序依第一次出現）。會議沒有 issue，只算進 meetingHours。 */
  rows: WorklogRow[];
  fixedHours: number;
  meetingHours: number;
  /** 可分給 browse 的時數：max(0, 目標−已登−固定−會議) 往下取到 0.5。 */
  remaining: number;
  browseHours: number;
  /** 本次要登的合計＝固定＋會議＋browse（不含已登）。 */
  total: number;
};

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const r2 = (h: number) => Math.round(h * 100) / 100;

/**
 * 預填（純函式）：剩餘時數依 browse 秒數比例分配，以 0.5h 為一格，最大餘數法讓總和剛好等於剩餘；
 * 秒數 0 的得 0h。餘數同分時給秒數多的，再同就給先出現的。
 */
export function predictWorklog(input: WorklogInput): WorklogPrediction {
  const fixedHours = r2(sum(input.fixed.map((f) => f.hours)));
  const meetings = r2(sum(input.meetings.map((m) => m.hours)));
  const raw = input.targetHours - input.loggedHours - fixedHours - meetings;
  const units = Math.max(0, Math.floor(raw * 2 + 1e-9));
  const browse = aggregateBrowse(input.browse);
  const totalSec = sum(browse.map((b) => b.seconds));
  const alloc = browse.map((b, i) => {
    const quota = totalSec > 0 ? (units * b.seconds) / totalSec : 0;
    return { i, seconds: b.seconds, units: Math.floor(quota + 1e-9), rem: quota - Math.floor(quota + 1e-9) };
  });
  if (totalSec > 0) {
    let left = units - sum(alloc.map((a) => a.units));
    const order = [...alloc].filter((a) => a.seconds > 0).sort((a, b) => b.rem - a.rem || b.seconds - a.seconds || a.i - b.i);
    for (const a of order) {
      if (left <= 0) break;
      a.units++;
      left--;
    }
  }
  const browseRows: WorklogRow[] = browse.map((b, i) => ({ issueId: b.issueId, hours: alloc[i]!.units / 2, source: "browse" }));
  const browseHours = sum(browseRows.map((r) => r.hours));
  return {
    rows: [...input.fixed.map((f): WorklogRow => ({ issueId: f.issueId, hours: f.hours, source: "fixed" })), ...browseRows],
    fixedHours,
    meetingHours: meetings,
    remaining: units / 2,
    browseHours,
    total: r2(fixedHours + meetings + browseHours),
  };
}

function aggregateBrowse(browse: BrowseTime[]): BrowseTime[] {
  const by = new Map<number, number>();
  for (const b of browse) by.set(b.issueId, (by.get(b.issueId) ?? 0) + (Number.isFinite(b.seconds) && b.seconds > 0 ? b.seconds : 0));
  return [...by].map(([issueId, seconds]) => ({ issueId, seconds }));
}
