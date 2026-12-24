// 需求單（＝專案）：代號解析成 project_id、列需求單正本（受理檔／SRS／SA）。

import { type Client, LawpjError } from "./client.ts";
import { search } from "./issues.ts";

export type ProjectRef = { id: number; code: string; name: string; url: string };

const CODE_RE = /^IT[A-Z]\d{3}-\d{3}$/;

export function isRequirementCode(s: string): boolean {
  return CODE_RE.test(s.trim().toUpperCase());
}

/** 搜尋結果標題「專案: ITX999-001 示範專案」→ 去掉前綴，留完整專案名。 */
export function stripProjectPrefix(title: string): string {
  return title.replace(/^專案:\s*/, "").trim();
}

/**
 * 代號 → 搜尋到的專案，分成採用的與不採用的。`/projects.json` 沒有名稱過濾且總數破百，所以走全站搜尋。
 * 專案名稱以代號開頭才算那張需求單：只在標題裡提到代號的是別的專案（例如「承接 ITG026-040」的二期），
 * 正本沒權限或已封存時它會是唯一命中，採用了就會寫到錯的專案。
 */
export async function matchProjects(client: Client, code: string): Promise<{ found: ProjectRef[]; ignored: ProjectRef[] }> {
  const c = code.trim().toUpperCase();
  const { hits } = await search(client, c, { projectsOnly: true, limit: 25 });
  const found: ProjectRef[] = [];
  const ignored: ProjectRef[] = [];
  for (const h of hits) {
    if (h.type !== "project" || !h.title.toUpperCase().includes(c)) continue;
    const p = { id: h.id, code: c, name: stripProjectPrefix(h.title), url: h.url };
    (p.name.toUpperCase().startsWith(c) ? found : ignored).push(p);
  }
  return { found, ignored };
}

/** 有不採用的命中時給使用者的警告；沒有就是 `undefined`。 */
export function ignoredProjectsWarning(ignored: ProjectRef[]): string | undefined {
  if (ignored.length === 0) return undefined;
  const list = ignored.map((p) => `${p.name}（project_id ${p.id}）`).join("、");
  return `標題不是以 ${ignored[0]!.code} 開頭，沒有採用：${list}`;
}

/** 代號 → 所有相符的專案（名稱以代號開頭）。 */
export async function findProjects(client: Client, code: string): Promise<ProjectRef[]> {
  return (await matchProjects(client, code)).found;
}

/** 代號 → 唯一的專案；查無拋 not_found（多半是無權限或已封存），多筆拋 ambiguous 並附候選。 */
export async function resolveProject(client: Client, code: string): Promise<ProjectRef> {
  if (!isRequirementCode(code)) {
    throw new LawpjError("invalid_input", `需求單號格式要 ITX###-###：${code}`);
  }
  const { found, ignored } = await matchProjects(client, code);
  if (found.length === 0) {
    const warning = ignoredProjectsWarning(ignored);
    throw new LawpjError("not_found", `查無需求單 ${code.toUpperCase()}`, {
      hint: `代號打錯、你沒有該專案的權限，或專案已封存。${warning ? `${warning}。確定是它才改用 project_id。` : ""}`,
    });
  }
  if (found.length > 1) {
    throw new LawpjError("ambiguous", `需求單 ${code.toUpperCase()} 對到 ${found.length} 個專案`, {
      hint: "請改用 project_id 指定其中一個。",
      details: found,
    });
  }
  return found[0]!;
}

export type ProjectDocument = {
  attachmentId: number;
  filename: string;
  updated: string;
  author?: string;
  url: string;
};

/**
 * 解析專案文件 activity feed（`/projects/:id/activity.atom?show_documents=1`）。
 * 每個 entry 的 `<link rel="alternate" href=".../attachments/<id>/<檔名>">` 就是附件；
 * 同一檔名「上傳新版本」會多一筆 entry、換一個新 id → 只留 `<updated>` 最新的那筆。
 * 文件頁上 `/attachments/115911?version=true` 那種是版本層流水號，打 API 會 403／404，不要用。
 */
export function parseDocumentsFeed(atom: string): ProjectDocument[] {
  const byName = new Map<string, ProjectDocument>();
  for (const chunk of atom.split("<entry>").slice(1)) {
    const link = /<link[^>]*href="([^"]*\/attachments\/(\d+)\/([^"]+))"/.exec(chunk);
    if (!link) continue;
    const updated = /<updated>([^<]+)<\/updated>/.exec(chunk)?.[1] ?? "";
    const author = /<author>\s*<name>([^<]*)<\/name>/.exec(chunk)?.[1];
    let filename: string;
    try {
      filename = decodeURIComponent(link[3]!);
    } catch {
      filename = link[3]!;
    }
    const doc: ProjectDocument = {
      attachmentId: Number(link[2]),
      filename,
      updated,
      author: author?.trim() || undefined,
      url: link[1]!.replace(/&amp;/g, "&"),
    };
    const prev = byName.get(filename);
    if (!prev || prev.updated < doc.updated) byName.set(filename, doc);
  }
  return [...byName.values()].sort((a, b) => b.updated.localeCompare(a.updated));
}

/**
 * 列需求單正本。documents 模組沒有 REST API（`/documents.json` 一律 401），只能從 feed 撈。
 * feed 一次最多 15 筆；`before` 是截止日（不是時間窗），要更舊的就把它往前推再撈一次。
 */
export async function listProjectDocuments(
  client: Client,
  projectId: number,
  opts: { before?: string } = {},
): Promise<{ documents: ProjectDocument[]; feedEntries: number }> {
  const atom = await client.getText(`/projects/${projectId}/activity.atom`, {
    show_documents: 1,
    from: opts.before,
  });
  return { documents: parseDocumentsFeed(atom), feedEntries: atom.split("<entry>").length - 1 };
}
