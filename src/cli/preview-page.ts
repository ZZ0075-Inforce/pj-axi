// 送出前預覽的網頁檔（`--html <檔>`）：把要寫進 LawPJ 的概述與討論照網頁的樣子排出來給人看。
//
// 一個檔就能開：樣式寫在檔裡、圖片轉成 data URI，不連 LawPJ、沒有 script。內容可能是別人寫的，
// 所以整頁用 CSP 擋掉 script。樣式數值取自 LawPJ 佈景 er18（2026-12-30），只抄概述與討論用到的。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  type Attachment,
  type Client,
  downloadAttachment,
  getIssue,
  guessContentType,
  issuesById,
  LawpjError,
  renderTextile,
  type TextileResult,
} from "../core/index.ts";
import { maskText } from "./output.ts";

export type PreviewItem = {
  /** 沒有＝還沒建立的 issue。 */
  issueId?: number;
  title: string;
  /** 標題下的一行小字（專案、父單…）。 */
  context?: string;
  /** 欄位變更：名稱、改前、改後。 */
  changes?: [name: string, before: string, after: string][];
  description?: {
    /** 送出後的完整概述。 */
    after: string;
    /** 整段取代時的現況，另外收合起來對照。 */
    replaced?: string;
    /** 附加時新段落的小標題文字，用來標出新增的部分。 */
    addedHeading?: string;
  };
  notes?: string;
  /** 這次要一起上傳的檔案。 */
  uploads?: { filename: string; bytes: Uint8Array }[];
};

const MARKER = "<!-- pj-axi preview -->";
const REFERENCE_ID = /#(\d{1,9})(?!\d)/g;

const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const CSS = `
*{box-sizing:border-box}
body{margin:0;background:#ededed;color:#50596f;font:15px/1.5 "Ubuntu","Open Sans",sans-serif}
.bar{position:sticky;top:0;z-index:1;background:#50596f;color:#fff;padding:9px 24px}
main{max-width:1112px;margin:0 auto;padding:12px}
.card{background:#fff;border:1px solid #c7c7c7;margin-bottom:24px;padding:24px;overflow:hidden}
h1,h2,h3,h4,h5,h6{color:#50596f;font-weight:bold;line-height:1.125;margin:12px 0}
h1{font-size:2em;margin:24px 0;line-height:1.1}
h2{font-size:1.25em;margin:24px 0;line-height:1.5}
h3{font-size:1.125em}h4{font-size:1em}h5,h6{font-size:.89em;margin:0}
.card>.title{font-size:1.5em;margin:0 0 6px}
.context{margin:0 0 12px;opacity:.8}
.part{margin:24px 0 6px;font-size:.89em;font-weight:bold}
.part small{font-weight:normal;font-size:1em}
.changes{border-collapse:collapse;margin:12px 0}
.changes td,.changes th{border:1px solid #e0e0e0;padding:3px 9px;text-align:left;font-weight:normal}
.changes th{background:#f6f6f6}.changes .to{font-weight:bold}
.alert{border:1px solid #ae1400;border-left-width:6px;color:#ae1400;margin:12px 0;padding:9px 12px}
.alert ul{margin:0;padding-left:18px}
a{color:#ae1400;text-decoration:none}
p{margin:0 0 12px}
img{max-width:100%;height:auto;vertical-align:middle}
hr{margin:12px 0;border:0;border-bottom:1px solid #e0e0e0}
code{padding:2px 4px;font-size:90%;color:#c7254e;background:#f9f2f4;border-radius:4px}
pre{padding:12px;margin:0 0 24px;font-size:13px;line-height:1.42857143;color:#65718d;word-break:break-all;overflow-wrap:break-word;background:#fbfbfb;border:1px solid #e0e0e0;border-radius:4px;overflow-x:auto}
pre code{padding:0;font-size:inherit;color:inherit;background:none}
blockquote{background:rgba(199,199,199,.1);border:1px solid rgba(199,199,199,.3);border-left:6px solid rgba(199,199,199,.3);margin:12px 0;padding:12px 12px 12px 60px}
ul,ol{margin:24px 12px;padding-left:12px}
sub,sup{position:relative;font-size:75%;line-height:0;vertical-align:baseline}sup{top:-.5em}sub{bottom:-.25em}
.wiki{overflow-x:auto}
.wiki h1{font-size:1.75em}
.wiki h2{padding-bottom:12px;border-bottom:1px solid #e0e0e0;margin-top:36px}
.wiki p{margin-bottom:24px}
.wiki ul,.wiki ol{padding-left:24px}
.wiki li>ul,.wiki li>ol{margin:0 12px;font-size:.95em;padding-left:12px}
.wiki li{margin:9px 0}
.wiki table{border-collapse:collapse;border:1px solid #e0e0e0;margin:24px 0}
.wiki th,.wiki td{border:1px solid #e0e0e0;padding:0 6px;text-align:left;vertical-align:middle}
.wiki th{background:#f6f6f6;font-size:.89em}
.description{font-size:1.125em;margin:0 -24px;padding:24px;border-top:1px solid #c7c7c7;border-bottom:1px solid #c7c7c7}
.journal{border:1px solid #c7c7c7;border-radius:1.2px;padding:12px;margin:12px 0}
.journal h4{font-size:inherit}
.journal p:last-child{margin-bottom:0}
.added{box-shadow:-6px 0 0 #00c8a9}
.broken-image{display:inline-block;border:1px dashed #ae1400;color:#ae1400;padding:6px 12px}
.broken-image::before{content:"破圖："}
.collapse summary{color:#ae1400}
details{margin-top:12px}summary{cursor:pointer}
`.trim();

