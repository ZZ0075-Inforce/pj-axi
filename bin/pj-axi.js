#!/usr/bin/env node
// pj-axi 指令的入口。要能在舊版 Node 上執行到說明那一行，所以是純 JavaScript、
// 不用 `node:` 前綴與新語法，確認版本後才載入 TypeScript 原始碼。

import { readFileSync } from "fs";

const required = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).engines.node;
const need = required.replace(">=", "").split(".").map(Number);
const have = process.versions.node.split(".").map(Number);

if (have[0] < need[0] || (have[0] === need[0] && have[1] < need[1])) {
  process.stdout.write(
    "error:\n" +
      "  code: node_too_old\n" +
      "  message: Node.js 版本太舊（目前 " + process.versions.node + "），pj-axi 需要 " + need.join(".") + " 以上\n" +
      "  hint: 到 https://nodejs.org 安裝最新的 LTS 版，重開終端機後再執行一次\n",
  );
  process.exitCode = 1;
} else {
  import("../src/cli/main.ts")
    .then(({ main }) => main(process.argv.slice(2)))
    .then((code) => {
      process.exitCode = code;
    });
}
