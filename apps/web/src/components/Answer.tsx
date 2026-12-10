"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { pageLabel, type Citation, type Message } from "@/lib/api";
import { Spinner } from "./ui";

export function AssistantMessage({ msg, onCite }: { msg: Message; onCite: (c: Citation) => void }) {
  const byLabel = new Map(msg.citations.map((c) => [c.label, c]));

  if (msg.pending && !msg.content) {
    return (
      <div className="flex items-center gap-2 text-sm text-slate-500">
        <Spinner />
        {msg.stage === "answering" ? "Reading the relevant passages…" : "Searching your documents…"}
      </div>
    );
  }

  if (msg.status === "redacted") {
    return <p className="text-sm italic text-slate-400">{msg.content}</p>;
  }

  if (msg.status === "not_found") {
    return (
      <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
        <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Not found in your documents</div>
        {msg.content}
      </div>
    );
  }

  if (msg.status === "error") {
    return <div className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{msg.content}</div>;
  }

  // While streaming, citation markers render as plain chips; once done they link to sources.
  const md = msg.content.replace(/\[S(\d+)\]/g, (_, n) => ` [${n}](#cite-${n})`);

  return (
    <div>
      {msg.status === "unverified" && (
        <div className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <strong className="font-semibold">Check before relying on this.</strong> {msg.notes.join(" ")}
        </div>
      )}
      <div className="prose-answer text-[15px] text-slate-800">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            a: ({ href, children }) => {
              const m = href?.match(/^#cite-(\d+)$/);
              if (!m) return <span>{children}</span>;
              const c = byLabel.get(Number(m[1]));
              if (!c && !msg.pending) return null;
              return (
                <button
                  type="button"
                  onClick={() => c && onCite(c)}
                  className="mx-0.5 inline-flex h-[18px] min-w-[18px] -translate-y-px items-center justify-center rounded bg-indigo-100 px-1 align-middle text-[11px] font-semibold text-indigo-700 hover:bg-indigo-600 hover:text-white"
                  title={c ? `${c.title}${pageLabel(c.pageStart, c.pageEnd) ? ` · ${pageLabel(c.pageStart, c.pageEnd)}` : ""}` : undefined}
                >
                  {m[1]}
                </button>
              );
            },
          }}
        >
          {md}
        </ReactMarkdown>
      </div>
      {msg.citations.length > 0 && (
        <div className="mt-3 border-t border-slate-100 pt-2">
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Sources</div>
          <ul className="space-y-1">
            {msg.citations.map((c) => (
              <li key={c.label}>
                <button
                  onClick={() => onCite(c)}
                  className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left text-xs text-slate-600 hover:bg-slate-100"
                >
                  <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded bg-indigo-100 px-1 text-[11px] font-semibold text-indigo-700">
                    {c.label}
                  </span>
                  <span className="truncate font-medium text-slate-700">{c.title}</span>
                  {pageLabel(c.pageStart, c.pageEnd) && <span className="shrink-0">{pageLabel(c.pageStart, c.pageEnd)}</span>}
                  <span className="shrink-0 text-slate-400">v{c.version}</span>
                  {c.isCurrent === false && (
                    <span className="shrink-0 rounded bg-amber-100 px-1.5 text-[10px] font-medium text-amber-800">older version</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
