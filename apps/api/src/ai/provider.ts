import OpenAI from "openai";
import { config } from "../config.js";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export type Task = "answer" | "rewrite" | "summarize";

export interface AiProvider {
  embed(texts: string[]): Promise<number[][]>;
  complete(task: Task, messages: ChatMessage[], opts?: { json?: boolean }): Promise<string>;
  stream(task: Task, messages: ChatMessage[]): AsyncIterable<string>;
}

// ~32 chunks x ~400 tokens stays under small per-minute token quotas (Gemini free tier: 30k/min),
// which a single oversized request could never fit into, however long it waited.
const EMBED_BATCH = 32;
const RATE_LIMIT_RETRIES = 8;

class OpenAiProvider implements AiProvider {
  private client = new OpenAI({ apiKey: config.OPENAI_API_KEY, baseURL: config.OPENAI_BASE_URL });

  async embed(texts: string[]) {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const res = await withRateLimitRetry(() =>
        this.client.embeddings.create({
          model: config.EMBEDDING_MODEL,
          input: texts.slice(i, i + EMBED_BATCH),
          dimensions: config.EMBEDDING_DIMENSIONS,
        }),
      );
      out.push(...res.data.sort((a, b) => a.index - b.index).map((d) => d.embedding));
    }
    return out;
  }

  async complete(_task: Task, messages: ChatMessage[], opts: { json?: boolean } = {}) {
    const res = await this.client.chat.completions.create({
      model: config.CHAT_MODEL,
      messages,
      temperature: 0,
      ...(opts.json ? { response_format: { type: "json_object" as const } } : {}),
    });
    return res.choices[0]?.message?.content ?? "";
  }

  async *stream(_task: Task, messages: ChatMessage[]) {
    const stream = await this.client.chat.completions.create({
      model: config.CHAT_MODEL,
      messages,
      temperature: 0,
      stream: true,
    });
    for await (const part of stream) {
      const delta = part.choices[0]?.delta?.content;
      if (delta) yield delta;
    }
  }
}

/**
 * Deterministic offline provider for tests and keyless demos. Embeddings are hashed
 * bag-of-words (so lexical overlap => similarity); "answers" quote the top source.
 */
export class MockProvider implements AiProvider {
  async embed(texts: string[]) {
    return texts.map((t) => hashEmbed(t, config.EMBEDDING_DIMENSIONS));
  }

  async complete(task: Task, messages: ChatMessage[]) {
    const last = messages[messages.length - 1]?.content ?? "";
    if (task === "rewrite") return last.split("\n").pop() ?? last;
    if (task === "summarize") {
      return JSON.stringify({
        summary: last.replace(/\s+/g, " ").slice(0, 200),
        questions: ["What is this document about?"],
      });
    }
    return mockAnswer(last);
  }

  async *stream(task: Task, messages: ChatMessage[]) {
    const text = await this.complete(task, messages);
    for (const piece of text.match(/.{1,12}/gs) ?? []) yield piece;
  }
}

function mockAnswer(prompt: string) {
  const m = prompt.match(/<source id="S(\d+)"[^>]*>\n([\s\S]*?)\n<\/source>/);
  if (!m) return "NOT_FOUND";
  const sentence = (m[2] ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  return `According to the document: "${sentence}" [S${m[1]}]`;
}

function hashEmbed(text: string, dims: number) {
  const v = new Array<number>(dims).fill(0);
  for (const tok of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) h = Math.imul(h ^ tok.charCodeAt(i), 16777619);
    v[Math.abs(h) % dims]! += 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

/**
 * Per-minute rate limits clear by themselves, so long documents are embedded slowly rather than failing.
 * Exhausted credit or daily quotas don't clear within minutes and are surfaced immediately.
 * Gemini's OpenAI-compatible API puts the wait in the message ("retry in 24.3s"), not a Retry-After header,
 * so the SDK's own retries give up too early.
 */
export async function withRateLimitRetry<T>(fn: () => Promise<T>, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const e = err as { status?: number; code?: unknown; message?: string; error?: unknown };
      const message = e.message ?? "";
      const permanent =
        ["insufficient_quota", "credit_balance_exhausted"].includes(String(e.code)) ||
        /per ?day|billing_hard_limit/i.test(message + JSON.stringify(e.error ?? ""));
      if (e.status !== 429 || permanent || attempt >= RATE_LIMIT_RETRIES) throw err;
      const hinted = Number(message.match(/retry in ([\d.]+)\s*s/i)?.[1]);
      await sleep(Math.min(Number.isFinite(hinted) ? hinted * 1000 + 500 : 2 ** attempt * 2000, 65_000));
    }
  }
}

let provider: AiProvider | undefined;
export function ai(): AiProvider {
  provider ??= config.AI_PROVIDER === "mock" ? new MockProvider() : new OpenAiProvider();
  return provider;
}
