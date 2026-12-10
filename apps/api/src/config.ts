import path from "node:path";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  API_PORT: z.coerce.number().default(4000),
  // Empty => embedded Postgres (PGlite) persisted under DATA_DIR. Set to use a real Postgres with pgvector.
  DATABASE_URL: z.string().optional(),
  DATA_DIR: z.string().default(path.resolve(process.cwd(), "data")),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),

  AI_PROVIDER: z.enum(["openai", "mock"]).default("openai"),
  OPENAI_API_KEY: z.string().optional(),
  // Any OpenAI-compatible endpoint (OpenAI, Azure proxy, OpenRouter, Ollama, ...)
  OPENAI_BASE_URL: z.string().optional(),
  CHAT_MODEL: z.string().default("gpt-4.1-mini"),
  EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),
  EMBEDDING_DIMENSIONS: z.coerce.number().default(1536),
  // Below this cosine similarity (and with no keyword hit) a question is "not found" without calling the model.
  // Scales differ per embedding model: measured off-topic vs answerable maxima were 0.45-0.49 vs 0.70-0.82
  // for gemini-embedding-001 (use 0.6); 0.2 is an unmeasured default for text-embedding-3-small.
  RELEVANCE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.2),

  MAX_UPLOAD_MB: z.coerce.number().default(30),
  SESSION_DAYS: z.coerce.number().default(14),
});

// Node's --env-file keeps the "\r" of CRLF .env files (e.g. edited on Windows), which breaks model names and keys.
const env = Object.fromEntries(Object.entries(process.env).map(([k, v]) => [k, v?.trim()]));
const parsed = schema.safeParse(env);
if (!parsed.success) {
  console.error("Invalid environment:", parsed.error.issues);
  process.exit(1);
}

export const config = parsed.data;

export function assertAiConfigured() {
  if (config.AI_PROVIDER === "openai" && !config.OPENAI_API_KEY) {
    console.error(
      "\nOPENAI_API_KEY is not set. Copy .env.example to .env and add a key " +
        "(or set AI_PROVIDER=mock to run without a model — answers will be fake).\n",
    );
    process.exit(1);
  }
}
