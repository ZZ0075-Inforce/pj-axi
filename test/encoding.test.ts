// 需求：--plan <檔案> 與 --notes-file 讀到不是 UTF-8 的內容時要拒絕，不可把亂碼寫進 LawPJ；
// 帶 BOM 的 UTF-8 照常可用。

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.ts";
import { createClient, currentUser } from "../src/core/index.ts";
import { fakeFetch } from "./fake-fetch.ts";

// Windows PowerShell 5.1（zh-TW）實際寫出的位元組。
// plan 是 {"targets":[{"key":214808,"notes":"已修正，麻煩重測"}]}，討論檔只有那句話。
const bytes = (base64: string) => Buffer.from(base64, "base64");
/** `Set-Content`：Big5 */
const BIG5_PLAN = bytes("eyJ0YXJnZXRzIjpbeyJrZXkiOjIxNDgwOCwibm90ZXMiOiKkd63Xpb+hQbPCt9Ctq7T6In1dfQ0K");
const BIG5_NOTE = bytes("pHet16W/oUGzwrfQrau0+g0K");
/** `>`：帶 BOM 的 UTF-16LE */
const UTF16_PLAN = bytes(
  "//57ACIAdABhAHIAZwBlAHQAcwAiADoAWwB7ACIAawBlAHkAIgA6ADIAMQA0ADgAMAA4ACwAIgBuAG8AdABlAHMAIgA6ACIA8l3uT2NrDP+7nmlxzZEsbiIAfQBdAH0ADQAKAA==",
);
const UTF16_NOTE = bytes("//7yXe5PY2sM/7ueaXHNkSxuDQAKAA==");
/** `Set-Content -Encoding utf8`：帶 BOM 的 UTF-8 */
const BOM_PLAN = bytes("77u/eyJ0YXJnZXRzIjpbeyJrZXkiOjIxNDgwOCwibm90ZXMiOiLlt7Lkv67mraPvvIzpurvnhanph43muKwifV19DQo=");
const BOM_NOTE = bytes("77u/5bey5L+u5q2j77yM6bq754Wp6YeN5risDQo=");
/** 沒有 BOM 的 UTF-16LE 英文："fixed"。位元組本身是合法 UTF-8，只有 NUL 看得出來。 */
const NUL_NOTE = Buffer.from("fixed", "utf16le");

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pj-axi-"));
});
afterAll(() => rmSync(dir, { recursive: true }));
afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

function file(name: string, content: Buffer): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

const ISSUE = {
  id: 214808,
  subject: "登入頁錯誤訊息",
  project: { id: 7, name: "ITG026-040" },
  tracker: { id: 5, name: "任務" },
  status: { id: 1, name: "新建立" },
};
const RESOLVED = { id: 3, name: "已解決" };

/** 路由足以讓三個指令走到寫入：沒被擋下時，寫入會出現在 calls 裡。 */
async function run(args: string[]) {
  const { fetch, calls } = fakeFetch({
    "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
    "GET /issue_statuses.json": { body: { issue_statuses: [ISSUE.status, RESOLVED] } },
    "GET /issues.json": { body: { issues: [{ ...ISSUE, assigned_to: { id: 651, name: "u" } }], total_count: 1 } },
    "GET /issues/214808.json": { body: { issue: ISSUE } },
    "GET /easy_autocompletes/allowed_issue_statuses.json": { body: [{ text: RESOLVED.name, value: RESOLVED.id }] },
    "PUT /issues/214808.json": { body: {} },
    "POST /uploads.json": { body: { upload: { token: "t" } } },
  });
  const client = createClient({ apiKey: "x", fetch });
  let out = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  const code = await main(args, () => ({ client, me: () => currentUser(client) }));
  const writes = calls.filter((c) => c.method !== "GET");
  return { code, out, calls, writes };
}

const COMMANDS = {
  "issue update --plan": (path: string) => ["issue", "update", "--plan", path],
  "issue resolve --notes-file": (path: string) => ["issue", "resolve", "7", "--notes-file", path],
  "upload --notes-file": (path: string) => ["upload", "214808", file("shot.png", Buffer.from("png")), "--notes-file", path],
};

describe.each([
  ["issue update --plan", "Big5", BIG5_PLAN],
  ["issue update --plan", "UTF-16LE", UTF16_PLAN],
  ["issue resolve --notes-file", "Big5", BIG5_NOTE],
  ["issue resolve --notes-file", "UTF-16LE", UTF16_NOTE],
  ["issue resolve --notes-file", "無 BOM 的 UTF-16LE", NUL_NOTE],
  ["upload --notes-file", "Big5", BIG5_NOTE],
  ["upload --notes-file", "UTF-16LE", UTF16_NOTE],
  ["upload --notes-file", "無 BOM 的 UTF-16LE", NUL_NOTE],
] as const)("%s 讀到 %s 的檔案", (command, _, content) => {
  it.each([
    ["預覽", []],
    ["--apply", ["--apply"]],
  ])("%s：invalid_input 並提示存成 UTF-8，不送任何請求", async (_, flags) => {
    const { code, out, calls } = await run([...COMMANDS[command](file("input", content)), ...flags]);
    expect(code).toBe(1);
    expect(out).toContain("code: invalid_input");
    expect(out).toContain("不是 UTF-8");
    expect(out).toContain("Set-Content -Encoding utf8");
    expect(calls).toHaveLength(0);
  });
});

describe("帶 BOM 的 UTF-8", () => {
  it.each([
    ["issue update --plan", BOM_PLAN],
    ["issue resolve --notes-file", BOM_NOTE],
    ["upload --notes-file", BOM_NOTE],
  ] as const)("%s --apply 照原文送出、不帶 BOM", async (command, content) => {
    const { writes } = await run([...COMMANDS[command](file("input", content)), "--apply"]);
    const put = writes.find((c) => c.method === "PUT")!;
    const { notes } = (JSON.parse(String(put.init.body)) as { issue: { notes: string } }).issue;
    expect(notes.startsWith("已修正，麻煩重測")).toBe(true);
  });
});
