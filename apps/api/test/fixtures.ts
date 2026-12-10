import { Document, Packer, Paragraph, Table, TableCell, TableRow, HeadingLevel } from "docx";
import { PDFDocument, StandardFonts } from "pdf-lib";

/**
 * Build a real PDF. Each page is a list of lines; a line containing tabs is laid out as table
 * cells at fixed column positions, like a real tabular PDF (no separators in the text layer).
 */
export async function makePdf(pages: string[][], opts: { footer?: string } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const cols = [60, 250, 380, 480];
  pages.forEach((lines, pi) => {
    const page = pdf.addPage([595, 842]);
    let y = 780;
    for (const line of lines) {
      if (line === "") {
        y -= 14;
        continue;
      }
      line.split("\t").forEach((cell, ci) => page.drawText(cell, { x: cols[ci] ?? 60, y, size: 10, font }));
      y -= 16;
    }
    if (opts.footer) page.drawText(`${opts.footer} - Page ${pi + 1}`, { x: 60, y: 30, size: 8, font });
  });
  return Buffer.from(await pdf.save());
}

export async function makeImageOnlyPdf() {
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]);
  return Buffer.from(await pdf.save());
}

export async function makeDocx() {
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: "Employee Handbook", heading: HeadingLevel.HEADING_1 }),
          new Paragraph("Staff are entitled to twenty five days of annual leave each calendar year."),
          new Table({
            rows: [
              new TableRow({ children: ["Grade", "Allowance"].map((t) => new TableCell({ children: [new Paragraph(t)] })) }),
              new TableRow({ children: ["Senior", "4,500"].map((t) => new TableCell({ children: [new Paragraph(t)] })) }),
            ],
          }),
        ],
      },
    ],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}
