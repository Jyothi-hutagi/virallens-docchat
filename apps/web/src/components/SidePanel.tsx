"use client";

import { useEffect, useState } from "react";
import { api, pageLabel, type Citation, type Doc } from "@/lib/api";
import { Spinner } from "./ui";

/** Table rows ("a | b | c") render as a table so extracted tables are easy to check. */
function SourceText({ text }: { text: string }) {
  const blocks: { table: boolean; lines: string[] }[] = [];
  for (const line of text.split("\n")) {
    const table = line.includes(" | ");
    const last = blocks[blocks.length - 1];
    if (last && last.table === table) last.lines.push(line);
    else blocks.push({ table, lines: [line] });
  }
  return (
    <div className="space-y-2 text-sm leading-relaxed text-slate-700">
      {blocks.map((b, i) =>
        b.table ? (
          <div key={i} className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <tbody>
                {b.lines.map((l, j) => (
                  <tr key={j} className={j === 0 ? "bg-slate-50 font-medium" : ""}>
                    {l.split(" | ").map((cell, k) => (
                      <td key={k} className="border border-slate-200 px-2 py-1 align-top">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p key={i} className="whitespace-pre-wrap">
            {b.lines.join("\n").trim()}
          </p>
        ),
      )}
    </div>
  );
}

export function CitationView({ citation, doc, onClose }: { citation: Citation; doc?: Doc; onClose: () => void }) {
  const pages = pageLabel(citation.pageStart, citation.pageEnd);
  const isCurrent = citation.isCurrent !== false && doc?.current?.id === citation.versionId;
  const isPdf = doc?.current?.filename.toLowerCase().endsWith(".pdf");
  return (
    <div className="flex h-full flex-col">
      <PanelHeader title={`Source ${citation.label}`} onClose={onClose} />
      <div className="flex-1 overflow-y-auto p-4">
        <div className="text-sm font-semibold">{citation.title}</div>
        <div className="mt-0.5 text-xs text-slate-500">
          Version {citation.version}
          {pages ? ` · ${pages}` : ""}
        </div>
        {!doc && <Banner>This document has been deleted.</Banner>}
        {doc && !isCurrent && (
          <Banner>
            This passage comes from v{citation.version}, which has since been replaced by v{doc.current?.version}. Ask again to get
            an answer from the current version.
          </Banner>
        )}
        <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
          <SourceText text={citation.snippet} />
        </div>
        <p className="mt-2 text-[11px] text-slate-400">The exact passage the answer was based on, as extracted from the file.</p>
        {doc && isCurrent && isPdf && (
          <a
            href={`/api/documents/${doc.id}/file#page=${citation.pageStart ?? 1}`}
            target="_blank"
            rel="noreferrer"
            className="mt-3 inline-flex rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Open the PDF{citation.pageStart ? ` at page ${citation.pageStart}` : ""} ↗
          </a>
        )}
      </div>
    </div>
  );
}

export function ExtractedTextView({ doc, onClose }: { doc: Doc; onClose: () => void }) {
  const [chunks, setChunks] = useState<{ ordinal: number; pageStart: number | null; pageEnd: number | null; section: string | null; content: string }[] | null>(null);
  useEffect(() => {
    api(`/documents/${doc.id}/text`).then((r) => setChunks(r.chunks));
  }, [doc.id]);
  return (
    <div className="flex h-full flex-col">
      <PanelHeader title={`Extracted text · ${doc.title}`} onClose={onClose} />
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        <p className="text-xs text-slate-500">
          This is what the assistant can read from v{doc.current?.version}. If something is missing or garbled here (for example a
          scanned page), questions about it can&apos;t be answered.
        </p>
        {!chunks && <Spinner />}
        {chunks?.map((c) => (
          <div key={c.ordinal} className="rounded-xl border border-slate-200 bg-white p-3">
            <div className="mb-2 text-[11px] font-medium text-slate-400">
              Passage {c.ordinal + 1}
              {pageLabel(c.pageStart, c.pageEnd) ? ` · ${pageLabel(c.pageStart, c.pageEnd)}` : ""}
              {c.section ? ` · ${c.section}` : ""}
            </div>
            <SourceText text={c.content} />
          </div>
        ))}
      </div>
    </div>
  );
}

function PanelHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
      <h2 className="truncate text-sm font-semibold">{title}</h2>
      <button onClick={onClose} className="rounded-lg px-2 py-1 text-xs text-slate-500 hover:bg-slate-100">
        ← Back to documents
      </button>
    </div>
  );
}

function Banner({ children }: { children: React.ReactNode }) {
  return <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">{children}</div>;
}
