// issue 之間的關聯（Redmine issue relations）。新增與移除只處理「相關」（relates）：其他類型會連帶改日期
// 或限制結案，且刪掉後 pj-axi 加不回去。
//
// 實測（docs/api-notes.md）：POST 回應的 `id` 是 null，「相關」又固定存成編號小的在前，
// 所以寫入後一律讀回 issue，用兩端的編號找那一筆。

import { type Client, HELD_BACK, isUnknownOutcome, LawpjError } from "./client.ts";
import { getIssue, type Issue, type IssueDetail, listIssues } from "./issues.ts";

export const RELATES = "relates";

/** 讀回失敗時 `error` 的開頭：寫入已被伺服器接受，重送前要先查現況。 */
export const UNVERIFIED_RELATION = "寫入成功但讀回失敗";

// [這張是 issue_id 那端, 這張是 issue_to_id 那端]
const LABELS: Record<string, [string, string]> = {
  relates: ["相關", "相關"],
  duplicates: ["重複", "被重複"],
  blocks: ["阻擋", "被阻擋"],
  precedes: ["先於", "後於"],
  copied_to: ["複製到", "複製自"],
};

export type Relation = {
  id: number;
  /** 對方的 issue 編號。 */
  otherId: number;
  type: string;
  /** 從這張 issue 看出去的類型名稱；認不得的類型照原文。 */
  label: string;
};

/** 這張 issue 的關聯（要用 `include=relations` 讀到的 issue）。 */
export function relationsOf(issue: IssueDetail): Relation[] {
  return (issue.relations ?? []).map((r) => {
    const outward = r.issueId === issue.id;
    return {
      id: r.id,
      otherId: outward ? r.issueToId : r.issueId,
      type: r.relationType,
      label: LABELS[r.relationType]?.[outward ? 0 : 1] ?? r.relationType,
    };
  });
}

/** 一批 issue 的現況（含已結案、可跨專案），每 100 張一個請求。看不到或不存在的 id 不在結果裡。 */
export async function issuesById(client: Client, ids: number[]): Promise<Map<number, Issue>> {
  const unique = [...new Set(ids)];
  const out = new Map<number, Issue>();
  for (let i = 0; i < unique.length; i += 100) {
    const { issues } = await listIssues(client, { issueIds: unique.slice(i, i + 100), status: "all", limit: 100 });
    for (const it of issues) out.set(it.id, it);
  }
  return out;
}

export type RelateCandidate = {
  issue: IssueDetail;
  /** 兩張之間已經有的關聯；有值就不送。 */
  existing?: Relation;
};

/** 逐張讀對方、比對現有關聯（不發任何寫入）。父子單與讀不到的單直接丟錯，整批不做。 */
export async function previewRelate(
  client: Client,
  id: number,
  others: number[],
): Promise<{ issue: IssueDetail; candidates: RelateCandidate[] }> {
  const issue = await getIssue(client, id, ["relations"]);
  const relations = relationsOf(issue);
  const candidates: RelateCandidate[] = [];
  for (const otherId of others) {
    const other = await getIssue(client, otherId);
    if (other.parentId === id || issue.parentId === otherId) {
      throw new LawpjError("invalid_input", `#${id} 和 #${otherId} 是父子單，不能再加關聯`);
    }
    candidates.push({ issue: other, existing: relations.find((r) => r.otherId === otherId) });
  }
  return { issue, candidates };
}

export type UnrelateCandidate = {
  otherId: number;
  /** 看不到對方時沒有值。 */
  issue?: Issue;
  /** 兩張之間的關聯；沒有就不送。 */
  relation?: Relation;
  /** 依這張 issue 的變更紀錄；查不到時沒有值。 */
  addedBy?: { id: number; name: string };
};

export async function previewUnrelate(
  client: Client,
  id: number,
  others: number[],
): Promise<{ issue: IssueDetail; candidates: UnrelateCandidate[] }> {
  const issue = await getIssue(client, id, ["relations", "journals"]);
  const relations = relationsOf(issue);
  const known = await issuesById(client, others);
  const candidates = others.map((otherId): UnrelateCandidate => {
    const relation = relations.find((r) => r.otherId === otherId);
    // journals 已是時間正序：移除又重加過的，取最後一次加的人
    const added = relation
      ? (issue.journals ?? []).filter((j) => j.details.some((d) => d.property === "relation" && d.newValue === String(otherId))).at(-1)
      : undefined;
    return { otherId, issue: known.get(otherId), relation, addedBy: added?.user };
  });
  return { issue, candidates };
}

export type RelationResult = {
  /** 對方的 issue 編號。 */
  key: number;
  ok: boolean;
  relationId?: number;
  error?: string;
};

/** 逐筆寫入的進度回呼；沒送出的筆不會呼叫。`onResult` 在讀回比對之後。 */
export type RelationProgress = {
  onSend?(key: number): void;
  onResult?(result: RelationResult): void;
};

type Outcome = { results: RelationResult[]; summary: { ok: number; fail: number; total: number } };

/** 逐筆寫、逐筆讀回；單筆失敗續跑，寫入結果不明就停下，之後的不送。 */
async function writeEach<T>(
  client: Client,
  id: number,
  items: T[],
  keyOf: (item: T) => number,
  write: (item: T) => Promise<unknown>,
  verify: (item: T, relations: Relation[]) => Omit<RelationResult, "key">,
  progress: RelationProgress,
): Promise<Outcome> {
  const results: RelationResult[] = [];
  let held = false;
  for (const item of items) {
    const key = keyOf(item);
    if (held) {
      results.push({ key, ok: false, error: HELD_BACK });
      continue;
    }
    progress.onSend?.(key);
    let result: RelationResult;
    let sent = false;
    try {
      await write(item);
      sent = true;
      result = { key, ...verify(item, relationsOf(await getIssue(client, id, ["relations"]))) };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      held = !sent && isUnknownOutcome(message);
      result = { key, ok: false, error: sent ? `${UNVERIFIED_RELATION}：${message}` : message };
    }
    results.push(result);
    progress.onResult?.(result);
  }
  const ok = results.filter((r) => r.ok).length;
  return { results, summary: { ok, fail: results.length - ok, total: results.length } };
}

export function applyRelate(client: Client, id: number, others: number[], progress: RelationProgress = {}): Promise<Outcome> {
  return writeEach(
    client,
    id,
    others,
    (otherId) => otherId,
    (otherId) => client.send("POST", `/issues/${id}/relations.json`, { relation: { issue_to_id: otherId, relation_type: RELATES } }),
    (otherId, relations) => {
      const made = relations.find((r) => r.otherId === otherId && r.type === RELATES);
      return made
        ? { ok: true, relationId: made.id }
        : { ok: false, error: "伺服器回成功，但讀回沒有這筆「相關」" };
    },
    progress,
  );
}

export function applyUnrelate(
  client: Client,
  id: number,
  targets: { otherId: number; relationId: number }[],
  progress: RelationProgress = {},
): Promise<Outcome> {
  return writeEach(
    client,
    id,
    targets,
    (t) => t.otherId,
    (t) => client.send("DELETE", `/relations/${t.relationId}.json`),
    (t, relations) =>
      relations.some((r) => r.id === t.relationId)
        ? { ok: false, relationId: t.relationId, error: "伺服器回成功，但讀回這筆關聯還在" }
        : { ok: true, relationId: t.relationId },
    progress,
  );
}