const IMAGE_TYPES: Record<string, string> = { bmp: "image/bmp", jpe: "image/jpeg" };

function dataUri(filename: string, bytes: Uint8Array): string {
  const ext = filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();
  return `data:${IMAGE_TYPES[ext] ?? guessContentType(filename)};base64,${Buffer.from(bytes).toString("base64")}`;
}

/** 同名附件以最新一個為準，不分大小寫（和網頁相同）。 */
function latestByName(attachments: Attachment[]): Map<string, Attachment> {
  const sorted = [...attachments].sort((a, b) => (a.createdOn ?? "").localeCompare(b.createdOn ?? "") || a.id - b.id);
  return new Map(sorted.map((a) => [a.filename.toLowerCase(), a]));
}

type Assets = {
  images: Map<string, string>;
  names: Set<string>;
  failed: string[];
};

/** 這張 issue 送出後看得到的附件：現有的加上這次要上傳的。只下載有嵌進內文的圖。 */
async function loadAssets(client: Client, item: PreviewItem, sources: string[]): Promise<Assets> {
  const uploads = new Map((item.uploads ?? []).map((u) => [u.filename.toLowerCase(), u]));
  const existing = item.issueId ? latestByName((await getIssue(client, item.issueId, ["attachments"])).attachments ?? []) : new Map<string, Attachment>();
  const names = new Set([...existing.keys(), ...uploads.keys()]);
  const wanted = new Set<string>();
  // 先空跑一次，只為了知道嵌了哪些圖
  for (const s of sources) {
    renderTextile(s, {
      image: (name) => {
        wanted.add(name.toLowerCase());
        return undefined;
      },
    });
  }
  const images = new Map<string, string>();
  const failed: string[] = [];
  for (const name of wanted) {
    const local = uploads.get(name);
    const remote = existing.get(name);
    if (local) images.set(name, dataUri(name, local.bytes));
    else if (remote) {
      try {
        images.set(name, dataUri(name, await downloadAttachment(client, remote)));
      } catch (e) {
        // 圖抓不到不影響看文字；標出來，免得被當成送出後會破圖
        if (!(e instanceof LawpjError)) throw e;
        failed.push(remote.filename);
      }
    }
  }
  return { images, names, failed };
}

function warningsOf(results: TextileResult[], failed: string[]): string[] {
  const all = (pick: (r: TextileResult) => string[]) => [...new Set(results.flatMap(pick))];
  const isFailed = (name: string) => failed.some((f) => f.toLowerCase() === name.toLowerCase());
  return [
    ...all((r) => r.missingImages)
      .filter((n) => !isFailed(n))
      .map((n) => `送出後會破圖：!${n}!（這張 issue 沒有這個附件，或不是 bmp／gif／jpg／png）`),
    ...failed.map((n) => `預覽沒抓到圖片 ${n}：附件存在，送出後應該看得到`),
    ...all((r) => r.deadAttachments).map((n) => `不會變成連結：${n}（檔名要加雙引號，例 attachment:"報告.html"，而且附件要先存在）`),
    ...all((r) => r.hidden).map((n) => `括號內容會看不到：${n}（被當成縮寫說明；用 <pre> 或 @…@ 包起來）`),
    ...all((r) => r.errorMacros).map((n) => `網頁上會出現紅色錯誤框：${n}`),
    ...all((r) => r.brokenCollapse).map((n) => `不會變成摺疊區塊：${n}（{{collapse(標題) 後面要換行，}} 要自成一行）`),
    ...all((r) => r.unsupported).map((n) => `預覽沒有模擬這個語法，網頁上會不一樣：${n}`),
  ];
}

/** 補充段第一行（`h4. ▼ 日期 login`）顯示出來的文字。 */
export const headingText = (block: string): string => block.split(/\r?\n/, 1)[0]!.replace(/^h4\. /, "");

/** 把新增的段落框起來；找不到小標題就回 undefined（被前面沒關好的語法吃掉了）。 */
function markAdded(html: string, heading: string): string | undefined {
  const at = html.lastIndexOf(`<h4>${esc(heading)}</h4>`);
  return at < 0 ? undefined : `${html.slice(0, at)}<div class="added">${html.slice(at)}</div>`;
}

