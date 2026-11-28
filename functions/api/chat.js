// Cloudflare Pages Functions： POST /api/chat
// Cloudflare Workers AI（1日10,000ニューロンまで無料）でAIコナンくんを動かす。
// APIキーは不要。Workers AI のバインディング（名前：AI）は wrangler.toml に書いてある。
// 任意の環境変数：
//   AI_MODEL        … 使うモデル（既定：@cf/meta/llama-4-scout-17b-16e-instruct）
//                      ※「考える」段階のあるモデル（推論モデル）は返事が遅く、文字数を使い切りやすいので非推奨
//   ALLOWED_ORIGIN  … 公開URL（例 https://ai-conan.pages.dev）。他サイトからの利用を防ぐ
import { PERSONA, FMT } from "../_prompts.js";

const DEFAULT_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
// 「Lens 4 Pro」（deep）「Lens 4 Lite」（mini）は同じAIで、考える長さと口数を変えたもの
const VARIANT = {
  std:  { max_tokens: 1200, line: "" },
  deep: { max_tokens: 2000, line: "今回は時間をかけて、証言の矛盾を一つずつ丁寧に検証してから答える。" },
  mini: { max_tokens: 600,  line: "今回は手短に、要点だけ答える。" },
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

// AIの返事の形式（モデルによって違う）を {"response":"…"} にそろえて流す
function normalize(upstream) {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const send = (c, text) => c.enqueue(enc.encode(`data: ${JSON.stringify({ response: text })}\n\n`));
  const pick = j => {
    if (!j || typeof j !== "object") return "";
    if (typeof j.response === "string") return j.response;
    const ch = j.choices && j.choices[0];
    if (ch) return (ch.delta && typeof ch.delta.content === "string" ? ch.delta.content : "") || (typeof ch.text === "string" ? ch.text : "");
    return "";
  };
  // ストリームでなく、まとめて返ってきた場合
  if (!upstream || typeof upstream.getReader !== "function") {
    const text = pick(upstream) || (upstream && upstream.result && pick(upstream.result)) || "";
    return new ReadableStream({ start(c) { if (text) send(c, text); c.enqueue(enc.encode("data: [DONE]\n\n")); c.close(); } });
  }
  const reader = upstream.getReader();
  let buf = "";
  return new ReadableStream({
    async pull(c) {
      // 文字が1つも取れなかったときは、次のかたまりを読みに行く（止まらないように）
      for (;;) {
        const { value, done } = await reader.read();
        if (done) { c.enqueue(enc.encode("data: [DONE]\n\n")); c.close(); return; }
        buf += typeof value === "string" ? value : dec.decode(value, { stream: true });
        const lines = buf.split("\n"); buf = lines.pop();
        let sent = false;
        for (const ln of lines) {
          if (!ln.startsWith("data:")) continue;
          const d = ln.slice(5).trim(); if (!d || d === "[DONE]") continue;
          try { const t = pick(JSON.parse(d)); if (t) { send(c, t); sent = true; } } catch (_) {}
        }
        if (sent) return;
      }
    },
    cancel() { reader.cancel(); },
  });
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
    const upstream = await env.AI.run(env.AI_MODEL || DEFAULT_MODEL, {
      messages: [{ role: "system", content: system }, ...messages],
      max_tokens: variant.max_tokens,
      stream: true,
    });
    return new Response(normalize(upstream), {
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
    });
  } catch (e) {
    const msg = String((e && e.message) || e);
    // 無料枠を使い切ったとき（無料プランでは請求されず、エラーになるだけ）
    if (/limit|quota|neuron|429|4006/i.test(msg)) return json({ error: "quota" }, 429);
    return json({ error: "ai_error", detail: msg.slice(0, 200) }, 502);
  }
}
