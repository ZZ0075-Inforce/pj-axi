// 里程碑：LawPJ 需求單的階段節點。
//
// 實測（2026-09-23，ITG025-190）：里程碑**不是** Redmine 的版本（versions 為空），而是追蹤類型
// 「里程碑 」（id 20，名稱尾端有空白）的**頂層 issue**，狀態「追蹤 」、沒有起訖日；工項掛在它底下當子 issue。
// 所以「建在某個里程碑底下」＝ issue create 的 issue 模式、key 用里程碑的 issue id。

import type { Client } from "./client.ts";
import { type Issue, listIssues } from "./issues.ts";
import { listTrackers } from "./ref.ts";

/** 追蹤類型名稱是不是「里程碑」（LawPJ 的名稱尾端帶空白，比對前先 trim）。 */
export function isMilestoneTracker(name: string): boolean {
  return name.trim() === "里程碑";
}

/** 需求單的里程碑 issue，依標題排序（標題以「里程碑01：」之類編號開頭，id 不一定照順序）。 */
export async function listMilestones(client: Client, projectId: number): Promise<Issue[]> {
  const tracker = (await listTrackers(client)).find((t) => isMilestoneTracker(t.name));
  if (!tracker) return [];
  const { issues } = await listIssues(client, { projectId, trackerId: tracker.id, status: "all", limit: 100 });
  return issues.sort((a, b) => a.subject.localeCompare(b.subject, "zh-Hant"));
}
