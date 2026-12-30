// time list｜create｜delete、activity、gantt get｜set、ref …、home（無參數）

import {
  addDays,
  applyPlan,
  createTimeEntry,
  deleteTimeEntry,
  getGantt,
  getIssue,
  getTimeEntry,
  issuesMissingEstimate,
  latestTimeEntryByIssue,
  LawpjError,
  listActivity,
  listAllowedStatuses,
  listAssignable,
  listIssues,
  listMembers,
  listPriorities,
  listStatuses,
  listTimeActivities,
  listTimeEntries,
  listTrackers,
  missingEstimateMessage,
  parseIssueId,
  planDiff,
  todayLocal,
  touchedIssues,
  validateTimeEntry,
  workdays,
  isDate,
  issueSubjects,
  isUnknownOutcome,
  roundHours,
  type Client,
  type NewTimeEntry,
  HELD_BACK,
  UNKNOWN_WAIT,
  needsCheck,
  type CellEdit,
  unsentAllocations,
} from "../../core/index.ts";
import { APPLY_OPTION, bool, type Command, dateArg, intArg, needPositional, str } from "../command.ts";
import { readJson } from "../context.ts";
import { compact, print, UsageError, withHelp, writeProgress } from "../output.ts";

export const timeList: Command = {
  name: "time list",
  summary: "列我的工時（預設今天）",
  usage: "pj-axi time list [--date <日期|today>] [--from <日期> --to <日期>] [--issue <id>] [--anyone]",
  options: { date: { type: "string" }, from: { type: "string" }, to: { type: "string" }, issue: { type: "string" }, anyone: { type: "boolean" } },
  notes: ["--issue 給了而沒給日期時，列該 issue 的全部工時（不限今天）。", "--anyone 列所有人的工時，多一欄 user（登記人）。"],
  async run(ctx, v) {
    const c = ctx();
    const issueId = str(v.issue) ? parseIssueId(str(v.issue)!) : undefined;
    let from = dateArg(v.from, "from");
    let to = dateArg(v.to, "to");
    const date = dateArg(v.date, "date");
    if (date) from = to = date;
    if (!from && !to && issueId === undefined) from = to = todayLocal();
    const userId = bool(v.anyone) ? undefined : (await c.me()).id;
    const { entries, totalCount, totalHours } = await listTimeEntries(c.client, { userId, issueId, from, to });
    const subjects = await issueSubjects(c.client, entries.flatMap((e) => (e.issueId === undefined ? [] : [e.issueId])));
    const out: Record<string, unknown> = {
      range: from || to ? `${from ?? ""}~${to ?? ""}` : "全部",
      totalCount,
      totalHours,
      entries: entries.map((e) => ({
        id: e.id,
        date: e.spentOn,
        ...(userId === undefined ? { user: e.user?.name ?? "" } : {}),
        issue: e.issueId ?? "",
        subject: e.issueId === undefined ? "" : (subjects.get(e.issueId) ?? ""),
        hours: e.hours,
        activity: e.activity.name,
        comments: e.comments,
      })),
    };
    if (entries.length === 0) out.message = "這段期間沒有工時";
    print(out, ["登工時：pj-axi time create --plan <entries.json>"]);
  },
};

