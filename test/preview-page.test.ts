// `--html`：預覽時另存照網頁顯示的檔。只驗產生的檔與輸出，伺服器是假的。

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.ts";
import { createClient, currentUser, descriptionBase } from "../src/core/index.ts";
import { fakeFetch, type Route } from "./fake-fetch.ts";

const KEY = "0123456789abcdef0123456789abcdef01234567";
const BASE = "https://lawpj.lawbroker.com.tw";

const file = (id: number, filename: string, created: string) => ({
  id,
  filename,
  filesize: 3,
  content_url: `${BASE}/attachments/download/${id}/x`,
  created_on: created,
});

const ISSUE = {
  id: 5,
  subject: "標題 <b>",
  project: { id: 1, name: "專案" },
  tracker: { id: 5, name: "任務" },
  status: { id: 1, name: "新建立" },
  priority: { id: 2, name: "正常" },
  author: { id: 9, name: "甲" },
  description: "原本的概述",
  created_on: "2026-01-01T00:00:00Z",
  updated_on: "2026-01-01T00:00:00Z",
  attachments: [file(11, "舊圖.png", "2026-01-01T00:00:00Z"), file(12, "舊圖.png", "2026-01-02T00:00:00Z")],
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pj-axi-html-"));
  vi.stubEnv("LAWPJ_API_KEY", KEY);
});
afterEach(() => {
  vi.unstubAllEnvs();
  process.exitCode = undefined;
});

async function run(argv: string[], routes: Record<string, Route> = {}) {
  const { fetch, calls } = fakeFetch({
    "GET /issues/5.json": { body: { issue: ISSUE } },
    "GET /issue_statuses.json": { body: { issue_statuses: [{ id: 1, name: "新建立" }] } },
    "GET /users/current.json": { body: { user: { id: 9, login: "demo", firstname: "甲", lastname: "" } } },
    "GET /issues.json": { body: { issues: [], total_count: 0 } },
    "GET /attachments/download/12/x": { text: "NEW" },
    ...routes,
  });
  const client = createClient({ apiKey: KEY, fetch });
  let out = "";
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((s) => ((out += String(s)), true));
  const code = await main(argv, () => ({ client, me: () => currentUser(client) }));
  spy.mockRestore();
  return { code, out, calls };
}

const plan = (target: Record<string, unknown>) => {
  const path = join(dir, "plan.json");
  writeFileSync(path, JSON.stringify({ targets: [{ key: 5, ...target }] }));
  return path;
};
const page = () => readFileSync(join(dir, "p.html"), "utf8");

