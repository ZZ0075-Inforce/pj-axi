// 需求：Windows PowerShell 用管線把 plan 傳給 --plan - 時，被換成問號的中文不可寫進 LawPJ；
// 從檔案讀的 plan 不受影響。

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.ts";
import { createClient, currentUser } from "../src/core/index.ts";
import { fakeFetch } from "./fake-fetch.ts";

const stdin = vi.hoisted(() => ({ text: "" }));

// 只替換 fd 0；讀檔照舊
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const readFileSync = (path: unknown, ...rest: unknown[]) =>
    path === 0 ? stdin.text : (fs.readFileSync as (...args: unknown[]) => unknown)(path, ...rest);
  return { ...fs, readFileSync };
});

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

const ISSUE = {
  id: 214808,
  subject: "登入頁錯誤訊息",
  project: { id: 7, name: "ITG026-040" },
  tracker: { id: 5, name: "任務" },
  status: { id: 1, name: "新建立" },
};

async function update(args: string[]) {
  const { fetch, calls } = fakeFetch({
    "GET /issue_statuses.json": { body: { issue_statuses: [ISSUE.status] } },
    "GET /issues/214808.json": { body: { issue: ISSUE } },
  });
  const client = createClient({ apiKey: "x", fetch });
  let out = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  const code = await main(["issue", "update", ...args], () => ({ client, me: () => currentUser(client) }));
  return { code, out, calls };
}

const planWith = (notes: string) => JSON.stringify({ targets: [{ key: 214808, notes }] });

describe("--plan - 的問號防護", () => {
  it.each([
    ["預覽", []],
    ["--apply", ["--apply"]],
  ])("%s：全是 ASCII 且含連續問號 → invalid_input，不連 LawPJ", async (_, flags) => {
    stdin.text = planWith("????????");
    const { code, out, calls } = await update(["--plan", "-", ...flags]);
    expect(code).toBe(1);
    expect(out).toContain("code: invalid_input");
    expect(out).toContain("UTF-8 檔案");
    expect(calls).toHaveLength(0);
  });

  it("含取代字元 U+FFFD → invalid_input", async () => {
    stdin.text = planWith("已修正\uFFFD\uFFFD");
    const { code, out, calls } = await update(["--plan", "-"]);
    expect(code).toBe(1);
    expect(out).toContain("code: invalid_input");
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["中文", "已修正，麻煩重測"],
    ["中文夾連續問號", "這樣可以嗎??"],
    ["英文單一問號", "Is it fixed now?"],
  ])("%s 通過並照原文預覽", async (_, notes) => {
    stdin.text = planWith(notes);
    const { code, out } = await update(["--plan", "-"]);
    expect(code).toBe(0);
    expect(out).toContain("mode: preview");
    expect(out).toContain(notes);
  });

  it("檔案的 plan 含連續問號不擋", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pj-axi-"));
    const path = join(dir, "plan.json");
    writeFileSync(path, planWith("why??"));
    try {
      const { code, out } = await update(["--plan", path]);
      expect(code).toBe(0);
      expect(out).toContain("why??");
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