export const timeTouched: Command = {
  name: "time touched",
  summary: "某天我動過的 issue（當天有我的 journal 或我建的），附當天已登與我最近一筆工時的活動／備註",
  usage: "pj-axi time touched [--date <日期|today>]",
  options: { date: { type: "string" } },
  notes: [
    "動過＝當天（台灣時間）有我寫的 journal（討論或改欄位），或當天我建立；只登工時不算。",
    "last* 欄是這張 issue 我最近一筆工時，登工時可沿用活動與備註；沒有歷史就空白。",
    "候選要逐張讀 journals，張數多時要幾秒。",
  ],
  async run(ctx, v) {
    const c = ctx();
    const date = dateArg(v.date, "date") ?? todayLocal();
    const me = await c.me();
    const touched = await touchedIssues(c.client, me.id, date);
    const [latest, logged] = await Promise.all([
      latestTimeEntryByIssue(c.client, me.id, touched.map((t) => t.id), { today: date }),
      listTimeEntries(c.client, { userId: me.id, from: date, to: date }),
    ]);
    const byIssue = new Map(latest.map((l) => [l.issueId, l]));
    const loggedBy = new Map<number, number>();
    for (const e of logged.entries) if (e.issueId) loggedBy.set(e.issueId, (loggedBy.get(e.issueId) ?? 0) + e.hours);
    const out: Record<string, unknown> = {
      date,
      loggedHours: logged.totalHours,
      totalCount: touched.length,
      issues: touched.map((t) => {
        const l = byIssue.get(t.id);
        return {
          id: t.id,
          subject: t.subject,
          journals: t.journalCount,
          created: t.created,
          logged: loggedBy.get(t.id) ?? 0,
          lastActivity: l ? `${l.activity.name} (${l.activity.id})` : "",
          lastComments: l?.comments ?? "",
          lastOn: l?.spentOn ?? "",
        };
      }),
    };
    if (touched.length === 0) out.message = "這天沒有動過任何 issue（只登工時不算）";
    print(out, ["登工時：pj-axi time create --plan <entries.json>", `當天已登明細：pj-axi time list --date ${date}`]);
  },
};

/**
 * 送出前拿本人已登的工時對照 plan：每天的合計，以及和已登那筆完全相同的提醒。
 * 只提醒、不擋（同一天在同一張單登兩筆是合理的），所以查詢失敗也不能讓指令失敗。
 */
async function loggedCheck(client: Client, me: () => Promise<{ id: number }>, entries: NewTimeEntry[]) {
  const dates = [...new Set(entries.map((e) => e.spentOn))].sort();
  let logged: Awaited<ReturnType<typeof listTimeEntries>>["entries"] | undefined;
  const warnings: string[] = [];
  try {
    ({ entries: logged } = await listTimeEntries(client, { userId: (await me()).id, from: dates[0], to: dates.at(-1) }));
  } catch (err) {
    warnings.push(`沒查到當天已登時數，也沒有比對是否重複登：${(err as Error).message}`);
  }
  const days = dates.map((date) => {
    const adding = roundHours(entries.reduce((s, e) => (e.spentOn === date ? s + e.hours : s), 0));
    // 沒查到時不能填 0：使用者會以為那天還沒登過
    if (!logged) return { date, logged: "沒查到", adding, total: "沒查到" };
    const before = roundHours(logged.reduce((s, t) => (t.spentOn === date ? s + t.hours : s), 0));
    return { date, logged: before, adding, total: roundHours(before + adding) };
  });
  entries.forEach((e, i) => {
    const same = (logged ?? []).filter(
      (t) => t.spentOn === e.spentOn && t.issueId === e.issueId && roundHours(t.hours) === e.hours && t.activity.id === e.activityId,
    );
    if (same.length === 0) return;
    const ids = same.map((t) => `#${t.id}`).join("、");
    warnings.push(`第 ${i + 1} 筆（${e.spentOn} issue ${e.issueId} ${e.hours}h）和已登的工時 ${ids} 同日期、issue、時數與活動，確認不是重複登`);
  });
  return { days, warnings };
}