describe("issue update --html", () => {
  it("附加：整份概述照網頁顯示、標出新增段落；嵌圖用最新的同名附件；不寫入", async () => {
    const r = await run(["issue", "update", "--plan", plan({ description_append: "*原因*：甲\n!舊圖.png!", notes: "請重測" }), "--html", join(dir, "p.html")]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("p.html");
    expect(r.calls.every((c) => c.method === "GET")).toBe(true);
    const html = page();
    expect(html).toContain("<p>原本的概述</p>");
    expect(html).toMatch(/<div class="added"><h4>▼ \d{4}-\d\d-\d\d demo<\/h4>/);
    expect(html).toContain("<strong>原因</strong>：甲");
    expect(html).toContain(`src="data:image/png;base64,${Buffer.from("NEW").toString("base64")}"`);
    expect(html).toContain('<div class="wiki journal"><p>請重測</p></div>');
    expect(html).toContain("標題 &lt;b&gt;");
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain("<script");
  });

  it("整段取代：另外收合列出會被蓋掉的原文", async () => {
    await run(["issue", "update", "--plan", plan({ description: "新的", description_base: descriptionBase("原本的概述") }), "--html", join(dir, "p.html")]);
    expect(page()).toMatch(/<p>新的<\/p>[\s\S]*<details>[\s\S]*原本的概述/);
  });

  it("會破圖、不會變連結的列在 displayWarnings 與網頁上方", async () => {
    const r = await run(["issue", "update", "--plan", plan({ notes: "!沒有.png!\nattachment:沒有.pdf" }), "--html", join(dir, "p.html")]);
    expect(r.out).toContain("displayWarnings[2]");
    expect(page()).toContain("送出後會破圖：!沒有.png!");
    expect(page()).toContain("不會變成連結：attachment:沒有.pdf");
  });

  it("跨行的摺疊區塊可展開；會出錯或沒生效的巨集列在 displayWarnings", async () => {
    const notes = "{{collapse(紀錄)\n*第一行*\n}}\n\n{{child_pages}}\n\n{{include(首頁)}}\n\n{{collapse(沒收尾)\n第二行";
    const r = await run(["issue", "update", "--plan", plan({ notes }), "--html", join(dir, "p.html")]);
    expect(page()).toContain('<details class="collapse"><summary>紀錄</summary><div><p><strong>第一行</strong></p></div></details>');
    expect(r.out).toContain("displayWarnings[3]");
    expect(page()).toContain("網頁上會出現紅色錯誤框：{{child_pages}}");
    expect(page()).toContain("網頁上會出現紅色錯誤框：{{include(首頁)}}");
    expect(page()).toContain("不會變成摺疊區塊：{{collapse(沒收尾)");
  });

  it("附件存在但下載失敗：預覽照樣產生，不說成會破圖", async () => {
    const r = await run(["issue", "update", "--plan", plan({ notes: "!舊圖.png!" }), "--html", join(dir, "p.html")], { "GET /attachments/download/12/x": { status: 500 } });
    expect(r.code).toBe(0);
    expect(r.out).toContain("預覽沒抓到圖片");
    expect(r.out).not.toContain("送出後會破圖");
  });

  it("前面沒關好的 <pre> 吃掉小標題時會提醒", async () => {
    const r = await run(["issue", "update", "--plan", plan({ description_append: "甲" }), "--html", join(dir, "p.html")], {
      "GET /issues/5.json": { body: { issue: { ...ISSUE, description: "<pre>沒關" } } },
    });
    expect(r.out).toContain("新段落的小標題沒有顯示成標題");
  });

  it("金鑰與網址帳密不寫進檔案", async () => {
    await run(["issue", "update", "--plan", plan({ notes: `x ${KEY} https://u:secret@h.example/a` }), "--html", join(dir, "p.html")]);
    expect(page()).not.toContain(KEY);
    expect(page()).not.toContain("secret");
  });

  it("不覆寫別的檔案；自己產生的可以重產", async () => {
    const path = join(dir, "p.html");
    writeFileSync(path, "使用者的檔");
    const argv = ["issue", "update", "--plan", plan({ notes: "甲" }), "--html", path];
    const blocked = await run(argv);
    expect(blocked.code).toBe(1);
    expect(blocked.out).toContain("沒有覆寫");
    expect(page()).toBe("使用者的檔");
    const other = [...argv.slice(0, -1), join(dir, "sub", "q.html")];
    expect((await run(other)).code).toBe(0);
    expect((await run(other)).code).toBe(0);
  });

  it("沒給 --html 不產生檔案，也不多抓附件", async () => {
    const r = await run(["issue", "update", "--plan", plan({ notes: "!舊圖.png!" })]);
    expect(r.out).not.toContain("displayWarnings");
    expect(r.calls.some((c) => c.path.startsWith("/attachments"))).toBe(false);
  });
});

describe("upload --html 與 issue create --html", () => {
  it("upload：這次要傳的圖直接顯示；附件連結有效；HTML 附件顯示下載連結並說明編號上傳時決定", async () => {
    const png = join(dir, "新圖.png");
    const doc = join(dir, "1-報告.html");
    writeFileSync(png, "PNG");
    writeFileSync(doc, "x");
    const sheet = join(dir, "清單.xlsx");
    writeFileSync(sheet, "x");
    const r = await run(["upload", "5", png, doc, sheet, "--to", "description", "--html", join(dir, "p.html")]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("displayWarnings: []");
    expect(page()).toContain(`base64,${Buffer.from("PNG").toString("base64")}`);
    expect(page()).toContain('<a class="attachment">清單.xlsx</a>');
    expect(page()).toContain(`<a href="${BASE}/attachments/download/（附件編號）/1-%E5%A0%B1%E5%91%8A.html" class="external">1-報告.html</a>`);
    expect(r.out).toContain("/attachments/download/（附件編號）/");
    expect(r.out).toContain("附件編號上傳時才決定");
    expect(r.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("issue create：每個節點一張，含子節點的概述", async () => {
    const path = join(dir, "plan.json");
    writeFileSync(path, JSON.stringify({ mode: "issue", key: 5, tree: [{ subject: "父", description: "h4. 段落", children: [{ subject: "子", description: "*粗*" }] }] }));
    const r = await run(["issue", "create", "--plan", path, "--html", join(dir, "p.html")], {
      "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
    });
    expect(r.code).toBe(0);
    expect(page()).toMatch(/（新 issue）父[\s\S]*<h4>段落<\/h4>[\s\S]*（新 issue）子[\s\S]*父單「父」[\s\S]*<strong>粗<\/strong>/);
  });

  it("加 --apply 時不產生預覽檔", async () => {
    await run(["issue", "update", "--plan", plan({ notes: "甲" }), "--html", join(dir, "p.html"), "--apply"], { "PUT /issues/5.json": { status: 204 } });
    expect(existsSync(join(dir, "p.html"))).toBe(false);
  });
});
