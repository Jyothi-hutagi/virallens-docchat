import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { userId } from "../auth.js";
import { config } from "../config.js";
import type { Db } from "../db/index.js";
import { answerQuestion } from "../rag/answer.js";
import { isUuid } from "./util.js";

const askSchema = z.object({
  question: z.string().trim().min(1, "Ask a question").max(2000, "Question is too long"),
  documentIds: z.array(z.string().uuid()).max(100).nullable().optional(),
});

export function conversationsRouter(db: Db) {
  const r = Router();

  r.get("/", async (req, res) => {
    const { rows } = await db.query(
      `SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 200`,
      [userId(req)],
    );
    res.json({ conversations: rows.map((c) => ({ id: c.id, title: c.title, createdAt: c.created_at, updatedAt: c.updated_at })) });
  });

  r.post("/", async (req, res) => {
    const { rows } = await db.query(`INSERT INTO conversations (user_id) VALUES ($1) RETURNING id, title, created_at, updated_at`, [
      userId(req),
    ]);
    const c = rows[0]!;
    res.status(201).json({ conversation: { id: c.id, title: c.title, createdAt: c.created_at, updatedAt: c.updated_at } });
  });

  r.get("/:id", async (req, res) => {
    const uid = userId(req);
    if (!isUuid(req.params.id)) return void res.status(404).json({ error: "Conversation not found." });
    const conv = (await db.query(`SELECT id, title FROM conversations WHERE id = $1 AND user_id = $2`, [req.params.id, uid])).rows[0];
    if (!conv) return void res.status(404).json({ error: "Conversation not found." });
    const messages = (
      await db.query(
        `SELECT id, role, content, status, scope, created_at FROM messages WHERE conversation_id = $1 AND user_id = $2 ORDER BY created_at`,
        [conv.id, uid],
      )
    ).rows;
    const citations = (
      await db.query(
        `SELECT c.message_id, c.label, c.document_id, c.version_id, c.page_start, c.page_end, c.snippet,
                d.title, v.version, (d.current_version_id = c.version_id) AS is_current
         FROM citations c
         JOIN messages m ON m.id = c.message_id
         JOIN documents d ON d.id = c.document_id
         JOIN document_versions v ON v.id = c.version_id
         WHERE m.conversation_id = $1 AND c.user_id = $2
         ORDER BY c.label`,
        [conv.id, uid],
      )
    ).rows;
    res.json({
      conversation: { id: conv.id, title: conv.title },
      messages: messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        status: m.status,
        notes: m.role === "assistant" ? (m.scope?.notes ?? []) : [],
        createdAt: m.created_at,
        citations: citations
          .filter((c) => c.message_id === m.id)
          .map((c) => ({
            label: c.label,
            documentId: c.document_id,
            versionId: c.version_id,
            title: c.title,
            version: c.version,
            isCurrent: c.is_current,
            pageStart: c.page_start,
            pageEnd: c.page_end,
            snippet: c.snippet,
          })),
      })),
    });
  });

  r.delete("/:id", async (req, res) => {
    if (!isUuid(req.params.id)) return void res.status(404).json({ error: "Conversation not found." });
    const { rows } = await db.query(`DELETE FROM conversations WHERE id = $1 AND user_id = $2 RETURNING id`, [
      req.params.id,
      userId(req),
    ]);
    if (!rows[0]) return void res.status(404).json({ error: "Conversation not found." });
    res.json({ ok: true });
  });

  const askLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: config.NODE_ENV === "test" ? 1000 : 20,
    keyGenerator: (req) => req.user?.id ?? "anon",
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: "You're asking questions too quickly. Wait a moment and try again." },
  });

  /** Ask a question. Streams Server-Sent Events: status, token..., then done (the stored message). */
  r.post("/:id/messages", askLimiter, async (req, res) => {
    const uid = userId(req);
    if (!isUuid(req.params.id)) return void res.status(404).json({ error: "Conversation not found." });
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message });
    const conv = (await db.query(`SELECT id FROM conversations WHERE id = $1 AND user_id = $2`, [req.params.id, uid])).rows[0];
    if (!conv) return void res.status(404).json({ error: "Conversation not found." });

    let documentIds = parsed.data.documentIds?.length ? parsed.data.documentIds : null;
    if (documentIds) {
      // Only the caller's own documents survive the filter.
      const owned = (
        await db.query(`SELECT id FROM documents WHERE user_id = $1 AND id = ANY($2::uuid[])`, [uid, documentIds])
      ).rows.map((r) => r.id as string);
      if (!owned.length) return void res.status(400).json({ error: "None of the selected documents exist." });
      documentIds = owned;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);

    try {
      for await (const event of answerQuestion(db, uid, conv.id, parsed.data.question, documentIds)) send(event);
    } catch (err) {
      console.error("[chat]", err);
      send({ type: "error", error: "Something went wrong while answering. Please try again." });
    }
    res.end();
  });

  return r;
}
