import type { Db } from "../db/index.js";
import { ai } from "../ai/provider.js";
import { config } from "../config.js";
import { answerPrompt, NOT_FOUND, rewritePrompt } from "./prompts.js";
import { retrieve, type RetrievedChunk } from "./retrieve.js";

export type Citation = {
  label: number;
  documentId: string;
  versionId: string;
  title: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  snippet: string;
};

export type AnswerStatus = "answered" | "not_found" | "unverified" | "error";

export type AnswerEvent =
  | { type: "status"; stage: "searching" | "answering"; query?: string }
  | { type: "token"; text: string }
  | { type: "done"; message: StoredMessage }
  | { type: "error"; error: string };

export type StoredMessage = {
  id: string;
  role: "assistant";
  content: string;
  status: AnswerStatus;
  notes: string[];
  citations: Citation[];
  createdAt: string;
};

const NOT_FOUND_TEXT =
  "I couldn't find an answer to that in your documents. Try rephrasing, or check that the right document is uploaded and selected.";

export async function* answerQuestion(
  db: Db,
  userId: string,
  conversationId: string,
  question: string,
  documentIds: string[] | null,
): AsyncGenerator<AnswerEvent> {
  const history = (
    await db.query<{ role: string; content: string }>(
      `SELECT role, content FROM messages WHERE conversation_id = $1 AND user_id = $2 AND status <> 'redacted'
       ORDER BY created_at DESC LIMIT 6`,
      [conversationId, userId],
    )
  ).rows.reverse();

  await db.query(
    `INSERT INTO messages (conversation_id, user_id, role, content, scope) VALUES ($1,$2,'user',$3,$4)`,
    [conversationId, userId, question, JSON.stringify(documentIds)],
  );
  await db.query(
    `UPDATE conversations SET updated_at = now(),
       title = CASE WHEN title = 'New chat' THEN left($3, 80) ELSE title END
     WHERE id = $1 AND user_id = $2`,
    [conversationId, userId, question.replace(/\s+/g, " ").trim()],
  );

  // Follow-ups ("what about the second one?") are rewritten into a standalone question. The answer
  // is then generated from that question + retrieved sources only — never from earlier chat turns —
  // so every claim has to trace back to a document.
  let standalone = question;
  if (history.length) {
    standalone = (await ai().complete("rewrite", rewritePrompt(history, question))).trim() || question;
  }
  yield { type: "status", stage: "searching", query: standalone };

  const sources = await retrieve(db, userId, standalone, documentIds);
  const anyRelevant = sources.some((s) => s.keywordHit || s.similarity >= config.RELEVANCE_THRESHOLD);

  let raw = NOT_FOUND;
  if (anyRelevant) {
    yield { type: "status", stage: "answering" };
    raw = "";
    let released = false;
    for await (const delta of ai().stream("answer", answerPrompt(standalone, sources))) {
      raw += delta;
      // Hold back the first few characters so a NOT_FOUND sentinel is never shown to the user.
      if (!released && raw.trimStart().length >= NOT_FOUND.length + 1) {
        released = !raw.trimStart().startsWith(NOT_FOUND);
        if (released) yield { type: "token", text: raw };
      } else if (released) {
        yield { type: "token", text: delta };
      }
    }
  }

  const result = verifyAnswer(raw, sources);
  const content = result.status === "not_found" ? NOT_FOUND_TEXT : result.content;

  const message = await db.transaction(async (tx) => {
    const row = (
      await tx.query(
        `INSERT INTO messages (conversation_id, user_id, role, content, status, scope)
         VALUES ($1,$2,'assistant',$3,$4,$5) RETURNING id, created_at`,
        [conversationId, userId, content, result.status, JSON.stringify({ documentIds, notes: result.notes, query: standalone })],
      )
    ).rows[0]!;
    for (const c of result.citations) {
      await tx.query(
        `INSERT INTO citations (message_id, user_id, document_id, version_id, label, page_start, page_end, snippet)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [row.id, userId, c.documentId, c.versionId, c.label, c.pageStart, c.pageEnd, c.snippet],
      );
    }
    return {
      id: row.id,
      role: "assistant" as const,
      content,
      status: result.status,
      notes: result.notes,
      citations: result.citations,
      createdAt: new Date(row.created_at).toISOString(),
    };
  });
  yield { type: "done", message };
}

/**
 * Deterministic checks on the model output:
 * - drop citations to sources that were never provided,
 * - flag answers with no citations at all,
 * - flag numbers that don't appear in any cited source (the most damaging kind of hallucination).
 */
export function verifyAnswer(raw: string, sources: RetrievedChunk[]) {
  const text = raw.trim();
  if (!text || text.startsWith(NOT_FOUND)) {
    return { status: "not_found" as AnswerStatus, content: "", citations: [] as Citation[], notes: [] as string[] };
  }

  const used = new Set<number>();
  const content = expandCitationGroups(text)
    .replace(/\[S(\d+)\]/g, (m, n) => {
      const i = Number(n);
      if (i >= 1 && i <= sources.length) {
        used.add(i);
        return m;
      }
      return "";
    })
    .replace(new RegExp(`\\s*${NOT_FOUND}\\s*$`), "")
    .trim();

  const citations: Citation[] = [...used].sort((a, b) => a - b).map((label) => {
    const s = sources[label - 1]!;
    return {
      label,
      documentId: s.documentId,
      versionId: s.versionId,
      title: s.title,
      version: s.version,
      pageStart: s.pageStart,
      pageEnd: s.pageEnd,
      snippet: s.content,
    };
  });

  const notes: string[] = [];
  if (!citations.length) {
    notes.push("This answer doesn't cite any source, so it can't be verified against your documents.");
  } else {
    const cited = new Set(citations.flatMap((c) => numbersIn(c.snippet)));
    const missing = [...new Set(numbersIn(content.replace(/\[S\d+\]/g, "")))].filter((n) => !cited.has(n));
    if (missing.length) {
      notes.push(
        `These figures don't appear verbatim in the cited sources (they may be calculated, or wrong): ${missing.slice(0, 5).join(", ")}. Check the sources before relying on them.`,
      );
    }
  }
  return { status: (notes.length ? "unverified" : "answered") as AnswerStatus, content, citations, notes };
}

/**
 * Models don't always use one bracket per source: "[S1, S2]", "[S1; S3]", "[S2-S4]" are rewritten to
 * "[S1][S2]" etc. so every id goes through the same validation. Ranges are capped so "[S1-S999999]" stays cheap.
 */
function expandCitationGroups(text: string) {
  return text.replace(/\[\s*S\d+(?:\s*(?:,|;|&|and|-|–)\s*S?\d+)+\s*\]/gi, (group) => {
    const ids: number[] = [];
    for (const part of group.slice(1, -1).split(/\s*(?:,|;|&|\band\b)\s*/i)) {
      const range = part.match(/^S?(\d+)\s*[-–]\s*S?(\d+)$/i);
      if (range) {
        const [a, b] = [Number(range[1]), Number(range[2])];
        for (let i = a; i <= Math.min(b, a + 20); i++) ids.push(i);
      } else {
        const n = part.match(/^S?(\d+)$/i);
        if (n) ids.push(Number(n[1]));
      }
    }
    return ids.map((i) => `[S${i}]`).join("");
  });
}

/** Normalised numbers worth checking: anything with 2+ digits or a decimal point. */
export function numbersIn(text: string): string[] {
  return (text.match(/\d[\d,]*(?:\.\d+)?/g) ?? [])
    .map((n) => n.replace(/,(?=\d{3}\b)/g, "").replace(/,/g, ""))
    .filter((n) => n.replace(/\D/g, "").length >= 2 || n.includes("."))
    .map((n) => (n.includes(".") ? String(Number(n)) : n.replace(/^0+(?=\d)/, "")));
}
