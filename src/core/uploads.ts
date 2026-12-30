// 附件：兩段式上傳（先 POST 位元組拿 token，再掛到 issue）與下載。
//
// 掛附件時有兩種「說明文字放哪」：
// - notes（預設）：另開一則討論、末尾嵌圖。
// - description：以統一小標題附加到概述最下方，**不動原有內容、不送 notes**
//   （格式與讀回核對見 description.ts，AI 寫概述也走同一套）。

import { type Client, LawpjError } from "./client.ts";
import { todayLocal } from "./dates.ts";
import { appendDescription, buildAppendBlock } from "./description.ts";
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

/**
 * 截圖的概述補充段（純函式）：統一小標題（`buildAppendBlock`）＋選填文字＋附件參照。
 * 圖片用 `!檔名!` 嵌圖、其他檔用 `attachment:"檔名"` 連結。同名附件以最新一個解析。
 * 檔名一定要加雙引號：不加的話，標點後面接中文（`224032-除錯報告.html`）網頁只認到標點前，不會變成連結。
 * HTML 檔在這裡也是 `attachment:`：下載網址要附件編號，上傳後才由 `linkHtmlDownloads` 換掉。
 */
export function buildDescriptionBlock(o: { date: string; login: string; text?: string; filename?: string; filenames?: string[] }): string {
  const names = o.filenames ?? (o.filename ? [o.filename] : []);
  const refs = names.map((f) => (guessContentType(f).startsWith("image/") ? `!${f}!` : `attachment:"${f}"`));
  return buildAppendBlock({ date: o.date, login: o.login, parts: [o.text, ...refs] });
}

/**
 * 把補充段裡 HTML 附件的 `attachment:"檔名"` 換成下載連結：LawPJ 的 `attachment:` 對 HTML 只開檢視頁，
 * `/attachments/download/…` 才會下載。`filenames`、`ids` 與產生補充段時的檔案同順序。
 * 只換結尾那幾行附件參照，使用者自己寫在說明文字裡的不動。
 */
export function linkHtmlDownloads(block: string, filenames: string[], baseUrl: string, ids: string[]): string {
  const lines = block.split("\r\n");
  const first = lines.length - filenames.length;
  filenames.forEach((name, i) => {
    if (!/\.html?$/i.test(name) || lines[first + i] !== `attachment:"${name}"`) return;
    // encodeURIComponent 留下的括號與 ! 會被 textile 當成語法
    const path = encodeURIComponent(name).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    lines[first + i] = `"${name}":${baseUrl}/attachments/download/${ids[i]}/${path}`;
  });
  return lines.join("\r\n");
}

