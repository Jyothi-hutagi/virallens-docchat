"use client";

import { useRef, useState } from "react";
import { api, ApiError, type Doc } from "@/lib/api";
import { Button, formatBytes, formatDate, Modal, Spinner } from "./ui";

const ACCEPT = ".pdf,.docx,.txt,.md,.markdown,.csv";
const MAX_MB = 30;

type Props = {
  docs: Doc[];
  selected: string[];
  onSelectedChange: (ids: string[]) => void;
  onChanged: () => void;
  onAsk: (q: string) => void;
  onViewText: (doc: Doc) => void;
  notify: (msg: string, kind?: "info" | "error") => void;
};

type NameConflict = { file: File; documentId: string; title: string };

export function DocumentsPanel({ docs, selected, onSelectedChange, onChanged, onAsk, onViewText, notify }: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const [versionTarget, setVersionTarget] = useState<Doc | null>(null);
  const [uploading, setUploading] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [conflict, setConflict] = useState<NameConflict | null>(null);
  const [toDelete, setToDelete] = useState<Doc | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  async function upload(file: File, opts: { documentId?: string; force?: boolean } = {}) {
    if (file.size > MAX_MB * 1024 * 1024) {
      notify(`${file.name} is larger than ${MAX_MB} MB.`, "error");
      return false;
    }
    const form = new FormData();
    form.append("file", file);
    if (opts.documentId) form.append("documentId", opts.documentId);
    if (opts.force) form.append("force", "true");
    setUploading((u) => [...u, file.name]);
    try {
      await api("/documents", { method: "POST", body: form });
      onChanged();
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.body?.code === "SAME_NAME") {
        setConflict({ file, documentId: err.body.documentId, title: file.name });
      } else {
        notify(`${file.name}: ${(err as Error).message}`, "error");
      }
      return false;
    } finally {
      setUploading((u) => {
        const i = u.indexOf(file.name);
        return i < 0 ? u : [...u.slice(0, i), ...u.slice(i + 1)];
      });
    }
  }

  async function uploadMany(files: FileList | File[]) {
    for (const f of Array.from(files)) await upload(f);
  }

  async function remove(doc: Doc) {
    setToDelete(null);
    try {
      const res = await api<{ redactedAnswers: number }>(`/documents/${doc.id}`, { method: "DELETE" });
      onSelectedChange(selected.filter((id) => id !== doc.id));
      notify(
        `Deleted "${doc.title}"` +
          (res.redactedAnswers ? ` and removed ${res.redactedAnswers} answer${res.redactedAnswers > 1 ? "s" : ""} based on it.` : "."),
      );
      onChanged();
    } catch (err) {
      notify((err as Error).message, "error");
    }
  }

  async function retry(doc: Doc) {
    try {
      await api(`/documents/${doc.id}/retry`, { method: "POST" });
      onChanged();
    } catch (err) {
      notify((err as Error).message, "error");
    }
  }

  const toggle = (id: string) =>
    onSelectedChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-slate-200 px-4 py-3">
        <h2 className="text-sm font-semibold">Your documents</h2>
        <p className="text-xs text-slate-500">Only you can see these.</p>
      </div>

      <div className="p-4 pb-2">
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            uploadMany(e.dataTransfer.files);
          }}
          className={`flex w-full flex-col items-center rounded-xl border-2 border-dashed px-4 py-5 text-center transition ${
            dragging ? "border-indigo-500 bg-indigo-50" : "border-slate-300 hover:border-indigo-400 hover:bg-white"
          }`}
        >
          <span className="text-sm font-medium text-slate-700">Drop files or click to upload</span>
          <span className="mt-0.5 text-xs text-slate-500">PDF, DOCX, TXT, Markdown, CSV · up to 30 MB</span>
        </button>
        <input
          ref={fileInput}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) uploadMany(e.target.files);
            e.target.value = "";
          }}
        />
        <input
          ref={versionInput}
          type="file"
          accept={ACCEPT}
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f && versionTarget) upload(f, { documentId: versionTarget.id });
            e.target.value = "";
            setVersionTarget(null);
          }}
        />
        {uploading.map((name, i) => (
          <div key={name + i} className="mt-2 flex items-center gap-2 text-xs text-slate-600">
            <Spinner /> Uploading {name}…
          </div>
        ))}
      </div>

      {docs.length > 0 && (
        <div className="flex items-center justify-between px-4 pb-1 text-xs text-slate-500">
          <span>{selected.length ? `Asking ${selected.length} selected` : "Asking all documents"}</span>
          {selected.length > 0 && (
            <button className="text-indigo-600 hover:underline" onClick={() => onSelectedChange([])}>
              Use all
            </button>
          )}
        </div>
      )}

      <ul className="flex-1 space-y-2 overflow-y-auto px-4 pb-4">
        {docs.length === 0 && (
          <li className="rounded-xl bg-white p-4 text-sm text-slate-500 ring-1 ring-slate-200">
            No documents yet. Upload a contract, policy, manual or report to start asking questions.
          </li>
        )}
        {docs.map((doc) => {
          const cur = doc.current;
          const pending = doc.pending && (!cur || doc.pending.version > cur.version) ? doc.pending : null;
          const isOpen = expanded === doc.id;
          const isPdf = cur?.filename.toLowerCase().endsWith(".pdf");
          return (
            <li key={doc.id} className="rounded-xl bg-white ring-1 ring-slate-200">
              <div className="flex items-start gap-2 p-3">
                <input
                  type="checkbox"
                  className="mt-1 accent-indigo-600"
                  disabled={!cur}
                  checked={selected.includes(doc.id)}
                  onChange={() => toggle(doc.id)}
                  title="Limit questions to selected documents"
                />
                <button className="min-w-0 flex-1 text-left" onClick={() => setExpanded(isOpen ? null : doc.id)}>
                  <div className="truncate text-sm font-medium" title={doc.title}>
                    {doc.title}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                    {cur && (
                      <span>
                        v{cur.version}
                        {cur.pageCount ? ` · ${cur.pageCount} pages` : ""} · {formatBytes(cur.sizeBytes)}
                      </span>
                    )}
                    {pending && ["queued", "processing"].includes(pending.status) && (
                      <span className="inline-flex items-center gap-1 text-indigo-600">
                        <Spinner className="h-3 w-3" />
                        {cur ? `Indexing v${pending.version}…` : "Reading document…"}
                      </span>
                    )}
                    {pending?.status === "failed" && <span className="text-red-600">v{pending.version} failed</span>}
                  </div>
                </button>
                <span className="text-slate-400">{isOpen ? "▾" : "▸"}</span>
              </div>

              {pending?.status === "failed" && (
                <div className="mx-3 mb-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
                  {pending.error}
                  {cur && <div className="mt-1 text-red-600">Answers still use v{cur.version}.</div>}
                  <button className="mt-1 block font-medium underline" onClick={() => retry(doc)}>
                    Retry
                  </button>
                </div>
              )}
              {cur && cur.warnings.length > 0 && (
                <div className="mx-3 mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{cur.warnings.join(" ")}</div>
              )}

              {isOpen && (
                <div className="space-y-3 border-t border-slate-100 p-3 text-sm">
                  {cur?.summary ? (
                    <div>
                      <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">What&apos;s inside</div>
                      <p className="mt-1 text-slate-700">{cur.summary}</p>
                      <p className="mt-1 text-[11px] text-slate-400">AI-generated overview — not a source. Answers cite the document itself.</p>
                    </div>
                  ) : cur ? null : (
                    <p className="text-xs text-slate-500">Available once processing finishes.</p>
                  )}
                  {cur && cur.suggestedQuestions.length > 0 && (
                    <div>
                      <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">Try asking</div>
                      <div className="mt-1 flex flex-col items-start gap-1">
                        {cur.suggestedQuestions.map((q) => (
                          <button
                            key={q}
                            onClick={() => onAsk(q)}
                            className="rounded-lg bg-indigo-50 px-2 py-1 text-left text-xs text-indigo-700 hover:bg-indigo-100"
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">Versions</div>
                    <ul className="mt-1 space-y-0.5 text-xs text-slate-600">
                      {doc.versions.map((v) => (
                        <li key={v.id} className="flex justify-between gap-2">
                          <span className="truncate" title={v.filename}>
                            v{v.version} · {v.filename}
                          </span>
                          <span className="shrink-0 text-slate-400">
                            {v.id === cur?.id ? "in use" : v.status === "superseded" ? "replaced" : v.status} · {formatDate(v.createdAt)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-1 text-[11px] text-slate-400">Only the version in use is searched. Replaced versions are removed from the index.</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      onClick={() => {
                        setVersionTarget(doc);
                        versionInput.current?.click();
                      }}
                    >
                      Upload new version
                    </Button>
                    {cur && <Button onClick={() => onViewText(doc)}>View extracted text</Button>}
                    {cur && (
                      <a
                        href={`/api/documents/${doc.id}/file`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                      >
                        {isPdf ? "Open PDF" : "Download"}
                      </a>
                    )}
                    <Button variant="ghost" className="text-red-600 hover:bg-red-50" onClick={() => setToDelete(doc)}>
                      Delete
                    </Button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {conflict && (
        <Modal title="You already have this document" onClose={() => setConflict(null)}>
          <p>
            A document named <strong>{conflict.title}</strong> already exists. Is this a newer version of it?
          </p>
          <p className="mt-2 text-xs text-slate-500">
            A new version replaces the old one: answers will only come from the new file.
          </p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => setConflict(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                const c = conflict;
                setConflict(null);
                upload(c.file, { force: true });
              }}
            >
              Keep both
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const c = conflict;
                setConflict(null);
                upload(c.file, { documentId: c.documentId });
              }}
            >
              Replace with new version
            </Button>
          </div>
        </Modal>
      )}

      {toDelete && (
        <Modal title={`Delete "${toDelete.title}"?`} onClose={() => setToDelete(null)}>
          <p>This permanently removes:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>the file and all its versions</li>
            <li>its search index</li>
            <li>any chat answers that cited it</li>
          </ul>
          <p className="mt-2">This can&apos;t be undone.</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setToDelete(null)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => remove(toDelete)}>
              Delete permanently
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
