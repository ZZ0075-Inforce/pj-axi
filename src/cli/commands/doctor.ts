// pj-axi doctor：逐項檢查安裝與連線。輸出是給人貼進問題回報的，任何欄位都不能帶出金鑰。

import { currentUser, DEFAULT_BASE_URL, LawpjError } from "../../core/index.ts";
import type { Command } from "../command.ts";
import { makeCtx } from "../context.ts";
import { EXIT_ERROR, print } from "../output.ts";
import { build, commit, requiredNode, version } from "../version.ts";

/** LawPJ「我的帳戶」頁給的 API key 長度。 */
const KEY_LENGTH = 40;

type Check = { item: string; status: "ok" | "fail"; detail: string; fix: string };

const ok = (item: string, detail: string): Check => ({ item, status: "ok", detail, fix: "" });
const fail = (item: string, detail: string, fix: string): Check => ({ item, status: "fail", detail, fix });

function nodeCheck(): Check {
  const have = process.versions.node;
  if (build) return ok("node", `${have}（執行檔內含）`);
  const required = requiredNode();
  const [major = 0, minor = 0] = have.split(".").map(Number);
  const [needMajor = 0, needMinor = 0] = required.replace(">=", "").split(".").map(Number);
  const detail = `${have}（需要 ${required}）`;
  return major > needMajor || (major === needMajor && minor >= needMinor)
    ? ok("node", detail)
    : fail("node", detail, "到 https://nodejs.org 安裝最新的 LTS 版，重開終端機");
}

function versionCheck(): Check {
  const hash = commit();
  return ok("pj-axi", `${version()}（${hash ? `commit ${hash}` : "取不到 commit：不是從 git clone 執行，或沒有 git"}）`);
}

function keyCheck(key: string): Check {
  if (!key) {
    return fail("api_key", "未設定 LAWPJ_API_KEY", 'Windows 執行 setx LAWPJ_API_KEY "<金鑰>" 後重開終端機；金鑰在 LawPJ「我的帳戶」頁右側');
  }
  return key.length === KEY_LENGTH
    ? ok("api_key", `已設定，長度 ${KEY_LENGTH}`)
    : fail("api_key", `已設定，但長度是 ${key.length}（應為 ${KEY_LENGTH}）`, "到 LawPJ「我的帳戶」頁重新複製金鑰，不要多帶引號或漏字");
}

function urlCheck(raw: string | undefined): Check {
  let url: URL;
  try {
    url = new URL(raw ?? DEFAULT_BASE_URL);
  } catch {
    return fail("url", "LAWPJ_BASE_URL 不是有效的網址", "清掉環境變數 LAWPJ_BASE_URL 就會改回預設網址");
  }
  // 網址裡可能夾帳號密碼或 query，只印主機與路徑
  const shown = `${url.protocol}//${url.host}${url.pathname}`.replace(/\/+$/, "");
  if (url.protocol !== "https:") return ok("url", `${shown}（注意：不是 https，金鑰會以明文送到這裡）`);
  return ok("url", shown === DEFAULT_BASE_URL ? `${shown}（預設）` : `${shown}（注意：不是預設網址，金鑰會送到這裡）`);
}

/** 一次 `/users/current.json` 同時回答「連不連得上」與「金鑰有沒有效」。 */
async function serverChecks(env: NodeJS.ProcessEnv, key: string): Promise<Check[]> {
  const checks: Check[] = [];
  // 沒有金鑰也要知道連不連得上，給個佔位字讓請求送得出去
  let probe: NodeJS.ProcessEnv = { ...env, LAWPJ_API_KEY: key || "none" };
  let client;
  try {
    client = makeCtx(probe).client;
  } catch (e) {
    checks.push(fail("timeout", (e as Error).message, "清掉 LAWPJ_TIMEOUT_MS 或改成正整數（毫秒）"));
    probe = { ...probe, LAWPJ_TIMEOUT_MS: undefined };
    client = makeCtx(probe).client;
  }

  const connected = ok("connect", "伺服器有回應");
  const noKey = fail("auth", "沒有金鑰，沒驗", "先設定 LAWPJ_API_KEY");
  try {
    const me = await currentUser(client);
    checks.push(connected, key ? ok("auth", `金鑰有效，目前身分 ${me.login} (id ${me.id})`) : noKey);
  } catch (e) {
    const err = e instanceof LawpjError ? e : undefined;
    const message = (e as Error).message;
    if (err?.status === 401 || err?.status === 403) {
      const rejected = fail("auth", message, "到 LawPJ「我的帳戶」頁重新取得金鑰；仍被拒請確認帳號有 REST API 權限");
      checks.push(connected, key ? rejected : noKey);
    } else {
      checks.push(
        fail("connect", message, err?.hint ?? "確認 LAWPJ_BASE_URL 指向 LawPJ"),
        fail("auth", "沒驗到金鑰", "先讓 connect 通過"),
      );
    }
  }
  return checks;
}

/** 使用者把金鑰貼錯變數、或伺服器把它回吐在錯誤訊息裡，都不能原樣印出。 */
function redact(text: string, key: string): string {
  const out = text.replace(/[0-9a-f]{40}/gi, "***");
  // 太短的不是金鑰，整串替換只會把訊息弄花
  return key.length >= 8 ? out.replaceAll(key, "***") : out;
}

export const doctor: Command = {
  name: "doctor",
  summary: "檢查安裝、金鑰與連線；回報問題時貼它的輸出",
  usage: "pj-axi doctor",
  options: {},
  async run() {
    const env = process.env;
    const key = (env.LAWPJ_API_KEY ?? "").trim();
    const checks = [nodeCheck(), versionCheck(), keyCheck(key), urlCheck(env.LAWPJ_BASE_URL), ...(await serverChecks(env, key))];
    const passed = checks.every((c) => c.status === "ok");
    print(
      {
        ok: passed,
        checks: checks.map((c) => ({ ...c, detail: redact(c.detail, key), fix: redact(c.fix, key) })),
      },
      [passed ? "回報問題時先遮掉登入帳號，再把上面的輸出整段貼上（不含金鑰）" : "照 fix 處理後再跑一次 pj-axi doctor；回報問題時先遮掉登入帳號，再貼上整段輸出"],
    );
    if (!passed) process.exitCode = EXIT_ERROR;
  },
};
