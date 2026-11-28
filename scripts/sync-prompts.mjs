// index.html にあるキャラ設定（PERSONA / FMT）を、サーバー用の functions/_prompts.js に書き出す。
// キャラ設定を変えたら実行： node scripts/sync-prompts.mjs
import { readFileSync, writeFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const persona = html.match(/const PERSONA = (`[\s\S]*?`);/);
const fmt = html.match(/const FMT = (\{[\s\S]*?\n\});/);
if (!persona || !fmt) throw new Error("public/index.html から PERSONA / FMT が見つかりません");

writeFileSync(new URL("../functions/_prompts.js", import.meta.url),
`// 自動生成ファイル（scripts/sync-prompts.mjs）。直接編集せず public/index.html を編集してください。
export const PERSONA = ${persona[1]};
export const FMT = ${fmt[1]};
`);
console.log("functions/_prompts.js を更新しました");