/** Redmine 的上傳 token 是「附件編號.雜湊」。 */
function downloadBlock(client: Client, block: string, tokens: UploadToken[]): string {
  const ids = tokens.map((t) => {
    const id = /^(\d+)\./.exec(t.token)?.[1];
    if (!id && /\.html?$/i.test(t.filename)) {
      throw new LawpjError("http_error", `從上傳 token 看不出 ${t.filename} 的附件編號，沒有掛附件也沒有改概述`);
    }
    return id ?? "";
  });
  return linkHtmlDownloads(block, tokens.map((t) => t.filename), client.baseUrl, ids);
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
 * description 模式：上傳 → HTML 附件改成下載連結 → `appendDescription`（讀最新概述 → 接上補充段連同 uploads 一次寫回、
 * 不帶 notes → 讀回核對；不符丟 `http_error`，`details` 附原文／預期／實際）。回傳的 plan 帶實際寫入的補充段。
 */
export async function uploadToIssue(client: Client, issueId: number, bytes: Uint8Array, plan: UploadPlan): Promise<UploadPlan> {
  const up = await uploadBytes(client, bytes, plan.filename);
  const token = { ...up, contentType: plan.contentType };
  if (plan.target !== "description") {
    await attachToIssue(client, issueId, [token], plan.notes);
    return plan;
  }
  if (!plan.descriptionBlock) throw new LawpjError("invalid_input", "description 模式缺少 descriptionBlock（請用 planUpload 產生）");
  const descriptionBlock = downloadBlock(client, plan.descriptionBlock, [token]);
  await appendDescription(client, issueId, descriptionBlock, {
    uploads: [{ token: token.token, filename: token.filename, content_type: token.contentType }],
  });
  return { ...plan, descriptionBlock };
}

export type MultiUploadPlan = {
  files: { filename: string; contentType: string }[];
  target: UploadTarget;
  /** notes 模式要送的討論（有文字才送；圖片以 `!檔名!` 逐行嵌在末尾）。 */
  notes?: string;
  /** description 模式：多個檔共用一個小標題的補充段。 */
  descriptionBlock?: string;
};

/**
 * 多檔版 `planUpload`：一次上傳多個檔，共用同一個小標題（description）或同一則討論（notes），
 * 全部在一次 PUT 完成＝一筆變更紀錄。最終檔名重複會讓 `!檔名!` 指到同一張，所以直接擋。
 */
export function planUploads(
  filenames: string[],
  notes?: string,
  opts: { target?: UploadTarget; date?: string; login?: string } = {},
): MultiUploadPlan {
  if (filenames.length === 0) throw new LawpjError("invalid_input", "至少要給一個檔案");
  const files = filenames.map((f) => {
    const filename = safeFilename(f);
    return { filename, contentType: guessContentType(filename) };
  });
  const dup = files.find((f, i) => files.findIndex((g) => g.filename === f.filename) !== i);
  if (dup) throw new LawpjError("invalid_input", `檔名重複：${dup.filename}（嵌圖用檔名辨認，請先改名）`);
  if (opts.target !== "description") {
    const text = (notes ?? "").trim();
    const refs = files.filter((f) => f.contentType.startsWith("image/")).map((f) => `!${f.filename}!`);
    return { files, target: "notes", notes: text ? [text, "", ...refs].join("\n").trimEnd() : undefined };
  }
  const login = (opts.login ?? "").trim();
  if (!login) throw new LawpjError("invalid_input", "附加到概述要給 login（補充段標題會署名）");
  const descriptionBlock = buildDescriptionBlock({ date: opts.date ?? todayLocal(), login, text: notes, filenames: files.map((f) => f.filename) });
  return { files, target: "description", descriptionBlock };
}

/** 依 `planUploads` 上傳全部檔案，再用一次 PUT 掛上（description 模式沿用 `appendDescription` 的讀回核對）。`bytes` 順序同 plan.files。 */
export async function uploadManyToIssue(client: Client, issueId: number, bytes: Uint8Array[], plan: MultiUploadPlan): Promise<MultiUploadPlan> {
  if (bytes.length !== plan.files.length) throw new LawpjError("invalid_input", "檔案內容數量與 plan 不符");
  const tokens: UploadToken[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const up = await uploadBytes(client, bytes[i]!, plan.files[i]!.filename);
    tokens.push({ ...up, contentType: plan.files[i]!.contentType });
  }
  if (plan.target !== "description") {
    await attachToIssue(client, issueId, tokens, plan.notes);
    return plan;
  }
  if (!plan.descriptionBlock) throw new LawpjError("invalid_input", "description 模式缺少 descriptionBlock（請用 planUploads 產生）");
  const descriptionBlock = downloadBlock(client, plan.descriptionBlock, tokens);
  await appendDescription(client, issueId, descriptionBlock, {
    uploads: tokens.map((t) => ({ token: t.token, filename: t.filename, content_type: t.contentType })),
  });
  return { ...plan, descriptionBlock };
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
    throw new LawpjError("http_error", `下載 ${a.filename} 拿到的是 HTML 頁面而不是檔案`, { hint: "可能是公司代理或登入頁。" });
  }
  return bytes;
}