export const timeCreate: Command = {
  name: "time create",
  summary: "依 plan 登工時（預設只預覽，--apply 才寫入）",
  usage: "pj-axi time create --plan <entries.json|-> [--apply]",
  options: { plan: { type: "string" }, ...APPLY_OPTION },
  notes: [
    'plan：{"entries":[{"issue_id":214808,"hours":1.5,"activity_id":9,"comments":"單元測試","spent_on":"2026-09-23"}]}',
    "activity_id 必填（LawPJ 沒有預設活動）：pj-axi ref activities。",
    "預覽的 days 是每天本人已登、這次與合計；已登過日期、issue、時數、活動都相同的一筆時列在 warnings（--apply 也印）。只提醒，不擋。",
  ],
  async run(ctx, v) {
    const planPath = str(v.plan);
    if (!planPath) throw new UsageError("缺少 --plan", [this.usage]);
    const raw = readJson(planPath) as { entries?: unknown };
    const list = Array.isArray(raw) ? raw : raw.entries;
    if (!Array.isArray(list) || list.length === 0) throw new LawpjError("invalid_input", "plan.entries 為空");
    const entries = list.map((e, i) => validateTimeEntry((e ?? {}) as Record<string, unknown>, i));
    const c = ctx();
    const acts = await listTimeActivities(c.client);
    const actName = (id: number) => {
      const a = acts.find((x) => x.id === id);
      if (!a) throw new LawpjError("invalid_input", `activity_id ${id} 不存在；用 pj-axi ref activities 查`);
      return a.name;
    };
    const ids = [...new Set(entries.map((e) => e.issueId))];
    const subjects = await issueSubjects(c.client, ids);
    // 清單查詢對看不到或不存在的單只是不回、不報錯，要自己對出缺哪幾張
    const missing = ids.filter((id) => !subjects.has(id));
    if (missing.length) {
      throw new LawpjError("not_found", `這些 issue 查無或沒有權限：${missing.join(", ")}`, { hint: "整份 plan 都沒有登；確認 issue_id。" });
    }
    const rows = entries.map((e) => ({ date: e.spentOn, issue: e.issueId, subject: subjects.get(e.issueId) ?? "", hours: e.hours, activity: actName(e.activityId), comments: e.comments }));
    const total = roundHours(entries.reduce((s, e) => s + e.hours, 0));
    // 要在寫入前查：寫完才查，剛登的這幾筆會被當成重複
    const { days, warnings } = await loggedCheck(c.client, c.me, entries);
    const warned = warnings.length ? { warnings } : {};
    if (!bool(v.apply)) {
      print({ mode: "preview", count: rows.length, totalHours: total, entries: rows, days, ...warned }, ["確認後同一指令加 --apply 才會登"]);
      return;
    }
    const results: Record<string, unknown>[] = [];
    let fail = 0;
    let held = false;
    const dates = [...new Set(entries.map((e) => e.spentOn))];
    const lookup = (d: string) => `pj-axi time list --date ${d}`;
    const progress = writeProgress(entries.length, dates.map(lookup).join("、"));
    for (const e of entries) {
      const row = { date: e.spentOn, issue: e.issueId, hours: e.hours };
      if (held) {
        fail++;
        results.push({ ok: false, id: "", ...row, error: HELD_BACK });
        continue;
      }
      progress.send(`issue ${e.issueId} ${e.spentOn} ${e.hours}h`);
      try {
        const t = await createTimeEntry(c.client, e);
        results.push({ ok: true, id: t.id, date: t.spentOn, issue: e.issueId, hours: t.hours });
        progress.done(`ok（id ${t.id}）`);
      } catch (err) {
        fail++;
        const error = (err as Error).message;
        held = isUnknownOutcome(error);
        results.push({ ok: false, id: "", ...row, error });
        progress.done(error);
      }
    }
    const ok = entries.length - fail;
    const unknown = new Set(results.filter((r) => isUnknownOutcome(r.error as string | undefined)).map((r) => String(r.date)));
    const resend =
      (ok ? `成功的 ${ok} 筆已經登入：整份 plan 重跑會重複登工時，只重送失敗的` : "只重送失敗的") +
      (unknown.size ? "與未送出的；結果不明那筆先查，確認沒登到才重送" : "");
    const help = unknown.size
      ? [...[...unknown].map((d) => `先查當天工時：${lookup(d)}`), UNKNOWN_WAIT, resend]
      : [...(fail ? [resend] : []), ...dates.map((d) => `查工時：${lookup(d)}`)];
    print({ mode: "applied", summary: { ok: entries.length - fail, fail, total: entries.length }, results, ...warned }, help);
    if (fail) process.exitCode = 1;
  },
};

