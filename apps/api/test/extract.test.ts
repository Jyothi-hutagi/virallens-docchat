import { describe, expect, it } from "vitest";
import { chunkPages } from "../src/ingest/chunk.js";
import { csvToTable, extract, ExtractionError } from "../src/ingest/extract.js";
import { makeDocx, makeImageOnlyPdf, makePdf } from "./fixtures.js";

describe("PDF extraction", () => {
  it("keeps table columns separated and rows on one line", async () => {
    const pdf = await makePdf([
      ["Quarterly Revenue", "", "Region\tQ1\tQ2\tQ3", "North\t1,200\t1,350\t1,410", "South\t980\t1,020\t1,105"],
    ]);
    const { pages } = await extract(pdf, "pdf");
    const lines = pages[0]!.text.split("\n");
    expect(lines).toContain("Region | Q1 | Q2 | Q3");
    expect(lines).toContain("North | 1,200 | 1,350 | 1,410");
    expect(lines).toContain("Quarterly Revenue");
  });

  it("removes running footers but keeps page numbers on chunks", async () => {
    const pages = Array.from({ length: 5 }, (_, i) => [`Body text for page ${i + 1} with enough words to be indexed.`]);
    const { pages: out } = await extract(await makePdf(pages, { footer: "ACME Confidential" }), "pdf");
    expect(out.map((p) => p.text).join("\n")).not.toContain("ACME Confidential");
    expect(out[2]!.page).toBe(3);
  });

  it("rejects image-only PDFs with an explicit message instead of indexing nothing", async () => {
    await expect(extract(await makeImageOnlyPdf(), "pdf")).rejects.toThrow(ExtractionError);
    await expect(extract(await makeImageOnlyPdf(), "pdf")).rejects.toThrow(/scanned/);
  });
});

describe("DOCX and CSV extraction", () => {
  it("keeps headings and tables from DOCX", async () => {
    const { pages } = await extract(await makeDocx(), "docx");
    expect(pages[0]!.text).toContain("# Employee Handbook");
    expect(pages[0]!.text).toContain("Senior | 4,500");
  });

  it("parses quoted CSV cells", () => {
    expect(csvToTable('name,note\n"Smith, J","said ""hi"""\n')).toBe('name | note\nSmith, J | said "hi"');
  });
});

describe("chunking", () => {
  it("repeats the table header when a table spans chunks", () => {
    const rows = Array.from({ length: 120 }, (_, i) => `Item ${i} | ${i * 10} | ${i * 3} USD`);
    const chunks = chunkPages([{ page: 1, text: ["Price list", "Product | Units | Price", ...rows].join("\n") }]);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks.slice(1)) expect(c.content.startsWith("Product | Units | Price")).toBe(true);
  });

  it("tracks page ranges and section headings", () => {
    const para = "The tenant shall give written notice of termination to the landlord. ".repeat(12);
    const chunks = chunkPages([
      { page: 1, text: `1. Definitions\n\n${para}` },
      { page: 2, text: `7. Termination\n\n${para}` },
    ]);
    const term = chunks.find((c) => c.section === "7. Termination");
    expect(term?.pageStart).toBe(2);
    expect(chunks[0]!.section).toBe("1. Definitions");
  });
});
