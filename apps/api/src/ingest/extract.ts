import mammoth from "mammoth";
import { parse as parseHtml, type HTMLElement, NodeType, type Node } from "node-html-parser";

/** One logical page of text. `page` is null for formats without pagination. */
export type PageText = { page: number | null; text: string };

export type Extracted = { pages: PageText[]; pageCount: number | null; warnings: string[] };

export class ExtractionError extends Error {}

export const SUPPORTED_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
};

export function detectKind(filename: string, mime: string): string | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (["pdf", "docx", "txt", "md", "markdown", "csv"].includes(ext)) return ext === "markdown" ? "md" : ext;
  return SUPPORTED_TYPES[mime] ?? null;
}

export async function extract(buf: Buffer, kind: string): Promise<Extracted> {
  switch (kind) {
    case "pdf":
      return extractPdf(buf);
    case "docx":
      return extractDocx(buf);
    case "csv":
      return { pages: [{ page: null, text: csvToTable(decodeText(buf)) }], pageCount: null, warnings: [] };
    case "txt":
    case "md":
      return { pages: [{ page: null, text: decodeText(buf) }], pageCount: null, warnings: [] };
    default:
      throw new ExtractionError(`Unsupported file type: ${kind}`);
  }
}

function decodeText(buf: Buffer) {
  const text = buf.toString("utf8");
  if (text.includes("\u0000")) throw new ExtractionError("File looks binary, not text.");
  return text.replace(/\r\n?/g, "\n");
}

// ---------------------------------------------------------------- PDF

type Item = { str: string; x: number; y: number; w: number; size: number };

async function extractPdf(buf: Buffer): Promise<Extracted> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(buf), useSystemFonts: false, verbosity: 0 });
  let doc;
  try {
    doc = await task.promise;
  } catch (err: any) {
    if (err?.name === "PasswordException") throw new ExtractionError("PDF is password-protected.");
    throw new ExtractionError("Could not read this PDF (it may be corrupt).");
  }

  const pageLines: string[][] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const items: Item[] = [];
    for (const it of content.items as any[]) {
      if (typeof it.str !== "string" || !it.str.trim()) continue;
      const [a, b, , , x, y] = it.transform as number[];
      items.push({ str: it.str, x: x!, y: y!, w: it.width, size: Math.hypot(a!, b!) || it.height || 10 });
    }
    pageLines.push(layoutLines(items));
    page.cleanup();
  }
  await task.destroy();

  const warnings: string[] = [];
  const stripped = stripRunningHeaders(pageLines);
  const pages = stripped.map((lines, i) => ({ page: i + 1, text: lines.join("\n") }));

  const textChars = pages.reduce((n, p) => n + p.text.replace(/\s/g, "").length, 0);
  const emptyPages = pages.filter((p) => p.text.replace(/\s/g, "").length < 20).length;
  if (textChars < 50) {
    throw new ExtractionError(
      "No extractable text found. This looks like a scanned/image-only PDF; OCR is not supported yet.",
    );
  }
  if (emptyPages > 0) {
    warnings.push(
      `${emptyPages} of ${pages.length} pages have no extractable text (likely scanned images). ` +
        "Questions about those pages can't be answered.",
    );
  }
  return { pages, pageCount: pages.length, warnings };
}

/**
 * Rebuild reading lines from positioned text items. Items on the same baseline become one line;
 * large horizontal gaps become " | " so table columns stay separated instead of running together.
 */
export function layoutLines(items: Item[]): string[] {
  if (!items.length) return [];
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: { y: number; size: number; items: Item[] }[] = [];
  for (const it of sorted) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row.y - it.y) <= Math.max(2, Math.min(row.size, it.size) * 0.45)) {
      row.items.push(it);
    } else {
      rows.push({ y: it.y, size: it.size, items: [it] });
    }
  }

  const lines: string[] = [];
  let prevRow: (typeof rows)[number] | undefined;
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
    let line = "";
    let prevEnd: number | null = null;
    for (const it of row.items) {
      if (prevEnd !== null) {
        const gap = it.x - prevEnd;
        if (gap > Math.max(it.size * 1.2, 8)) line = line.trimEnd() + " | ";
        else if (gap > it.size * 0.12 && !line.endsWith(" ") && !it.str.startsWith(" ")) line += " ";
      }
      line += it.str;
      prevEnd = it.x + it.w;
    }
    line = line.replace(/[ \t]+/g, " ").trim();
    if (!line) continue;
    if (prevRow && prevRow.y - row.y > Math.max(prevRow.size, row.size) * 1.8) lines.push("");
    lines.push(line);
    prevRow = row;
  }
  return lines;
}

/** Drop lines that repeat at the top/bottom of most pages (running headers, footers, page numbers). */
function stripRunningHeaders(pages: string[][]): string[][] {
  if (pages.length < 4) return pages;
  // Digits are only wildcarded in page-number-like lines; otherwise lines that differ by a number
  // (table rows, numbered clauses) would be mistaken for one repeated footer.
  const norm = (s: string) => {
    const base = s.toLowerCase().replace(/\s+/g, " ").trim();
    const wild = base.replace(/\d+/g, "#");
    const pageLike = /^\W*#\W*$|^#\s*(of|\/)\s*#$/.test(wild) || (wild.length <= 50 && /\bpage #/.test(wild));
    return pageLike ? wild : base;
  };
  const edge = (lines: string[]) => {
    const nonEmpty = lines.filter((l) => l.trim());
    return new Set([...nonEmpty.slice(0, 2), ...nonEmpty.slice(-2)].map(norm));
  };
  const counts = new Map<string, number>();
  for (const lines of pages) for (const k of edge(lines)) counts.set(k, (counts.get(k) ?? 0) + 1);
  const repeated = new Set([...counts].filter(([, c]) => c >= pages.length * 0.6).map(([k]) => k));
  if (!repeated.size) return pages;
  return pages.map((lines) => {
    const edges = edge(lines);
    return lines.filter((l) => !(repeated.has(norm(l)) && edges.has(norm(l))));
  });
}

// ---------------------------------------------------------------- DOCX

async function extractDocx(buf: Buffer): Promise<Extracted> {
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ buffer: buf })).value;
  } catch {
    throw new ExtractionError("Could not read this DOCX file.");
  }
  const lines: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType !== NodeType.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const tag = el.tagName?.toLowerCase();
    if (tag && /^h[1-6]$/.test(tag)) {
      lines.push("", `${"#".repeat(Number(tag[1]))} ${clean(el.text)}`, "");
    } else if (tag === "p") {
      const t = clean(el.text);
      if (t) lines.push(t, "");
    } else if (tag === "li") {
      lines.push(`- ${clean(el.text)}`);
    } else if (tag === "table") {
      lines.push("");
      for (const tr of el.querySelectorAll("tr")) {
        const cells = tr.querySelectorAll("th,td").map((c) => clean(c.text) || "-");
        lines.push(cells.join(" | "));
      }
      lines.push("");
    } else {
      el.childNodes.forEach(walk);
    }
  };
  parseHtml(html).childNodes.forEach(walk);
  const text = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) throw new ExtractionError("This DOCX file has no text.");
  return { pages: [{ page: null, text }], pageCount: null, warnings: [] };
}

const clean = (s: string) =>
  s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------- CSV

export function csvToTable(text: string): string {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows
    .filter((r) => r.some((c) => c.trim()))
    .map((r) => r.map((c) => c.replace(/\s+/g, " ").trim() || "-").join(" | "))
    .join("\n");
}