export const timeDelete: Command = {
  name: "time delete",
  summary: "刪一筆工時（預設只預覽，--apply 才刪）",
  usage: "pj-axi time delete <time_entry_id> [--apply]",
  options: { ...APPLY_OPTION },
  notes: ["預覽與結果列出登記人、專案與 issue 標題；登記人不是你時另列 warning。"],
  async run(ctx, v, pos) {
    const id = intArg(needPositional(pos, 0, "time_entry_id", this.usage), "time_entry_id")!;
    const c = ctx();
    const t = await getTimeEntry(c.client, id);
    const me = await c.me();
    const subject = t.issueId === undefined ? undefined : (await issueSubjects(c.client, [t.issueId])).get(t.issueId);
    const row = {
      id: t.id,
      date: t.spentOn,
      user: t.user?.name ?? "",
      project: t.project.name,
      issue: t.issueId ?? "",
      subject: subject ?? "",
      hours: t.hours,
      activity: t.activity.name,
      comments: t.comments,
    };
    const owner =
      t.user?.id === me.id
        ? {}
        : { warning: t.user ? `這筆工時不是你的：登記人是 ${t.user.name}` : "讀不到登記人，無法確認這筆工時是你的" };
    if (!bool(v.apply)) {
      print({ mode: "preview", delete: row, ...owner }, ["確認後加 --apply 才會刪"]);
      return;
    }
    await withHelp(deleteTimeEntry(c.client, id), [`先查當天工時確認刪掉了沒：pj-axi time list --date ${t.spentOn}`]);
    print({ mode: "applied", deleted: row, ...owner });
  },
};

const ACTIVITY_SHOWN = 200;

export const activity: Command = {
  name: "activity",
  summary: "我在 LawPJ 寫入過的事件（建 issue、改欄位、討論、附件、工時）；預設今天",
  usage: "pj-axi activity [--date <日期|today>] [--all]",
  options: { date: { type: "string" }, all: { type: "boolean" } },
  notes: ["不含瀏覽：只看不改的 issue 不會出現。時間已換成台灣時間。", `最多列 ${ACTIVITY_SHOWN} 筆；超過時輸出寫明還有幾筆沒列。`],
  async run(ctx, v) {
    const c = ctx();
    const me = await c.me();
    const date = bool(v.all) ? undefined : (dateArg(v.date, "date") ?? todayLocal());
    const events = await listActivity(c.client, me.id, { date });
    const out: Record<string, unknown> = {
      date: date ?? "全部",
      totalCount: events.length,
      events: events.slice(0, ACTIVITY_SHOWN).map((e) => ({ time: `${e.localDate} ${e.localTime}`, type: e.type, issue: e.issueId ?? "", title: e.title })),
    };
    if (events.length === 0) out.message = "這天沒有任何寫入事件";
    const hidden = events.length - ACTIVITY_SHOWN;
    if (hidden > 0) out.message = `只列 ${ACTIVITY_SHOWN} 筆，還有 ${hidden} 筆沒列`;
    print(out);
  },
};

export const ganttGet: Command = {
  name: "gantt get",
  summary: "甘特逐日分配（預設：我、從今天起 10 個工作日、未結案）",
  usage: "pj-axi gantt get [--from <日期>] [--to <日期>] [--days N] [--include-closed]",
  options: { from: { type: "string" }, to: { type: "string" }, days: { type: "string" }, "include-closed": { type: "boolean" } },
  notes: ["cells 欄：日期=時數，* 表示手動調整分配（custom）。父 issue 的時數是子任務合計，不要重複算。"],
  async run(ctx, v) {
    const c = ctx();
    const me = await c.me();
    const from = dateArg(v.from, "from") ?? todayLocal();
    const days = workdays(from, intArg(v.days, "days") ?? 10);
    const to = dateArg(v.to, "to") ?? days[days.length - 1]!;
    const window = str(v.to) ? dateRange(from, to).filter((d) => !isWeekendDate(d)) : days;
    const { issues } = await getGantt(c.client, { assigneeId: me.id, from, to });
    const shown = issues.filter((i) => bool(v["include-closed"]) || !i.closed);
    const parents = new Set(shown.map((i) => i.parentIssueId).filter(Boolean));
    const totals: Record<string, number> = {};
    const rows = shown.map((i) => {
      const cells = window
        .filter((d) => (i.resources[d]?.hours ?? 0) > 0)
        .map((d) => `${d.slice(5)}=${i.resources[d]!.hours}${i.resources[d]!.custom ? "*" : ""}`)
        .join(" ");
      if (!parents.has(i.id)) for (const d of window) totals[d] = (totals[d] ?? 0) + (i.resources[d]?.hours ?? 0);
      return {
        id: i.id,
        name: i.name,
        remaining: i.estimatedHours !== undefined ? Math.round((i.estimatedHours - i.spentHours) * 100) / 100 : "",
        start: i.startDate ?? "",
        due: i.dueDate ?? "",
        parent: parents.has(i.id) ? "是" : "",
        cells,
      };
    });
    const out: Record<string, unknown> = {
      window: `${window[0]}~${window[window.length - 1]}`,
      totalCount: rows.length,
      daily: window.map((d) => ({ date: d, hours: Math.round((totals[d] ?? 0) * 100) / 100 })),
      issues: rows,
    };
    if (rows.length === 0) out.message = "這段期間甘特上沒有指派給你的 issue";
    print(out, ["改分配：pj-axi gantt set --plan <cells.json>"]);
  },
};