async function renderItem(client: Client, item: PreviewItem): Promise<{ html: string; warnings: string[] }> {
  const { description: d } = item;
  const after = d && maskText(d.after);
  const replaced = d?.replaced && maskText(d.replaced);
  const notes = item.notes && maskText(item.notes);
  const sources = [after, replaced, notes].filter((s): s is string => !!s);
  const assets = await loadAssets(client, item, sources);
  const ids = [...new Set(sources.flatMap((s) => [...s.matchAll(REFERENCE_ID)].map((m) => Number(m[1]))))].filter((n) => n > 0);
  const issues = ids.length ? await issuesById(client, ids) : new Map();
  const render = (s: string) =>
    renderTextile(s, {
      baseUrl: client.baseUrl,
      image: (name) => assets.images.get(name.toLowerCase()),
      attachment: (name) => assets.names.has(name.toLowerCase()),
      issue: (id) => {
        const i = issues.get(id);
        return i && { tracker: i.tracker.name, subject: maskText(i.subject) };
      },
    });

  const out: string[] = [];
  const rendered: TextileResult[] = [];
  const warnings: string[] = [];
  if (after !== undefined) {
    const r = render(after);
    rendered.push(r);
    const marked = d?.addedHeading ? markAdded(r.html, d.addedHeading) : undefined;
    if (d?.addedHeading && !marked) warnings.push("新段落的小標題沒有顯示成標題：可能被前面沒關好的 <pre> 或清單吃掉，看下方概述的實際樣子");
    const how = d?.replaced !== undefined ? "整段取代，原本的概述會被蓋掉" : d?.addedHeading ? "附加到最下方，左邊綠線是新增的部分" : "";
    out.push(`<p class="part">概述${how ? ` <small>${how}</small>` : ""}</p>`, `<div class="wiki description">${marked ?? r.html}</div>`);
    if (replaced) out.push(`<details><summary>目前的概述（送出後會被蓋掉）</summary><div class="wiki description">${render(replaced).html}</div></details>`);
  }
  if (notes) {
    const r = render(notes);
    rendered.push(r);
    out.push('<p class="part">討論 <small>送出後收不回</small></p>', `<div class="wiki journal">${r.html}</div>`);
  }
  if (item.uploads?.length) {
    out.push(`<p class="part">附件</p><ul>${item.uploads.map((u) => `<li>${esc(maskText(u.filename))}（${u.bytes.length} bytes）</li>`).join("")}</ul>`);
  }
  warnings.push(...warningsOf(rendered, assets.failed));

  const rows = (item.changes ?? []).map(([name, from, to]) => `<tr><th>${esc(name)}</th><td>${esc(maskText(from))}</td><td class="to">${esc(maskText(to))}</td></tr>`);
  const head = [
    `<h2 class="title">${item.issueId ? `#${item.issueId} ` : "（新 issue）"}${esc(maskText(item.title))}</h2>`,
    item.context ? `<p class="context">${esc(maskText(item.context))}</p>` : "",
    warnings.length ? `<div class="alert"><ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div>` : "",
    rows.length ? `<table class="changes"><tr><th>欄位</th><th>現在</th><th>送出後</th></tr>${rows.join("")}</table>` : "",
  ];
  return { html: `<section class="card">${[...head, ...out].filter(Boolean).join("\n")}</section>`, warnings };
}

/** 只覆寫自己產生過的預覽檔：路徑打錯時不能蓋掉使用者的檔案。 */
function save(path: string, html: string): void {
  let current: string | undefined;
  try {
    current = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new LawpjError("invalid_input", `--html 寫不進去（${(e as NodeJS.ErrnoException).code}）：${path}`);
  }
  if (current !== undefined && !current.includes(MARKER)) {
    throw new LawpjError("invalid_input", `--html 指到的檔案已存在，而且不是 pj-axi 產生的預覽，沒有覆寫：${path}`);
  }
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, html);
  } catch (e) {
    throw new LawpjError("invalid_input", `--html 寫不進去（${(e as NodeJS.ErrnoException).code}）：${path}`);
  }
}

/** 產生預覽檔，回絕對路徑與「送出後看起來會不對」的提醒。只讀 LawPJ，不寫入。 */
export async function writePreviewPage(client: Client, file: string, items: PreviewItem[]): Promise<{ path: string; warnings: string[] }> {
  const path = resolve(file);
  const parts: string[] = [];
  const warnings: string[] = [];
  for (const item of items) {
    const r = await renderItem(client, item);
    parts.push(r.html);
    warnings.push(...r.warnings.map((w) => maskText(item.issueId ? `#${item.issueId} ${w}` : `「${item.title}」${w}`)));
  }
  save(
    path,
    `<!doctype html>
${MARKER}
<html lang="zh-TW">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: http: https:">
<meta name="viewport" content="width=device-width">
<base target="_blank">
<title>LawPJ 送出前預覽</title>
<style>${CSS}</style>
</head>
<body>
<div class="bar"><strong>送出前預覽，還沒寫進 LawPJ。</strong>本機模擬的顯示，程式碼上色與字型可能和網頁略有不同。</div>
<main>
${parts.join("\n")}
</main>
</body>
</html>
`,
  );
  return { path, warnings };
}

export const HTML_OPTION = { html: { type: "string" as const } };
export const HTML_NOTE = "--html <檔>：預覽時另存一個網頁檔，照 LawPJ 網頁的樣子顯示概述與討論（含嵌圖），用瀏覽器開；加 --apply 時不產生。";
