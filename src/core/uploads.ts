// 附件：兩段式上傳（先 POST 位元組拿 token，再掛到 issue）與下載。
//
// 掛附件時有兩種「說明文字放哪」：
// - notes（預設）：另開一則討論、末尾嵌圖。
// - description：附加到概述最下方的補充段，**不動原有內容、不送 notes**。issue JSON 沒有
//   lock_version，只能「讀最新→接上→整段寫回」，所以寫完一律讀回，確認原文完整保留。

import { type Client, LawpjError } from "./client.ts";
import { todayLocal } from "./dates.ts";
import { type Attachment, getIssue, normalizeAttachment, type RawAttachment } from "./issues.ts";

export type UploadToken = { token: string; filename: string; contentType: string };

const CONTENT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
  zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export function guessContentType(filename: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase() ?? "";
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

/** Redmine 行內嵌圖語法用得到的檔名不能有空白；統一換成底線。 */
export function safeFilename(name: string): string {
  const cleaned = name.trim().replace(/[\/:*?"<>|]/g, "_").replace(/\s+/g, "_");
  return cleaned || "upload.bin";
}

/**
 * 附件要一起送的討論：有文字才送，並在末尾嵌入圖片（`!檔名!`，Redmine 以同一次上傳的附件解析）。
 * 沒文字就回 undefined——只掛附件、不多一則空討論。
 */
export function buildUploadNotes(notes: string | undefined, filename: string, contentType: string): string | undefined {
  const text = (notes ?? "").trim();
  if (!text) return undefined;
  return contentType.startsWith("image/") ? `${text}\n\n!${filename}!` : text;
}

export async function uploadBytes(client: Client, bytes: Uint8Array, filename: string): Promise<UploadToken> {
  const name = safeFilename(filename);
  const data = await client.postBytes<{ upload?: { token?: string } }>("/uploads.json", bytes, { filename: name });
  const token = data.upload?.token;
  if (!token) throw new LawpjError("http_error", "上傳後沒有拿到 token");
  return { token, filename: name, contentType: guessContentType(name) };
}

/** 把已上傳的檔案掛到 issue（一次 PUT＝一筆變更紀錄；notes 選填）。 */
export async function attachToIssue(
  client: Client,
  issueId: number,
  uploads: UploadToken[],
  notes?: string,
): Promise<void> {
  await client.send("PUT", `/issues/${issueId}.json`, {
    issue: {
      uploads: uploads.map((u) => ({ token: u.token, filename: u.filename, content_type: u.contentType })),
      ...(notes ? { notes } : {}),
    },
  });
}

/** 概述是 textile、伺服器存成 CRLF；補充段也用 CRLF，讀回才比得準。 */
const CRLF = "\r\n";
const toCrlf = (s: string) => s.replace(/\r?\n/g, CRLF);
const normalizeText = (s: string) => s.replace(/\r\n/g, "\n").trimEnd();

/**
 * 概述補充段（純函式）：
 *
 * ```
 * h4. ▼ 截圖補充 YYYY-MM-DD <login>
 *
 * <文字，選填；空就省略這行>
 * !<檔名>!
 * ```
 *
 * 非圖片檔用 `attachment:檔名` 連結（`!…!` 只會嵌圖）。同名附件以最新一個解析。
 */
export function buildDescriptionBlock(o: { date: string; login: string; text?: string; filename: string }): string {
  const ref = guessContentType(o.filename).startsWith("image/") ? `!${o.filename}!` : `attachment:${o.filename}`;
  const text = toCrlf((o.text ?? "").trim());
  return [`h4. ▼ 截圖補充 ${o.date} ${o.login}`, "", ...(text ? [text] : []), ref].join(CRLF);
}

/** 把補充段接到概述最下方（純函式）：原文去尾端空白、空一行再接；原文為空時不留前導空行。 */
export function appendToDescription(current: string, block: string): string {
  const base = current.trimEnd();
  return base ? `${base}${CRLF}${CRLF}${block}` : block;
}

export type UploadTarget = "notes" | "description";

export type UploadPlan = {
  filename: string;
  contentType: string;
  /** 說明文字放哪：notes＝另開一則討論（預設）；description＝附加到概述最下方。 */
  target: UploadTarget;
  /** notes 模式要送的討論（沒文字就只掛附件）。description 模式一律 undefined。 */
  notes?: string;
  /** description 模式要接到概述下方的補充段。 */
  descriptionBlock?: string;
};

/**
 * 預覽與實際寫入共用的同一份計算：最終檔名、content type、要送的討論或補充段（純函式）。
 * CLI 的 preview 與 `--apply`、SlimeKit 的小視窗都只呼叫這一支，避免兩處各算一次。
 * description 模式要給 `login`（`currentUser` 的 login）；`date` 預設今天（台灣時間）。
 */
export function planUpload(
  filename: string,
  notes?: string,
  opts: { target?: UploadTarget; date?: string; login?: string } = {},
): UploadPlan {
  const name = safeFilename(filename);
  const contentType = guessContentType(name);
  if (opts.target !== "description") {
    return { filename: name, contentType, target: "notes", notes: buildUploadNotes(notes, name, contentType) };
  }
  const login = (opts.login ?? "").trim();
  if (!login) throw new LawpjError("invalid_input", "附加到概述要給 login（補充段標題會署名）");
  const descriptionBlock = buildDescriptionBlock({ date: opts.date ?? todayLocal(), login, text: notes, filename: name });
  return { filename: name, contentType, target: "description", descriptionBlock };
}

/**
 * 依 `planUpload` 的結果上傳並掛到 issue。
 *
 * description 模式：上傳 → **讀最新概述** → 接上補充段整段寫回（不帶 notes）→ **讀回**確認
 * 概述＝預期且以原文開頭。不符就丟 `http_error`（`details` 附預期／實際）——多半是有人同時在改。
 */
export async function uploadToIssue(client: Client, issueId: number, bytes: Uint8Array, plan: UploadPlan): Promise<UploadPlan> {
  const up = await uploadBytes(client, bytes, plan.filename);
  const token = { ...up, contentType: plan.contentType };
  if (plan.target !== "description") {
    await attachToIssue(client, issueId, [token], plan.notes);
    return plan;
  }
  if (!plan.descriptionBlock) throw new LawpjError("invalid_input", "description 模式缺少 descriptionBlock（請用 planUpload 產生）");
  const original = (await getIssue(client, issueId)).description;
  const expected = appendToDescription(original, plan.descriptionBlock);
  await client.send("PUT", `/issues/${issueId}.json`, {
    issue: {
      uploads: [{ token: token.token, filename: token.filename, content_type: token.contentType }],
      description: expected,
    },
  });
  const actual = (await getIssue(client, issueId)).description;
  const keptOriginal = normalizeText(actual).startsWith(normalizeText(original));
  if (normalizeText(actual) !== normalizeText(expected) || !keptOriginal) {
    throw new LawpjError("http_error", `#${issueId} 概述讀回與預期不符，原文可能被動到`, {
      hint: "可能有人同時在改這張 issue 的概述；到網頁看變更紀錄，必要時從 details.original 還原",
      details: { original, expected, actual },
    });
  }
  return plan;
}

export async function getAttachment(client: Client, id: number): Promise<Attachment> {
  const data = await client.get<{ attachment: RawAttachment }>(`/attachments/${id}.json`, undefined, {
    setFilter: false,
  });
  return normalizeAttachment(data.attachment);
}

/**
 * 下載附件內容。**一定要用 metadata 的 content_url**（帶原檔名）：自己把路徑上的檔名改掉，
 * 會拿到一頁 404 HTML——症狀是多個附件抓下來大小一模一樣。
 */
export async function downloadAttachment(client: Client, a: Attachment): Promise<Uint8Array> {
  const bytes = await client.getBytes(a.contentUrl);
  const head = String.fromCharCode(...bytes.slice(0, 15)).toLowerCase();
  if (head.startsWith("<!doctype html") || head.startsWith("<html")) {
    throw new LawpjError("http_error", `下載 ${a.filename} 拿到的是 HTML 頁面而不是檔案`);
  }
  return bytes;
}