function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
const isWeekendDate = (d: string) => {
  const w = new Date(`${d}T00:00:00Z`).getUTCDay();
  return w === 0 || w === 6;
};

export const ganttSet: Command = {
  name: "gantt set",
  summary: "改甘特逐日分配＋起訖貼齊（預設只預覽，--apply 才寫入）",
  usage: "pj-axi gantt set --plan <cells.json|-> [--apply]",
  options: { plan: { type: "string" }, ...APPLY_OPTION },
  notes: [
    'plan：{"from":"2026-09-24","to":"2026-10-07","cells":[{"issue":214808,"date":"2026-09-24","hours":2}]}',
    "改過的格子一律寫成手動調整分配；有編輯的 issue 起訖兩端貼齊窗內第一個／最後一個有排時數的工作日。",
    "LawPJ 整包取代分配：有編輯的 issue 只寫回 from～to 內的工作日，範圍外與週末的排定時數會消失。避免方法：from／to 拉到涵蓋整張 issue 的起訖（週末的時數拉範圍也保不住）。",
    "預覽與 --apply 在 removed 逐日列出會消失的時數；某張在範圍內全清成 0 時改列 unverified（會不會移除沒實測過）。只查到 issue 的起訖為止，過去日子的分配讀不到、不會列出。",
    "--apply 改完起訖會讀回核對：不符或讀不到的那張標 ok: false、分配不寫。分配本身不讀回。",
  ],
  async run(ctx, v) {
    const planPath = str(v.plan);
    if (!planPath) throw new UsageError("缺少 --plan", [this.usage]);
    const p = readJson(planPath) as { from?: string; to?: string; cells?: { issue?: unknown; date?: unknown; hours?: unknown }[] };
    if (!isDate(p.from) || !isDate(p.to) || p.from > p.to) throw new LawpjError("invalid_input", "plan.from／plan.to 要 YYYY-MM-DD 且 from ≤ to");
    if (!Array.isArray(p.cells) || p.cells.length === 0) throw new LawpjError("invalid_input", "plan.cells 為空");
    const window = dateRange(p.from, p.to).filter((d) => !isWeekendDate(d));
    const edits: CellEdit[] = p.cells.map((cell, i) => {
      const issueId = Number(cell.issue);
      const hours = Number(cell.hours);
      if (!Number.isInteger(issueId) || issueId <= 0) throw new LawpjError("invalid_input", `第 ${i + 1} 格缺 issue`);
      if (!isDate(cell.date) || !window.includes(cell.date)) throw new LawpjError("invalid_input", `第 ${i + 1} 格的 date 不在窗內工作日：${String(cell.date)}`);
      if (!(hours >= 0) || hours > 24) throw new LawpjError("invalid_input", `第 ${i + 1} 格的 hours 要介於 0～24`);
      return { issueId, date: cell.date, hours };
    });
    const c = ctx();
    const me = await c.me();
    const { issues } = await getGantt(c.client, { assigneeId: me.id, from: p.from, to: p.to });
    const known = new Set(issues.map((i) => i.id));
    const missing = [...new Set(edits.map((e) => e.issueId))].filter((id) => !known.has(id));
    if (missing.length) {
      throw new LawpjError("invalid_input", `這些 issue 不在你的甘特資源裡（沒指派給你或已結案）：${missing.join(", ")}`);
    }
    const diff = planDiff(issues, edits, window);
    const out: Record<string, unknown> = {
      allocations: diff.allocations.map((a) => ({ issue: a.issueId, date: a.date, before: a.before, after: a.after })),
      dates: diff.dates.map((d) =>
        compact({
          issue: d.issueId,
          start: d.startAfter ? `${d.startBefore ?? "（無）"} → ${d.startAfter}` : undefined,
          due: d.dueAfter ? `${d.dueBefore ?? "（無）"} → ${d.dueAfter}` : undefined,
        }),
      ),
    };
    if (diff.allocations.length === 0 && diff.dates.length === 0) {
      print({ mode: "preview", message: "沒有任何變更" });
      return;
    }
    const noEstimate = issuesMissingEstimate(issues, edits, window);
    if (noEstimate.length) throw new LawpjError("invalid_input", missingEstimateMessage(noEstimate));
    // 甘特只回查詢區間內的分配：要列出會消失的日子得另外讀到 issue 的起訖。寫入仍用上面那次讀到的 issues。
    const editIds = new Set(edits.map((e) => e.issueId));
    const edited = issues.filter((i) => editIds.has(i.id));
    const wideFrom = [p.from, ...edited.flatMap((i) => i.startDate ?? [])].sort()[0]!;
    const wideTo = [p.to, ...edited.flatMap((i) => i.dueDate ?? [])].sort().at(-1)!;
    const full = wideFrom < p.from || wideTo > p.to ? (await getGantt(c.client, { assigneeId: me.id, from: wideFrom, to: wideTo })).issues : issues;
    const unsent = unsentAllocations(full, edits, window);
    const today = todayLocal();
    // LawPJ 對過去的日子一律回 0 分配，那幾天列不出來
    const startedEarlier = edited.filter((i) => i.startDate && i.startDate < p.from! && i.startDate < today).map((i) => i.id);
    const losses = (skipped: number[]) => {
      const rows = unsent.filter((u) => !skipped.includes(u.issueId));
      const list = (zeroOnly: boolean) => rows.filter((u) => u.zeroOnly === zeroOnly).map((u) => ({ issue: u.issueId, date: u.date, hours: u.hours }));
      const removed = list(false);
      const unverified = list(true);
      const past = startedEarlier.filter((id) => !skipped.includes(id));
      const warnings = [
        ...(removed.length
          ? ["removed 這些日子在 from～to 之外或是週末，不會寫回，LawPJ 整包取代後排定時數會消失；要保留就把 from／to 拉到涵蓋整張 issue（週末的時數拉範圍也保不住）"]
          : []),
        ...(unverified.length
          ? ["unverified 這些日子不會寫回，而該張在範圍內全清成 0：LawPJ 只收到 0 時會移除還是保留它們，沒有實測過"]
          : []),
        ...(past.length ? [`${past.map((id) => `#${id}`).join("、")} 起日早於今天：過去日子的分配讀不到，沒列在清單上`] : []),
      ];
      return compact({ removed: removed.length ? removed : undefined, unverified: unverified.length ? unverified : undefined, warnings: warnings.length ? warnings : undefined });
    };
    if (!bool(v.apply)) {
      print({ mode: "preview", ...out, ...losses([]) }, ["確認後同一指令加 --apply 才會寫入"]);
      return;
    }
    const check = [`先讀回現況確認哪些已寫入：pj-axi gantt get --from ${p.from} --to ${p.to}`];
    const r = await withHelp(applyPlan(c.client, { issues, edits, window, userId: me.id }), check, diff.dates.length > 0);
    const unknown = r.dateResults.some((d) => needsCheck(d.error));
    const applied: Record<string, unknown> = {
      mode: "applied",
      ...out,
      ...losses(r.skippedIssueIds),
      dateResults: r.dateResults.map((d) => compact({ issue: d.issueId, ok: d.ok, error: d.error })),
    };
    if (r.skippedIssueIds.length) {
      applied.skippedAllocations = `起訖${unknown ? "沒確認改成" : "沒改成"}，這些 issue 的分配沒寫：${r.skippedIssueIds.join(", ")}`;
    }
    print(applied, unknown ? [...check, UNKNOWN_WAIT] : ["讀回確認：pj-axi gantt get"]);
    if (r.dateResults.some((d) => !d.ok)) process.exitCode = 1;
  },
};

export const ref: Command = {
  name: "ref",
  summary: "查表：trackers｜statuses｜priorities｜activities｜members（--issue 或 --project）",
  usage: "pj-axi ref <trackers|statuses|priorities|activities|members> [--issue <id>] [--project <project_id>]",
  options: { issue: { type: "string" }, project: { type: "string" } },
  notes: [
    "statuses 不帶 --issue 是全域清單；帶 --issue <id> 列這張 issue 現在（以你的身分）能轉去的狀態。",
    "members --issue <id> 列這張 issue 真正可指派的人（含群組），比 --project 的專案成員精確；--project 列全部成員。",
    "priorities 是處理時限（8hr／16hr 應處理、高-五日內…），isDefault 是建立時不指定的預設值；issue create／update 用 priority_id 設定。",
  ],
  async run(ctx, v, pos) {
    const what = needPositional(pos, 0, "要查的表", this.usage);
    const c = ctx();
    if (what === "trackers") return print({ trackers: await listTrackers(c.client) });
    if (what === "statuses") {
      const issueArg = str(v.issue);
      if (!issueArg) return print({ statuses: await listStatuses(c.client) });
      const id = parseIssueId(issueArg);
      const [allowed, all] = await Promise.all([listAllowedStatuses(c.client, id), listStatuses(c.client)]);
      if (allowed === undefined) {
        throw new LawpjError("http_error", "查不到這張 issue 的允許狀態（Easy 的 allowed_issue_statuses 端點不可用）", {
          hint: "改用 pj-axi ref statuses 看全域清單；送出後以 notApplied 判斷是否生效",
        });
      }
      const closed = new Set(all.filter((s) => s.isClosed).map((s) => s.id));
      const out: Record<string, unknown> = { issue: id, allowed: allowed.map((a) => ({ ...a, isClosed: closed.has(a.id) })) };
      if (allowed.length === 0) out.message = "這張 issue 目前不能轉任何狀態（已關閉的 issue 常見）";
      return print(out);
    }
    if (what === "priorities") return print({ priorities: await listPriorities(c.client) });
    if (what === "activities") {
      const acts = await listTimeActivities(c.client);
      return print({ activities: acts.filter((a) => a.active).map((a) => ({ id: a.id, name: a.name })) });
    }
    if (what === "members") {
      let projectId = intArg(v.project, "project");
      if (projectId === undefined) {
        const issueArg = str(v.issue);
        if (!issueArg) throw new UsageError("members 要給 --issue <id> 或 --project <project_id>");
        const id = parseIssueId(issueArg);
        const assignable = await listAssignable(c.client, id);
        if (assignable) {
          const out: Record<string, unknown> = {
            issue: id,
            source: "assignable",
            totalCount: assignable.users.length,
            members: assignable.users.map((u) => ({ userId: u.id, name: u.name })),
          };
          if (assignable.groups.length) out.groups = assignable.groups;
          return print(out);
        }
        projectId = (await getIssue(c.client, id)).project.id;
      }
      const members = await listMembers(c.client, projectId);
      return print({ projectId, totalCount: members.length, members });
    }
    throw new UsageError(`不認得的表：${what}`, [this.usage]);
  },
};

/** 無參數：內容優先——我是誰、未結案數、今天已登（AXI 原則 8）。 */
export async function home(ctx: () => import("../context.ts").Ctx): Promise<void> {
  const c = ctx();
  const me = await c.me();
  const today = todayLocal();
  const [{ issues, totalCount }, { totalHours, entries }] = await Promise.all([
    listIssues(c.client, { assignedTo: "me", sort: "updated_on:desc", limit: 5 }),
    listTimeEntries(c.client, { userId: me.id, from: today, to: today }),
  ]);
  print(
    {
      bin: "pj-axi",
      description: "LawPJ（Easy Redmine）查詢與寫入，給 AI 代理用的 CLI",
      me: `${me.name} (id ${me.id})`,
      today,
      todayLogged: { hours: totalHours, entries: entries.length },
      openIssues: totalCount,
      recent: issues.map((i) => ({ id: i.id, subject: i.subject, status: i.status.name, project: i.project.name })),
    },
    [
      "pj-axi issue get <id> --journals --attachments",
      "pj-axi issue list --project <需求單號>",
      "pj-axi time list --date today",
      "pj-axi --help",
    ],
  );
}
