// issue 的讀取：單筆（含討論／附件／子任務）、列表、搜尋、目前使用者。

import { type Client, fetchAllPages, LawpjError, type Query } from "./client.ts";
import { isDate } from "./dates.ts";

export type Named = { id: number; name: string };

export type Issue = {
  id: number;
  subject: string;
  project: Named;
  tracker: Named;
  status: Named & { isClosed?: boolean };
  priority?: Named;
  author?: Named;
  assignedTo?: Named;
  parentId?: number;
  startDate?: string;
  dueDate?: string;
  estimatedHours?: number;
  spentHours?: number;
  doneRatio?: number;
  description: string;
  createdOn?: string;
  updatedOn?: string;
  url: string;
};

export type JournalDetail = { property: string; name: string; oldValue?: string; newValue?: string };

export type Journal = {
  id: number;
  user?: Named;
  createdOn: string;
  notes: string;
  details: JournalDetail[];
};

export type Attachment = {
  id: number;
  filename: string;
  filesize: number;
  contentType?: string;
  contentUrl: string;
  description?: string;
  author?: Named;
  createdOn?: string;
};

export type IssueDetail = Issue & {
  journals?: Journal[];
  attachments?: Attachment[];
  children?: { id: number; subject: string; tracker?: Named }[];
  relations?: { id: number; issueId: number; issueToId: number; relationType: string }[];
};

type RawNamed = { id: number; name: string } | undefined;
type RawIssue = {
  id: number;
  subject?: string;
  project?: RawNamed;
  tracker?: RawNamed;
  status?: RawNamed & { is_closed?: boolean };
  priority?: RawNamed;
  author?: RawNamed;
  assigned_to?: RawNamed;
  parent?: { id: number };
  start_date?: string | null;
  due_date?: string | null;
  estimated_hours?: number | null;
  spent_hours?: number | null;
  done_ratio?: number;
  description?: string | null;
  created_on?: string;
  updated_on?: string;
  journals?: {
    id: number;
    user?: RawNamed;
    created_on: string;
    notes?: string | null;
    details?: { property: string; name: string; old_value?: string | null; new_value?: string | null }[];
  }[];
  attachments?: RawAttachment[];
  children?: { id: number; subject: string; tracker?: RawNamed }[];
  relations?: { id: number; issue_id: number; issue_to_id: number; relation_type: string }[];
};
export type RawAttachment = {
  id: number;
  filename: string;
  filesize: number;
  content_type?: string;
  content_url: string;
  description?: string | null;
  author?: RawNamed;
  created_on?: string;
};

const named = (n: RawNamed): Named => ({ id: n?.id ?? 0, name: n?.name ?? "" });
const opt = <T>(v: T | null | undefined): T | undefined => (v === null ? undefined : v);

export function issueUrl(baseUrl: string, id: number): string {
  return `${baseUrl}/issues/${id}`;
}

export function normalizeAttachment(a: RawAttachment): Attachment {
  return {
    id: a.id,
    filename: a.filename,
    filesize: a.filesize,
    contentType: opt(a.content_type),
    contentUrl: a.content_url,
    description: opt(a.description) || undefined,
    author: a.author ? named(a.author) : undefined,
    createdOn: a.created_on,
  };
}

export function normalizeIssue(raw: RawIssue, baseUrl: string): IssueDetail {
  const issue: IssueDetail = {
    id: raw.id,
    subject: raw.subject ?? "",
    project: named(raw.project),
    tracker: named(raw.tracker),
    status: { ...named(raw.status), isClosed: raw.status?.is_closed },
    priority: raw.priority ? named(raw.priority) : undefined,
    author: raw.author ? named(raw.author) : undefined,
    assignedTo: raw.assigned_to ? named(raw.assigned_to) : undefined,
    parentId: raw.parent?.id,
    startDate: opt(raw.start_date),
    dueDate: opt(raw.due_date),
    estimatedHours: opt(raw.estimated_hours),
    spentHours: opt(raw.spent_hours),
    doneRatio: raw.done_ratio,
    description: raw.description ?? "",
    createdOn: raw.created_on,
    updatedOn: raw.updated_on,
    url: issueUrl(baseUrl, raw.id),
  };
  if (raw.journals) {
    // journals 不是時間正序（實測新貼的在 idx 0），一律依 created_on 排好再給出去
    issue.journals = raw.journals
      .map((j) => ({
        id: j.id,
        user: j.user ? named(j.user) : undefined,
        createdOn: j.created_on,
        notes: j.notes ?? "",
        details: (j.details ?? []).map((d) => ({
          property: d.property,
          name: d.name,
          oldValue: opt(d.old_value),
          newValue: opt(d.new_value),
        })),
      }))
      .sort((a, b) => a.createdOn.localeCompare(b.createdOn));
  }
  if (raw.attachments) issue.attachments = raw.attachments.map(normalizeAttachment);
  if (raw.children) {
    issue.children = raw.children.map((c) => ({
      id: c.id,
      subject: c.subject,
      tracker: c.tracker ? named(c.tracker) : undefined,
    }));
  }
  if (raw.relations) {
    issue.relations = raw.relations.map((r) => ({
      id: r.id,
      issueId: r.issue_id,
      issueToId: r.issue_to_id,
      relationType: r.relation_type,
    }));
  }
  return issue;
}

