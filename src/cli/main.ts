#!/usr/bin/env node
// pj-axi：LawPJ（Easy Redmine）給 AI 代理用的 CLI。遵循 https://axi.md/ 的十原則。

import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Command } from "./command.ts";
import { apiGet } from "./commands/api.ts";
import { issueCreate, issueGet, issueList, issueResolve, issueSearch, issueUpdate } from "./commands/issue.ts";
import { attachmentGet, hours, projectDocs, projectMilestones, projectResolve, upload } from "./commands/project.ts";
import { activity, ganttGet, ganttSet, home, ref, timeCreate, timeDelete, timeList, timeTouched } from "./commands/time.ts";
import { type Ctx, makeCtx } from "./context.ts";
import { EXIT_OK, print, renderError, UsageError } from "./output.ts";

export const COMMANDS: Command[] = [
  issueGet,
  issueList,
  issueSearch,
  issueCreate,
  issueUpdate,
  issueResolve,
  projectResolve,
  projectDocs,
  projectMilestones,
  attachmentGet,
  upload,
  hours,
  timeList,
  timeTouched,
  timeCreate,
  timeDelete,
  activity,
  ganttGet,
  ganttSet,
  ref,
  apiGet,
];

function findCommand(args: string[]): { cmd: Command; rest: string[] } | undefined {
  for (const words of [2, 1]) {
    const name = args.slice(0, words).join(" ");
    const cmd = COMMANDS.find((c) => c.name === name);
    if (cmd) return { cmd, rest: args.slice(words) };
  }
  return undefined;
}

function commandHelp(cmd: Command): Record<string, unknown> {
  const flags = Object.entries(cmd.options).map(([k, o]) => `--${k}${o.type === "string" ? " <值>" : ""}`);
  return { command: cmd.name, summary: cmd.summary, usage: cmd.usage, flags, notes: cmd.notes ?? [] };
}

/** 版號以 package.json 為準（git tag v<版號> 與它對齊）。 */
export function version(): string {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
  return pkg.version;
}

function globalHelp(): Record<string, unknown> {
  return {
    bin: "pj-axi",
    version: version(),
    description: "LawPJ（Easy Redmine）查詢與寫入。寫入類指令預設只預覽，加 --apply 才寫。",
    auth: "環境變數 LAWPJ_API_KEY",
    commands: COMMANDS.map((c) => ({ command: c.name, summary: c.summary })),
    terms: "需求單＝專案＝pj（ITX###-###）；issue＝需求單底下的 6 位數子任務",
  };
}

export async function main(argv: string[], ctxFactory: () => Ctx = () => makeCtx()): Promise<number> {
  let cached: Ctx | undefined;
  const ctx = () => (cached ??= ctxFactory());
  try {
    if (argv.length === 0) {
      await home(ctx);
      return EXIT_OK;
    }
    if (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
      print(globalHelp(), ["pj-axi <指令> --help 看單一指令的用法與 plan 格式"]);
      return EXIT_OK;
    }
    if (argv[0] === "--version" || argv[0] === "-V") {
      print({ version: version() });
      return EXIT_OK;
    }
    const found = findCommand(argv);
    if (!found) {
      const group = COMMANDS.filter((c) => c.name.startsWith(`${argv[0]} `)).map((c) => c.name);
      throw new UsageError(
        group.length ? `「${argv[0]}」要接子指令：${group.join("、")}` : `不認得的指令：${argv.slice(0, 2).join(" ")}`,
        ["pj-axi --help"],
      );
    }
    const { cmd, rest } = found;
    if (rest.includes("--help") || rest.includes("-h")) {
      print(commandHelp(cmd));
      return EXIT_OK;
    }
    const { values, positionals } = parseArgs({ args: rest, options: cmd.options, allowPositionals: true, strict: true });
    await cmd.run(ctx, values, positionals);
    return typeof process.exitCode === "number" ? process.exitCode : EXIT_OK;
  } catch (e) {
    const { text, exitCode } = renderError(e);
    process.stdout.write(`${text}\n`);
    return exitCode;
  }
}

function isEntry(): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    return realpathSync(arg) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntry()) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
