// project resolve｜docs｜milestones、attachment get、hours、upload

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import {
  appendToDescription,
  downloadAttachment,
  formatLocal,
  getAttachment,
  getIssue,
  ignoredProjectsWarning,
  isRequirementCode,
  listMilestones,
  listProjectDocuments,
  matchProjects,
  parseIssueId,
  linkHtmlDownloads,
  planUploads,
  projectHoursByIssue,
  projectHoursReport,
  resolveProject,
  uploadManyToIssue,
} from "../../core/index.ts";
import { APPLY_OPTION, bool, type Command, dateArg, FULL_OPTION, intArg, needPositional, str } from "../command.ts";
import { readInput, readText } from "../context.ts";
import { compact, print, truncate, UsageError, withHelp } from "../output.ts";
import { headingText, HTML_NOTE, HTML_OPTION, writePreviewPage } from "../preview-page.ts";

export const projectResolve: Command = {
  name: "project resolve",
  summary: "需求單號（ITX###-###）→ project_id 與專案名；可一次多個",
  usage: "pj-axi project resolve <需求單號...>",
  options: {},
  notes: ["需求單＝專案＝pj，是同一個東西；issue 是它底下的子任務。", "查無＝代號錯、無權限或已封存；對到多個會全部列出，不猜。"],
  async run(ctx, _v, pos) {
    if (pos.length === 0) throw new UsageError("缺少需求單號", [this.usage]);
    const c = ctx();
    const rows: Record<string, unknown>[] = [];
    const warnings: string[] = [];
    for (const code of pos) {
      if (!isRequirementCode(code)) {
        rows.push({ code, id: "", name: "", result: "格式不對（要 ITX###-###）" });
        continue;
      }
      const { found, ignored } = await matchProjects(c.client, code);
      const warning = ignoredProjectsWarning(ignored);
      if (warning) warnings.push(warning);
      if (found.length === 0) rows.push({ code: code.toUpperCase(), id: "", name: "", result: "查無／無權限" });
      for (const p of found) rows.push({ code: p.code, id: p.id, name: p.name, result: found.length > 1 ? "多筆相符" : "ok" });
    }
    const first = rows.find((r) => r.result === "ok");
    print({ projects: rows, ...(warnings.length ? { warnings } : {}) }, first ? [`pj-axi issue list --project ${String(first.code)}`, `pj-axi project docs ${String(first.code)}`] : []);
  },
};

export const projectDocs: Command = {
  name: "project docs",
  summary: "列需求單正本（受理檔／SRS／SA…，掛在專案文件模組）",
  usage: "pj-axi project docs <需求單號|project_id> [--before <日期>]",
  options: { before: { type: "string" } },
  notes: [
    "feed 一次最多 15 筆；文件更多時用 --before 把截止日往前推再撈一批。",
    "同檔名只留最新版本。下載：pj-axi attachment get <attachmentId> --out <資料夾>。",
  ],
  async run(ctx, v, pos) {
    const c = ctx();
    const arg = needPositional(pos, 0, "需求單號或 project_id", this.usage);
    const projectId = /^\d+$/.test(arg) ? Number(arg) : (await resolveProject(c.client, arg)).id;
    const { documents, feedEntries } = await listProjectDocuments(c.client, projectId, { before: dateArg(v.before, "before") });
    const out: Record<string, unknown> = {
      projectId,
      feedEntries,
      documents: documents.map((d) => ({ attachmentId: d.attachmentId, filename: d.filename, updated: formatLocal(d.updated) ?? "" })),
    };
    if (documents.length === 0) out.message = "這個專案的文件 feed 裡沒有附件";
    const help: string[] = [];
    if (documents.length) help.push(`pj-axi attachment get ${documents[0]!.attachmentId} --out <資料夾>`);
    if (feedEntries >= 15 && documents.length) {
      help.push(`可能還有更舊的：pj-axi project docs ${projectId} --before ${documents[documents.length - 1]!.updated.slice(0, 10)}`);
    }
    print(out, help);
  },
};

export const projectMilestones: Command = {
  name: "project milestones",
  summary: "列需求單的里程碑（追蹤類型「里程碑」的頂層 issue）；要建在某里程碑底下就用它的 id",
  usage: "pj-axi project milestones <需求單號|project_id>",
  options: {},
  notes: [
    "LawPJ 的里程碑不是 Redmine 版本，而是頂層 issue；工項掛在它底下當子任務。",
    '建在里程碑底下：issue create 的 issue 模式，key 用里程碑 id，**要指定 tracker_id**（不指定會沿用成「里程碑」）：{"mode":"issue","key":182918,"tracker_id":5,"tree":[…]}',
  ],
  async run(ctx, _v, pos) {
    const c = ctx();
    const arg = needPositional(pos, 0, "需求單號或 project_id", this.usage);
    const projectId = /^\d+$/.test(arg) ? Number(arg) : (await resolveProject(c.client, arg)).id;
    const milestones = await listMilestones(c.client, projectId);
    const out: Record<string, unknown> = {
      projectId,
      totalCount: milestones.length,
      milestones: milestones.map((m) => compact({ id: m.id, subject: m.subject, status: m.status.name.trim(), due: m.dueDate })),
    };
    if (milestones.length === 0) out.message = "這個需求單沒有里程碑 issue";
    const help = milestones.length
      ? [`看某里程碑底下的工項：pj-axi issue list --parent ${milestones[0]!.id} --anyone --status all`, "建在里程碑底下：pj-axi issue create --help"]
      : [`pj-axi issue list --project ${projectId} --anyone --status all`];
    print(out, help);
  },
};

