// Cloudflare Pages Functions： POST /api/chat
// Cloudflare Workers AI（1日10,000ニューロンまで無料）でAIコナンくんを動かす。
// APIキーは不要。Pagesの設定で Workers AI のバインディング（名前：AI）を追加するだけ。
// 任意の環境変数：
//   AI_MODEL        … 使うモデル（既定：@cf/zai-org/glm-4.7-flash）
//   ALLOWED_ORIGIN  … 公開URL（例 https://ai-conan.pages.dev）。他サイトからの利用を防ぐ
import { PERSONA, FMT } from "../_prompts.js";

const DEFAULT_MODEL = "@cf/zai-org/glm-4.7-flash";
// 「Lens 4 Pro」（deep）「Lens 4 Lite」（mini）は同じAIで、考える長さと口数を変えたもの
const VARIANT = {
  std:  { max_tokens: 1500, line: "" },
  deep: { max_tokens: 2500, line: "今回は時間をかけて、証言の矛盾を一つずつ丁寧に検証してから答える。" },
  mini: { max_tokens: 700,  line: "今回は手短に、要点だけ答える。" },
};
const MAX_MESSAGES = 12;   // 送る会話の最大件数（無料枠の節約）
const MAX_CHARS = 4000;    // 1メッセージの最大文字数
const VOICE_LINE = { kid: "今回の話し方：表の顔（小学生）。", true: "今回の話し方：本音（高校生探偵）。" };

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });

export async function onRequestGet({ env }) {
  // 画面側が「サーバー経由で使えるか」を確かめるための応答
  return json({ ok: !!env.AI, name: "Lens 4" });
}

export async function onRequestPost({ request, env }) {
  if (!env.AI) return json({ error: "ai_binding_missing" }, 500);

  if (env.ALLOWED_ORIGIN) {
    const origin = request.headers.get("origin") || "";
    if (origin !== env.ALLOWED_ORIGIN) return json({ error: "forbidden" }, 403);
  }

  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_json" }, 400); }

  const variant = VARIANT[body.model] || VARIANT.std;
  const mode = FMT[body.mode] ? body.mode : "chat";
  const voice = VOICE_LINE[body.voice] ? body.voice : "kid";

  const messages = (Array.isArray(body.messages) ? body.messages : [])
    .slice(-MAX_MESSAGES)
    .filter(m => (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map(m => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }));
  while (messages.length && messages[0].role !== "user") messages.shift();
  if (!messages.length || messages[messages.length - 1].role !== "user") return json({ error: "bad_messages" }, 400);

  const system = [PERSONA, VOICE_LINE[voice], variant.line, FMT[mode]].filter(Boolean).join("\n");

  try {
    const stream = await env.AI.run(env.AI_MODEL || DEFAULT_MODEL, {
      messages: [{ role: "system", content: system }, ...messages],
      max_tokens: variant.max_tokens,
      stream: true,
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
    });
  } catch (e) {
    const msg = String(e && e.message || e);
    // 無料枠を使い切ったとき（無料プランでは請求されず、エラーになるだけ）
    if (/limit|quota|neuron|429|4006/i.test(msg)) return json({ error: "quota" }, 429);
    return json({ error: "ai_error", detail: msg.slice(0, 200) }, 502);
  }
}