export type IssueInclude = "journals" | "attachments" | "children" | "relations";

export function parseIssueId(input: string | number): number {
  const s = String(input).trim();
  const m = /(?:^#?|\/issues\/)(\d+)(?:[/?#].*)?$/.exec(s);
  if (!m) throw new LawpjError("invalid_input", `看不懂的 issue 編號：${s}（要 6 位數字、#編號或 issue 網址）`);
  return Number(m[1]);
}

export async function getIssue(client: Client, id: number, include: IssueInclude[] = []): Promise<IssueDetail> {
  const data = await client.get<{ issue: RawIssue }>(`/issues/${id}.json`, {
    include: include.length ? include : undefined,
  });
  return normalizeIssue(data.issue, client.baseUrl);
}

export type IssueFilter = {
  /** `"me"` 或 user id。 */
  assignedTo?: "me" | number;
  projectId?: number;
  /** 這個專案與底下所有子專案。專案本身不能讀（`projectId` 回 403）時也能用。 */
  mainProjectId?: number;
  /** open＝未結案（預設）、closed、all，或狀態 id。 */
  status?: "open" | "closed" | "all" | number;
  queryId?: number;
  trackerId?: number;
  issueIds?: number[];
  parentId?: number;
  /** 更新時間 ≥ 此日（`YYYY-MM-DD`）。 */
  updatedSince?: string;
  /** 由此人更新過（`"me"` 或 user id）。 */
  updatedBy?: "me" | number;
  /** 由此人建立（`"me"` 或 user id）。 */
  author?: "me" | number;
  /** 建立時間 ≥ 此日（`YYYY-MM-DD`，依使用者時區）。 */
  createdSince?: string;
  /** 標題包含這段文字（不分大小寫）。和 `descriptionContains` 並用是「而且」；要「或」用 `listIssuesByKeyword`。 */
  subjectContains?: string;
  /** 概述包含這段文字（不分大小寫）。 */
  descriptionContains?: string;
  /** 例：`updated_on:desc`。 */
  sort?: string;
  limit?: number;
};

/**
 * 「包含」篩選的值。LawPJ 把 `%`、`_`、`\` 當 SQL LIKE 的特殊字元，要跳脫；空字串會變成沒有篩選，
 * `|` 之後的字會被靜默丟掉，這兩種都沒有寫法可以繞過，直接拒絕。
 */
function containsValue(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const t = text.trim();
  if (!t) throw new LawpjError("invalid_input", "關鍵字不可空白");
  if (t.includes("|")) {
    throw new LawpjError("invalid_input", `關鍵字不可含 |：${t}`, { hint: "LawPJ 只會查 | 前面那段；要查多個關鍵字就分次查。" });
  }
  return `~${t.replace(/[\\%_]/g, "\\$&")}`;
}

export function issueFilterQuery(f: IssueFilter): Query {
  const status =
    f.status === undefined || f.status === "open"
      ? "o"
      : f.status === "closed"
        ? "c"
        : f.status === "all"
          ? "*"
          : f.status;
  for (const [k, d] of [["updatedSince", f.updatedSince], ["createdSince", f.createdSince]] as const) {
    if (d !== undefined && !isDate(d)) throw new LawpjError("invalid_input", `${k} 要 YYYY-MM-DD：${d}`);
  }
  return {
    assigned_to_id: f.assignedTo,
    project_id: f.projectId,
    main_project: f.mainProjectId,
    status_id: f.queryId !== undefined && f.status === undefined ? undefined : status,
    query_id: f.queryId,
    tracker_id: f.trackerId,
    issue_id: f.issueIds,
    parent_id: f.parentId,
    updated_on: f.updatedSince ? `>=${f.updatedSince}` : undefined,
    updated_by: f.updatedBy,
    author_id: f.author,
    created_on: f.createdSince ? `>=${f.createdSince}` : undefined,
    subject: containsValue(f.subjectContains),
    description: containsValue(f.descriptionContains),
    sort: f.sort,
  };
}

export async function listIssues(
  client: Client,
  filter: IssueFilter = {},
): Promise<{ issues: Issue[]; totalCount: number }> {
  const { items, totalCount } = await fetchAllPages<RawIssue>(client, "/issues.json", "issues", issueFilterQuery(filter), {
    max: filter.limit ?? 100,
  });
  return { issues: items.map((r) => normalizeIssue(r, client.baseUrl)), totalCount };
}

/**
 * 標題**或**概述含關鍵字的 issue，最近更新的在前。LawPJ 的篩選只能「而且」，所以標題、概述各查一次再合併；
 * 總數＝兩邊相加減掉兩邊都有的（第三個請求），不必抓完全部。
 */
export async function listIssuesByKeyword(
  client: Client,
  keyword: string,
  filter: Omit<IssueFilter, "subjectContains" | "descriptionContains" | "sort"> = {},
): Promise<{ issues: Issue[]; totalCount: number }> {
  const limit = filter.limit ?? 100;
  const base = { ...filter, limit, sort: "updated_on:desc" };
  const both = issueFilterQuery({ ...base, subjectContains: keyword, descriptionContains: keyword });
  const [bySubject, byDescription, inBoth] = await Promise.all([
    listIssues(client, { ...base, subjectContains: keyword }),
    listIssues(client, { ...base, descriptionContains: keyword }),
    client.get<{ total_count?: number }>("/issues.json", { ...both, limit: 1 }),
  ]);
  const byId = new Map([...bySubject.issues, ...byDescription.issues].map((i) => [i.id, i]));
  const issues = [...byId.values()].sort((a, b) => (b.updatedOn ?? "").localeCompare(a.updatedOn ?? "")).slice(0, limit);
  return { issues, totalCount: bySubject.totalCount + byDescription.totalCount - (inBoth.total_count ?? 0) };
}

/** 一批 issue 的標題（含已結案），每 100 張一個請求。看不到或不存在的 id 不在結果裡。 */
export async function issueSubjects(client: Client, ids: number[]): Promise<Map<number, string>> {
  const unique = [...new Set(ids)];
  const out = new Map<number, string>();
  for (let i = 0; i < unique.length; i += 100) {
    const { issues } = await listIssues(client, { issueIds: unique.slice(i, i + 100), status: "all", limit: 100 });
    for (const it of issues) out.set(it.id, it.subject);
  }
  return out;
}

export type SearchHit ={ id: number; type: string; title: string; url: string; datetime?: string };

/**
 * 全站搜尋（`/search.json`）。`scope=projects` 在這台會被忽略；Redmine 是用類型名的參數（`projects=1`）選類型，
 * 這台吃不吃沒確認過，呼叫端仍要依 `type` 過濾。
 */
export async function search(
  client: Client,
  q: string,
  opts: { issuesOnly?: boolean; projectsOnly?: boolean; limit?: number } = {},
): Promise<{ hits: SearchHit[]; totalCount: number }> {
  const data = await client.get<{ results?: SearchHit[]; total_count?: number }>("/search.json", {
    q,
    scope: opts.projectsOnly ? "projects" : undefined,
    issues: opts.issuesOnly ? 1 : undefined,
    projects: opts.projectsOnly ? 1 : undefined,
    limit: opts.limit ?? 25,
  });
  const hits = (data.results ?? []).map((r) => ({
    id: r.id,
    type: r.type,
    title: r.title,
    url: r.url,
    datetime: r.datetime,
  }));
  return { hits, totalCount: data.total_count ?? hits.length };
}

export async function searchIssues(client: Client, q: string, limit = 25) {
  const { hits, totalCount } = await search(client, q, { issuesOnly: true, limit });
  return { hits: hits.filter((h) => h.type.startsWith("issue")), totalCount };
}

export type CurrentUser = { id: number; login: string; name: string };

export async function currentUser(client: Client): Promise<CurrentUser> {
  const data = await client.get<{ user: { id: number; login: string; firstname?: string; lastname?: string } }>(
    "/users/current.json",
    undefined,
    { setFilter: false },
  );
  const u = data.user;
  if (!u?.id) throw new LawpjError("unauthorized", "取不到目前使用者（檢查 LAWPJ_API_KEY 是否有效）");
  return { id: u.id, login: u.login, name: [u.firstname, u.lastname].filter(Boolean).join(" ") };
}
