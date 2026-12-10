import crypto from "node:crypto";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { userId } from "../auth.js";
import { config } from "../config.js";
import type { Db } from "../db/index.js";
import { detectKind } from "../ingest/extract.js";
import type { IngestQueue } from "../ingest/pipeline.js";
import { readFile, removeFile, saveFile } from "../ingest/storage.js";
import { isUuid } from "./util.js";

const MIME: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
};

export const REDACTED_TEXT = "This answer was removed because a document it was based on has been deleted.";

export function documentsRouter(db: Db, queue: IngestQueue) {
  const r = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  });

  r.get("/", async (req, res) => {
    const uid = userId(req);
    const docs = (
      await db.query(
        `SELECT id, title, current_version_id, created_at, updated_at FROM documents WHERE user_id = $1 ORDER BY updated_at DESC`,
        [uid],
      )
    ).rows;
    const versions = (
      await db.query(
        `SELECT id, document_id, version, filename, size_bytes, status, error, page_count, chunk_count, summary,
                suggested_questions, warnings, created_at, ready_at
         FROM document_versions WHERE user_id = $1 ORDER BY version DESC`,
        [uid],
      )
    ).rows;
    res.json({
      documents: docs.map((d) => {
        const vs = versions.filter((v) => v.document_id === d.id).map(serializeVersion);
        return {
          id: d.id,
          title: d.title,
          createdAt: d.created_at,
          updatedAt: d.updated_at,
          current: vs.find((v) => v.id === d.current_version_id) ?? null,
          // Newest upload still in flight or failed (newer than current).
          pending: vs.find((v) => ["queued", "processing", "failed"].includes(v.status)) ?? null,
          versions: vs,
        };
      }),
    });
  });

  /**
   * Upload a new document, or a new version of an existing one (`documentId` field).
   * A same-named file without `documentId` returns 409 so the client can ask: new version or separate document?
   */
  r.post("/", upload.single("file"), async (req, res) => {
    const uid = userId(req);
    const file = req.file;
    if (!file) return void res.status(400).json({ error: "No file uploaded." });
    if (!file.size) return void res.status(400).json({ error: "The file is empty." });
    const filename = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 200);
    const kind = detectKind(filename, file.mimetype);
    if (!kind) {
      return void res.status(415).json({ error: "Unsupported file type. Upload PDF, DOCX, TXT, Markdown or CSV." });
    }
    if (kind === "pdf" && file.buffer.subarray(0, 5).toString() !== "%PDF-") {
      return void res.status(415).json({ error: "This file is not a valid PDF." });
    }
    if (kind === "docx" && file.buffer.subarray(0, 2).toString() !== "PK") {
      return void res.status(415).json({ error: "This file is not a valid DOCX." });
    }
    const sha256 = crypto.createHash("sha256").update(file.buffer).digest("hex");
    const title = path.parse(filename).name.trim() || filename;
    const documentId = typeof req.body.documentId === "string" && req.body.documentId ? req.body.documentId : null;

    let docId: string;
    let version = 1;
    if (documentId) {
      if (!isUuid(documentId)) return void res.status(404).json({ error: "Document not found." });
      const doc = (await db.query(`SELECT id FROM documents WHERE id = $1 AND user_id = $2`, [documentId, uid])).rows[0];
      if (!doc) return void res.status(404).json({ error: "Document not found." });
      const latest = (
        await db.query(
          `SELECT version, sha256, status FROM document_versions WHERE document_id = $1 ORDER BY version DESC LIMIT 1`,
          [documentId],
        )
      ).rows[0];
      if (latest?.sha256 === sha256 && latest.status !== "failed") {
        return void res.status(409).json({ error: "This file is identical to the latest version.", code: "IDENTICAL" });
      }
      docId = documentId;
      version = (latest?.version ?? 0) + 1;
    } else {
      if (req.body.force !== "true") {
        const same = (
          await db.query(`SELECT id, title FROM documents WHERE user_id = $1 AND lower(title) = lower($2) LIMIT 1`, [uid, title])
        ).rows[0];
        if (same) {
          return void res.status(409).json({
            error: `You already have a document called "${same.title}".`,
            code: "SAME_NAME",
            documentId: same.id,
          });
        }
      }
      docId = (
        await db.query(`INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id`, [uid, title])
      ).rows[0]!.id;
    }

    const versionId = crypto.randomUUID();
    const storagePath = await saveFile(uid, versionId, file.buffer);
    await db.query(
      `INSERT INTO document_versions (id, document_id, user_id, version, filename, mime_type, size_bytes, sha256, storage_path)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [versionId, docId, uid, version, filename, MIME[kind], file.size, sha256, storagePath],
    );
    await db.query(`UPDATE documents SET updated_at = now() WHERE id = $1`, [docId]);
    queue.enqueue(versionId);
    res.status(202).json({ documentId: docId, versionId, version });
  });

  /** The extracted text, chunk by chunk — lets users check what the system actually "read" (tables especially). */
  r.get("/:id/text", async (req, res) => {
    if (!isUuid(req.params.id)) return void res.status(404).json({ error: "Document not found." });
    const { rows } = await db.query(
      `SELECT c.ordinal, c.page_start, c.page_end, c.section, c.content
       FROM chunks c JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id
       WHERE d.id = $1 AND d.user_id = $2 AND c.user_id = $2 ORDER BY c.ordinal`,
      [req.params.id, userId(req)],
    );
    res.json({
      chunks: rows.map((c) => ({ ordinal: c.ordinal, pageStart: c.page_start, pageEnd: c.page_end, section: c.section, content: c.content })),
    });
  });

  /** Original file of the current version (PDFs open inline so citations can jump to a page). */
  r.get("/:id/file", async (req, res) => {
    if (!isUuid(req.params.id)) return void res.status(404).json({ error: "Document not found." });
    const v = (
      await db.query(
        `SELECT v.filename, v.mime_type, v.storage_path FROM documents d
         JOIN document_versions v ON v.id = d.current_version_id
         WHERE d.id = $1 AND d.user_id = $2`,
        [req.params.id, userId(req)],
      )
    ).rows[0];
    if (!v?.storage_path) return void res.status(404).json({ error: "File not found." });
    const buf = await readFile(v.storage_path);
    const inline = v.mime_type === "application/pdf";
    res.setHeader("Content-Type", inline ? v.mime_type : "application/octet-stream");
    res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(v.filename)}`);
    res.setHeader("Content-Security-Policy", "sandbox");
    res.setHeader("Cache-Control", "private, no-store");
    res.send(buf);
  });

  r.post("/:id/retry", async (req, res) => {
    if (!isUuid(req.params.id)) return void res.status(404).json({ error: "Document not found." });
    const v = (
      await db.query(
        `SELECT v.id FROM document_versions v JOIN documents d ON d.id = v.document_id
         WHERE d.id = $1 AND d.user_id = $2 AND v.status = 'failed' AND v.storage_path IS NOT NULL
         ORDER BY v.version DESC LIMIT 1`,
        [req.params.id, userId(req)],
      )
    ).rows[0];
    if (!v) return void res.status(404).json({ error: "Nothing to retry." });
    await db.query(`UPDATE document_versions SET status = 'queued', error = NULL WHERE id = $1`, [v.id]);
    queue.enqueue(v.id);
    res.json({ ok: true });
  });

  /**
   * Delete = gone: chunks, embeddings, every version's file, and any chat answer that was built from it.
   * Answers are redacted (not just un-linked) because their text is derived from the document.
   */
  r.delete("/:id", async (req, res) => {
    if (!isUuid(req.params.id)) return void res.status(404).json({ error: "Document not found." });
    const uid = userId(req);
    const result = await db.transaction(async (tx) => {
      const doc = (await tx.query(`SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE`, [req.params.id, uid])).rows[0];
      if (!doc) return null;
      const paths = (
        await tx.query(`SELECT storage_path FROM document_versions WHERE document_id = $1 AND storage_path IS NOT NULL`, [doc.id])
      ).rows.map((r) => r.storage_path as string);
      const redacted = await tx.query(
        `UPDATE messages SET content = $3, status = 'redacted', scope = NULL
         WHERE user_id = $2 AND id IN (SELECT message_id FROM citations WHERE document_id = $1 AND user_id = $2)
         RETURNING id`,
        [doc.id, uid, REDACTED_TEXT],
      );
      // A redacted answer may also cite other documents; its snippets go too.
      await tx.query(
        `DELETE FROM citations WHERE user_id = $1 AND message_id IN (SELECT id FROM messages WHERE status = 'redacted' AND user_id = $1)`,
        [uid],
      );
      await tx.query(`DELETE FROM documents WHERE id = $1 AND user_id = $2`, [doc.id, uid]);
      return { paths, redacted: redacted.rows.length };
    });
    if (!result) return void res.status(404).json({ error: "Document not found." });
    await Promise.all(result.paths.map(removeFile));
    res.json({ ok: true, redactedAnswers: result.redacted });
  });

  return r;
}

function serializeVersion(v: any) {
  return {
    id: v.id,
    version: v.version,
    filename: v.filename,
    sizeBytes: v.size_bytes,
    status: v.status,
    error: v.error,
    pageCount: v.page_count,
    chunkCount: v.chunk_count,
    summary: v.summary,
    suggestedQuestions: v.suggested_questions ?? [],
    warnings: v.warnings ?? [],
    createdAt: v.created_at,
    readyAt: v.ready_at,
  };
}
