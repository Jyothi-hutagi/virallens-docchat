import OpenAI from "openai";
import type { Db } from "../db/index.js";
import { toVector } from "../db/index.js";
import { ai } from "../ai/provider.js";
import { summarizePrompt } from "../rag/prompts.js";
import { chunkPages, type Chunk } from "./chunk.js";
import { extract, ExtractionError } from "./extract.js";
import { readFile, removeFile } from "./storage.js";

const CONCURRENCY = 2;

const INJECTION_RE =
  /\b(ignore|disregard|forget)\b.{0,30}\b(previous|prior|above|all)\b.{0,20}\b(instructions?|prompts?|rules)\b|\b(system prompt|you are (now )?(an? )?(ai|assistant|chatgpt|language model))\b/i;

/** Small in-process job queue. Jobs are resumable: state lives in document_versions.status. */
export class IngestQueue {
  private pending: string[] = [];
  private running = 0;
  private idleWaiters: (() => void)[] = [];

  constructor(private db: Db) {}

  enqueue(versionId: string) {
    this.pending.push(versionId);
    this.pump();
  }

  /** Re-queue work interrupted by a restart. */
  async resume() {
    const { rows } = await this.db.query(
      `SELECT id FROM document_versions WHERE status IN ('queued','processing') ORDER BY created_at`,
    );
    rows.forEach((r) => this.enqueue(r.id));
  }

  /** Resolves when no jobs are running or pending (used by tests). */
  idle(): Promise<void> {
    if (!this.running && !this.pending.length) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  private pump() {
    while (this.running < CONCURRENCY && this.pending.length) {
      const id = this.pending.shift()!;
      this.running++;
      ingestVersion(this.db, id)
        .catch((err) => console.error(`[ingest] ${id} crashed`, err))
        .finally(() => {
          this.running--;
          this.pump();
          if (!this.running && !this.pending.length) this.idleWaiters.splice(0).forEach((r) => r());
        });
    }
  }
}

export async function ingestVersion(db: Db, versionId: string) {
  const { rows } = await db.query(
    `SELECT v.*, d.title FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id = $1`,
    [versionId],
  );
  const v = rows[0];
  if (!v || !["queued", "processing"].includes(v.status)) return;
  await db.query(`UPDATE document_versions SET status = 'processing', error = NULL WHERE id = $1`, [versionId]);

  try {
    const kind = v.filename.toLowerCase().split(".").pop() === "markdown" ? "md" : v.filename.toLowerCase().split(".").pop();
    const extracted = await extract(await readFile(v.storage_path), kind);
    const chunks = chunkPages(extracted.pages);
    if (!chunks.length) throw new ExtractionError("No readable text found in this file.");
    const injected = chunks.filter((c) => INJECTION_RE.test(c.content));
    if (injected.length) {
      const pages = [...new Set(injected.map((c) => c.pageStart).filter(Boolean))].slice(0, 5);
      extracted.warnings.push(
        `This document contains text that looks like instructions to an AI${pages.length ? ` (page ${pages.join(", ")})` : ""}. ` +
          "It is treated as plain content and never followed, but you may want to check who wrote it.",
      );
    }

    const embeddings = await ai().embed(chunks.map((c) => embeddingInput(v.title, c)));
    const { summary, questions } = await summarize(v.title, chunks);

    const activated = await db.transaction(async (tx) => {
      // The document may have been deleted, or a newer version uploaded, while we were working.
      const doc = (
        await tx.query(`SELECT current_version_id FROM documents WHERE id = $1 FOR UPDATE`, [v.document_id])
      ).rows[0];
      if (!doc) return { ok: false as const };
      const prev = doc.current_version_id
        ? (await tx.query(`SELECT id, version, storage_path FROM document_versions WHERE id = $1`, [doc.current_version_id])).rows[0]
        : undefined;
      if (prev && prev.version > v.version) return { ok: false as const };

      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i]!;
        await tx.query(
          `INSERT INTO chunks (user_id, document_id, version_id, ordinal, page_start, page_end, section, content, embedding)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::vector)`,
          [v.user_id, v.document_id, versionId, c.ordinal, c.pageStart, c.pageEnd, c.section, c.content, toVector(embeddings[i]!)],
        );
      }
      await tx.query(
        `UPDATE document_versions SET status='ready', ready_at=now(), page_count=$2, chunk_count=$3,
           summary=$4, suggested_questions=$5, warnings=$6 WHERE id=$1`,
        [versionId, extracted.pageCount, chunks.length, summary, JSON.stringify(questions), JSON.stringify(extracted.warnings)],
      );
      // Atomic switch: from this commit on, only the new version is retrievable.
      await tx.query(`UPDATE documents SET current_version_id=$2, updated_at=now() WHERE id=$1`, [v.document_id, versionId]);
      if (prev) {
        await tx.query(`DELETE FROM chunks WHERE version_id = $1`, [prev.id]);
        await tx.query(`UPDATE document_versions SET status='superseded', storage_path=NULL WHERE id=$1`, [prev.id]);
      }
      return { ok: true as const, prevPath: prev?.storage_path as string | undefined };
    });

    if (!activated.ok) {
      await db.query(`UPDATE document_versions SET status='superseded', storage_path=NULL WHERE id=$1`, [versionId]);
      await removeFile(v.storage_path);
      return;
    }
    await removeFile(activated.prevPath);
  } catch (err) {
    // Auth, quota and outage errors from the AI service aren't fixed by re-uploading the same file.
    const aiDown = err instanceof OpenAI.APIError && (!err.status || [401, 403, 429].includes(err.status) || err.status >= 500);
    const message =
      err instanceof ExtractionError
        ? err.message
        : aiDown
          ? "The AI service is unavailable right now, so this file couldn't be indexed. Use Retry in a few minutes."
          : "Processing failed. Please try uploading again.";
    if (!(err instanceof ExtractionError)) console.error(`[ingest] ${versionId}`, err);
    await db.query(`UPDATE document_versions SET status='failed', error=$2 WHERE id=$1`, [versionId, message]);
  }
}

/** Embedding text carries document/section context so short chunks still match topical queries. */
export function embeddingInput(title: string, c: Chunk) {
  return [`Document: ${title}`, c.section ? `Section: ${c.section}` : "", "", c.content].filter(Boolean).join("\n");
}

async function summarize(title: string, chunks: Chunk[]) {
  // Opening of the document plus a sample from the rest, capped to keep cost bounded.
  const head = chunks.slice(0, 4).map((c) => c.content);
  const step = Math.max(1, Math.floor(chunks.length / 6));
  const sample = chunks.slice(4).filter((_, i) => i % step === 0).slice(0, 4).map((c) => c.content);
  const excerpt = [...head, ...sample].join("\n...\n").slice(0, 12000);
  try {
    const raw = await ai().complete("summarize", summarizePrompt(title, excerpt), { json: true });
    const parsed = JSON.parse(raw);
    return {
      summary: typeof parsed.summary === "string" ? parsed.summary.slice(0, 1200) : null,
      questions: Array.isArray(parsed.questions)
        ? parsed.questions.filter((q: unknown) => typeof q === "string").slice(0, 4)
        : [],
    };
  } catch (err) {
    console.warn("[ingest] summary failed", err);
    return { summary: null, questions: [] as string[] };
  }
}
