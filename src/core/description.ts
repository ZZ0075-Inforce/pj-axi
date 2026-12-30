// 概述（description）的「附加一段」：凡是寫進概述的內容（截圖、AI 補寫）一律以統一小標題
// 接在最下方，不動原有內容。
//
//   <原概述 trimEnd>
//
//   h4. ▼ YYYY-MM-DD <login>
//
//   <內文，選填>
//   <嵌圖等，選填>
//
// issue JSON 沒有 lock_version，只能「讀最新 → 接上 → 整段寫回」，所以寫完一律讀回，
// 確認概述＝預期且以原文開頭；不符多半是有人同時在改。

import { type Client, LawpjError, UNVERIFIED_WRITE } from "./client.ts";
import { getIssue } from "./issues.ts";

/** 概述是 textile、伺服器存成 CRLF；補充段也用 CRLF，讀回才比得準。 */
const CRLF = "\r\n";
const toCrlf = (s: string) => s.replace(/\r?\n/g, CRLF);
const normalizeText = (s: string) => s.replace(/\r\n/g, "\n").trimEnd();

/** 統一小標題（純函式）。網頁上標題後的「¶」是 Redmine 自動加的錨點，不是存進去的字。 */
export function descriptionHeading(date: string, login: string): string {
  return `h4. ▼ ${date} ${login}`;
}

/** 補充段（純函式）：標題、空行，再接非空的各段內容（各自換成 CRLF、以換行相連）。 */
export function buildAppendBlock(o: { date: string; login: string; parts?: (string | undefined)[] }): string {
  const parts = (o.parts ?? []).map((p) => toCrlf((p ?? "").trim())).filter(Boolean);
  return [descriptionHeading(o.date, o.login), "", ...parts].join(CRLF);
}

/** 把補充段接到概述最下方（純函式）：原文去尾端空白、空一行再接；原文為空時不留前導空行。 */
export function appendToDescription(current: string, block: string): string {
  const base = current.trimEnd();
  return base ? `${base}${CRLF}${CRLF}${block}` : block;
}

/**
 * 取文時的概述指紋（FNV-1a 32 位元），整段取代前用來認出原文有沒有被別人改過。
 * 換行與行尾空白不算改動。前綴讓它不會被當成數字。
 */
export function descriptionBase(description: string): string {
  const text = description.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trimEnd();
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return `d-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

/** 讀回的概述是否＝預期且保留原文開頭（純函式）。 */
export function appendLanded(original: string, expected: string, actual: string): boolean {
  return normalizeText(actual) === normalizeText(expected) && normalizeText(actual).startsWith(normalizeText(original));
}

export function appendMismatchError(issueId: number, original: string, expected: string, actual: string, sent = "概述"): LawpjError {
  return new LawpjError("http_error", `#${issueId} 概述讀回與預期不符，原文可能被動到（${sent}已送出）`, {
    hint:
      `不要直接重送（會重複寫入）。可能有人同時在改這張 issue 的概述；用 pj-axi issue get ${issueId} --journals --details --attachments --full ` +
      "看附件與變更紀錄（沒有 pj-axi 就到網頁看變更紀錄）；要還原時原文是 description 那筆變更的舊值（CLI 輸出在 changes 表的 from）。",
    details: { original, expected, actual },
  });
}

/**
 * 讀最新概述 → 接上補充段 → 一次 PUT（`extra` 可併送 uploads 等欄位，**不要**放 description）
 * → 讀回核對。不符就丟 `http_error`（`details` 附原文／預期／實際）。
 */
export async function appendDescription(
  client: Client,
  issueId: number,
  block: string,
  extra: Record<string, unknown> = {},
): Promise<{ original: string; description: string }> {
  const original = (await getIssue(client, issueId)).description;
  const expected = appendToDescription(original, block);
  await client.send("PUT", `/issues/${issueId}.json`, { issue: { ...extra, description: expected } });
  const actual = await getIssue(client, issueId).then(
    (i) => i.description,
    (e: unknown) => {
      // 只丟「GET 連線失敗」會讓人以為沒寫進去而重送，概述就多一段
      if (!(e instanceof LawpjError)) throw e;
      throw new LawpjError(e.code, `${UNVERIFIED_WRITE}，內容多半已寫入：${e.message}`, {
        status: e.status,
        hint: "先看 issue 概述確認，不要直接重送。",
      });
    },
  );
  if (!appendLanded(original, expected, actual)) {
    throw appendMismatchError(issueId, original, expected, actual, extra.uploads ? "附件與概述" : "概述");
  }
  return { original, description: actual };
}
