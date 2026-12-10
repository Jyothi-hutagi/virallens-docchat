import type { Queryable } from "../db/index.js";
import { toVector } from "../db/index.js";
import { ai } from "../ai/provider.js";

export type RetrievedChunk = {
  id: string;
  documentId: string;
  versionId: string;
  version: number;
  title: string;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
  section: string | null;
  similarity: number;
  keywordHit: boolean;
  score: number;
};

const CANDIDATES = 30;
const RRF_K = 60;
export const TOP_K = 8;

/**
 * Hybrid retrieval: dense (pgvector cosine) + lexical (Postgres full-text) fused with reciprocal
 * rank fusion. Lexical search catches exact terms (clause numbers, SKUs, names) embeddings blur.
 *
 * Scope is enforced in SQL: the owner's chunks only, and only the *current* version of each document.
 */
export async function retrieve(
  db: Queryable,
  userId: string,
  query: string,
  documentIds: string[] | null,
  topK = TOP_K,
): Promise<RetrievedChunk[]> {
  const [embedding] = await ai().embed([query]);
  const scope = documentIds?.length ? documentIds : null;

  const cols = `c.id, c.document_id, c.version_id, v.version, d.title, c.content, c.page_start, c.page_end, c.section`;
  const from = `
    FROM chunks c
    JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id AND d.user_id = $1
    JOIN document_versions v ON v.id = c.version_id`;
  const where = `c.user_id = $1 AND ($2::uuid[] IS NULL OR c.document_id = ANY($2::uuid[]))`;

  const dense = await db.query(
    `SELECT ${cols}, 1 - (c.embedding <=> $3::vector) AS similarity ${from}
     WHERE ${where}
     ORDER BY c.embedding <=> $3::vector LIMIT ${CANDIDATES}`,
    [userId, scope, toVector(embedding!)],
  );

  // OR the query terms together: natural-language questions rarely share *every* word with the answer.
  const tsq = (await db.query(`SELECT plainto_tsquery('english', $1)::text AS q`, [query])).rows[0]?.q as string;
  const lexical = tsq
    ? await db.query(
        `SELECT ${cols}, ts_rank_cd(c.tsv, q) AS rank ${from}
         CROSS JOIN to_tsquery('english', $3) q
         WHERE ${where} AND c.tsv @@ q
         ORDER BY rank DESC LIMIT ${CANDIDATES}`,
        [userId, scope, tsq.replaceAll(" & ", " | ")],
      )
    : { rows: [] };

  const fused = new Map<string, RetrievedChunk>();
  const add = (row: any, rank: number, kind: "dense" | "lexical") => {
    const hit =
      fused.get(row.id) ??
      ({
        id: row.id,
        documentId: row.document_id,
        versionId: row.version_id,
        version: row.version,
        title: row.title,
        content: row.content,
        pageStart: row.page_start,
        pageEnd: row.page_end,
        section: row.section,
        similarity: 0,
        keywordHit: false,
        score: 0,
      } satisfies RetrievedChunk);
    hit.score += 1 / (RRF_K + rank + 1);
    if (kind === "dense") hit.similarity = Number(row.similarity);
    else hit.keywordHit = true;
    fused.set(row.id, hit);
  };
  dense.rows.forEach((r, i) => add(r, i, "dense"));
  lexical.rows.forEach((r, i) => add(r, i, "lexical"));

  return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, topK);
}
