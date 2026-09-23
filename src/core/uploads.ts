// 附件：兩段式上傳（先 POST 位元組拿 token，再掛到 issue）與下載。

import { type Client, LawpjError } from "./client.ts";
import { type Attachment, normalizeAttachment, type RawAttachment } from "./issues.ts";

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

export type UploadPlan = { filename: string; contentType: string; notes?: string };

/**
 * 預覽與實際寫入共用的同一份計算：最終檔名、content type、要送的討論（純函式）。
 * CLI 的 preview 與 `--apply`、SlimeKit 的小視窗都只呼叫這一支，避免兩處各算一次。
 */
export function planUpload(filename: string, notes?: string): UploadPlan {
  const name = safeFilename(filename);
  const contentType = guessContentType(name);
  return { filename: name, contentType, notes: buildUploadNotes(notes, name, contentType) };
}

/** 依 `planUpload` 的結果上傳並掛到 issue。 */
export async function uploadToIssue(client: Client, issueId: number, bytes: Uint8Array, plan: UploadPlan): Promise<UploadPlan> {
  const up = await uploadBytes(client, bytes, plan.filename);
  await attachToIssue(client, issueId, [{ ...up, contentType: plan.contentType }], plan.notes);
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
