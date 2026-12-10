import type { PageText } from "./extract.js";

export type Chunk = {
  ordinal: number;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
  section: string | null;
};

type Line = { text: string; page: number | null };

const TARGET = 1400; // chars (~350 tokens): small enough for precise citations
const MAX = 2200;
const OVERLAP = 250;

const isTableRow = (s: string) => (s.match(/ \| /g)?.length ?? 0) >= 1;

const HEADING_RE =
  /^(#{1,6}\s+.+|(\d+(\.\d+)*\.?|[IVXLC]+\.|(section|article|chapter|part|schedule|appendix|annex)\s+[\w.]+)\s+[A-Z].{0,80}|[A-Z][A-Z0-9 ,&'()/-]{3,80})$/i;

export function isHeading(line: string) {
  const t = line.trim();
  if (t.length < 3 || t.length > 90 || isTableRow(t) || /[.;:,]$/.test(t)) return false;
  if (t.startsWith("#")) return true;
  // Numbered headings ("3.2 Termination") or ALL CAPS lines.
  return HEADING_RE.test(t) && (/^[\d#IVXLC]|^(section|article|chapter|part|schedule|appendix|annex)\b/i.test(t) || t === t.toUpperCase());
}

/** Split very long lines (e.g. unwrapped text files) into sentence-sized pieces. */
function splitLong(text: string): string[] {
  if (text.length <= MAX / 2) return [text];
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && cur.length + s.length > MAX / 2) {
      out.push(cur.trim());
      cur = "";
    }
    cur += s;
    while (cur.length > MAX) {
      out.push(cur.slice(0, MAX));
      cur = cur.slice(MAX);
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function chunkPages(pages: PageText[]): Chunk[] {
  const lines: Line[] = [];
  for (const p of pages) {
    for (const raw of p.text.split("\n")) {
      for (const text of splitLong(raw.trimEnd())) lines.push({ text, page: p.page });
    }
    lines.push({ text: "", page: p.page });
  }

  const chunks: Chunk[] = [];
  let buf: Line[] = [];
  let size = 0;
  let section: string | null = null;
  let chunkSection: string | null = null;
  let tableHeader: string | null = null;

  const flush = (carryOverlap: boolean) => {
    const content = buf.map((l) => l.text).join("\n").replace(/\n{3,}/g, "\n\n").trim();
    if (content.replace(/[\s|-]/g, "").length >= 20) {
      const pagesIn = buf.map((l) => l.page).filter((p): p is number => p !== null);
      chunks.push({
        ordinal: chunks.length,
        content,
        pageStart: pagesIn.length ? Math.min(...pagesIn) : null,
        pageEnd: pagesIn.length ? Math.max(...pagesIn) : null,
        section: chunkSection,
      });
    }
    let carry: Line[] = [];
    if (carryOverlap) {
      let n = 0;
      for (let i = buf.length - 1; i >= 0 && n < OVERLAP; i--) {
        const l = buf[i]!;
        if (l.text.length > OVERLAP) break;
        carry.unshift(l);
        n += l.text.length;
      }
    }
    // A table split across chunks keeps its header row so numbers stay labelled.
    const last = buf[buf.length - 1];
    if (tableHeader && last && isTableRow(last.text) && carry[0]?.text !== tableHeader) {
      carry = [{ text: `${tableHeader}  (table continued)`, page: last.page }, ...carry.filter((l) => isTableRow(l.text))];
    }
    buf = carry;
    size = carry.reduce((n, l) => n + l.text.length + 1, 0);
    chunkSection = section;
  };

  let prev: Line | undefined;
  for (const line of lines) {
    const t = line.text.trim();
    const heading = t && isHeading(t);
    if (isTableRow(t)) {
      if (!prev || !isTableRow(prev.text.trim())) tableHeader = t;
    } else if (t) {
      tableHeader = null;
    }

    if (heading && size > TARGET * 0.4) flush(false);
    if (heading) {
      section = t.replace(/^#+\s*/, "");
      if (!buf.some((l) => l.text.trim())) chunkSection = section;
    }
    if (chunkSection === null) chunkSection = section;

    const atBoundary = !t || heading;
    if ((size >= TARGET && atBoundary) || size + t.length > MAX) flush(true);

    buf.push(line);
    size += line.text.length + 1;
    prev = line;
  }
  flush(false);
  return chunks;
}
