// 單一執行檔的入口（scripts/build-exe.mjs 從這裡打包）。
// main.ts 的「直接執行才啟動」判斷靠 import.meta.url，打包後不成立，所以另外呼叫。

import { main } from "./main.ts";

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