/**
 * 寫進資料夾但不覆蓋既有的檔：同名就在主檔名後加附件編號，還是撞名再加序號。
 * `wx` 讓「檢查有沒有」和「寫入」是同一步。
 */
function saveNew(dir: string, filename: string, id: number, bytes: Uint8Array): string {
  const ext = extname(filename);
  const stem = filename.slice(0, filename.length - ext.length);
  for (let n = 0; ; n++) {
    const path = join(dir, n === 0 ? filename : `${stem}-${id}${n === 1 ? "" : `-${n}`}${ext}`);
    try {
      writeFileSync(path, bytes, { flag: "wx" });
      return path;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

export const attachmentGet: Command = {
  name: "attachment get",
  summary: "看附件資訊；加 --out 下載到資料夾（原檔名，同名不覆蓋）",
  usage: "pj-axi attachment get <attachment_id> [--out <資料夾>]",
  options: { out: { type: "string" } },
  notes: [
    "資料夾裡已有同名檔時不覆蓋，改用帶附件編號的檔名（例 image-502.png）；實際路徑看輸出的 saved.path。",
    "圖片／PDF 下載後直接用 Read 工具看，不要猜內容。",
  ],
  async run(ctx, v, pos) {
    const c = ctx();
    const id = intArg(needPositional(pos, 0, "attachment_id", this.usage), "attachment_id")!;
    const a = await getAttachment(c.client, id);
    const out: Record<string, unknown> = {
      attachment: compact({ id: a.id, filename: a.filename, size: a.filesize, type: a.contentType, created: formatLocal(a.createdOn), author: a.author?.name }),
    };
    const dir = str(v.out);
    if (dir) {
      const bytes = await downloadAttachment(c.client, a);
      mkdirSync(dir, { recursive: true });
      const filename = a.filename.replace(/[\\/:*?"<>|]/g, "_");
      const path = saveNew(dir, filename, a.id, bytes);
      out.saved = { path, bytes: bytes.length };
      if (basename(path) !== filename) out.renamed = `資料夾已有同名檔 ${filename}，沒有覆蓋，改存 ${basename(path)}`;
    }
    print(out, dir ? [] : [`pj-axi attachment get ${id} --out <資料夾>`]);
  },
};

export const hours: Command = {
  name: "hours",
  summary: "我在這些需求單花了多少工時（專案層級、含已關閉 issue）",
  usage: "pj-axi hours <需求單號...|-> [--from <日期>] [--to <日期>] [--detail]",
  options: { from: { type: "string" }, to: { type: "string" }, detail: { type: "boolean" } },
  notes: [
    "給 - 從 stdin 讀清單（每行取第一個 token，可直接貼「代號 標題」整行）。",
    "產出分桶：有工時／完全沒工時／無權限或查無／多筆相符。不要把它當成列 issue。",
    "--detail 只接一個需求單，列逐 issue 分解（使用者明確要明細才用）。",
  ],
  async run(ctx, v, pos) {
    let codes = pos;
    if (codes.length === 1 && codes[0] === "-") {
      codes = readFileSync(0, "utf8")
        .split(/\r?\n/)
        .map((l) => l.trim().split(/\s+/)[0] ?? "")
        .filter(Boolean);
    }
    if (codes.length === 0) throw new UsageError("至少給一個需求單號", [this.usage]);
    const c = ctx();
    const me = await c.me();
    const range = { from: dateArg(v.from, "from"), to: dateArg(v.to, "to") };
    const rangeText = range.from || range.to ? `${range.from ?? ""}~${range.to ?? ""}` : "全部累計";
    if (bool(v.detail)) {
      if (codes.length !== 1) throw new UsageError("--detail 只接一個需求單號");
      const p = await resolveProject(c.client, codes[0]!);
      const d = await projectHoursByIssue(c.client, me.id, p.id, range);
      const out: Record<string, unknown> = { pj: p.code, name: p.name, range: rangeText, total: d.total, issues: d.issues };
      if (d.issues.length === 0) out.message = "你在這個需求單沒有登過工時";
      print(out);
      return;
    }
    const r = await projectHoursReport(c.client, me.id, codes, range);
    print({
      range: rangeText,
      haveHours: r.haveHours.map((x) => ({ pj: x.code, name: x.name, hours: x.hours })),
      noHours: r.noHours.map((x) => ({ pj: x.code, name: x.name })),
      noAccess: r.noAccess,
      ambiguous: r.ambiguous.map((a) => ({ pj: a.code, candidates: a.candidates.map((p) => `${p.id} ${p.name}`).join("；") })),
      ...(r.warnings ? { warnings: r.warnings } : {}),
    });
  },
};

export const upload: Command = {
  name: "upload",
  summary: "把檔案上傳成 issue 附件，可附一則討論或附加到概述最下方（預設只預覽，--apply 才寫入）",
  usage: "pj-axi upload <issue> <檔案...> [--to notes|description] [--notes <文字>|--notes-file <檔>] [--name <附件檔名>] [--html <檔>] [--apply] [--full]",
  options: {
    ...HTML_OPTION,
    to: { type: "string" },
    notes: { type: "string" },
    "notes-file": { type: "string" },
    name: { type: "string" },
    ...APPLY_OPTION,
    ...FULL_OPTION,
  },
  notes: [
    "--to notes（預設）：有文字時另開一則討論、圖片以 !檔名! 嵌在末尾；沒文字就只掛附件。討論收不回。",
    "--to description：在概述最下方附加「h4. ▼ 截圖補充 日期 login」補充段（文字選填＋嵌圖），不動原有內容、不送討論；寫完會讀回確認原文保留。",
    "--to description 的 .html／.htm 寫成下載連結（點了就下載）；附件編號上傳時才決定，預覽以「（附件編號）」代替。",
    "可一次給多個檔案：共用同一個小標題（description）或同一則討論（notes），一次 PUT＝一筆變更紀錄；--name 只能搭配單一檔案、最終檔名不可重複。",
    HTML_NOTE,
    "附件會通知關係人。",
  ],
  async run(ctx, v, pos) {
    const id = parseIssueId(needPositional(pos, 0, "issue 編號", this.usage));
    needPositional(pos, 1, "檔案路徑", this.usage);
    const paths = pos.slice(1);
    const notesFile = str(v["notes-file"]);
    const notes = notesFile ? readText(notesFile, " --notes-file 指定的檔案") : str(v.notes);
    const nameOpt = str(v.name);
    if (nameOpt && paths.length > 1) throw new UsageError("--name 只能搭配單一檔案", [this.usage]);
    const bytes = paths.map((p) => new Uint8Array(readInput(p, "要上傳的檔案")));
    const to = str(v.to) ?? "notes";
    if (to !== "notes" && to !== "description") throw new UsageError(`--to 要是 notes 或 description：${to}`, [this.usage]);
    const c = ctx();
    const issue = await getIssue(c.client, id);
    const names = paths.map((p) => nameOpt ?? basename(p));
    const plan =
      to === "description"
        ? planUploads(names, notes, { target: "description", login: (await c.me()).login })
        : planUploads(names, notes);
    const fileInfos = plan.files.map((f, i) => ({ filename: f.filename, contentType: f.contentType, bytes: bytes[i]!.length }));
    const fileOut = fileInfos.length === 1 ? { file: fileInfos[0] } : { files: fileInfos };
    if (!bool(v.apply)) {
      const filenames = plan.files.map((f) => f.filename);
      const block = plan.descriptionBlock && linkHtmlDownloads(plan.descriptionBlock, filenames, c.client.baseUrl, filenames.map(() => "（附件編號）"));
      const linked = block !== plan.descriptionBlock;
      const body: Record<string, unknown> = { mode: "preview", target: plan.target, issue: `#${issue.id} ${issue.subject}（${issue.project.name}）`, ...fileOut };
      if (plan.target === "description") {
        body.descriptionBlock = block;
        body.originalDescription = issue.description ? truncate(issue.description, 200, bool(v.full)) : "（空白）";
        body.effect = `補充段接在原概述最下方（中間空一行），原文不動；不送討論${linked ? "。HTML 附件寫成下載連結，附件編號上傳時才決定" : ""}`;
      } else {
        body.notes = plan.notes ?? "（不附討論，只掛附件）";
      }
      const html = str(v.html);
      if (html) {
        const page = await writePreviewPage(c.client, html, [
          {
            issueId: issue.id,
            title: issue.subject,
            context: `${issue.project.name}・${issue.tracker.name}`,
            description: block ? { after: appendToDescription(issue.description, block), addedHeading: headingText(block) } : undefined,
            notes: plan.notes,
            uploads: plan.files.map((f, i) => ({ filename: f.filename, bytes: bytes[i]! })),
          },
        ]);
        body.html = page.path;
        body.displayWarnings = page.warnings;
      }
      print(body, ["確認無誤後同一指令加 --apply 才會上傳"]);
      return;
    }
    const r = await withHelp(uploadManyToIssue(c.client, id, bytes, plan), [
      `先查附件、討論與概述確認有沒有寫進去：pj-axi issue get ${id} --journals --attachments --full`,
    ]);
    const done: Record<string, unknown> = { mode: "applied", target: r.target, issue: issue.url, uploaded: r.files.map((f) => f.filename).join("、") };
    if (r.target === "description") done.description = "已附加並讀回確認原文保留";
    else done.notes = r.notes ?? "（無）";
    print(done, [`讀回確認：pj-axi issue get ${id} --full --attachments`]);
  },
};
