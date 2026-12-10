"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, ask, type Citation, type Conversation, type Doc, type Message, type User } from "@/lib/api";
import { AssistantMessage } from "./Answer";
import { DocumentsPanel } from "./DocumentsPanel";
import { CitationView, ExtractedTextView } from "./SidePanel";
import { Button, Modal, Spinner } from "./ui";

type Panel = { kind: "documents" } | { kind: "citation"; citation: Citation } | { kind: "text"; doc: Doc };

export function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [panel, setPanel] = useState<Panel>({ kind: "documents" });
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ msg: string; kind: "info" | "error" } | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [deleteAccount, setDeleteAccount] = useState(false);
  const [showPanel, setShowPanel] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);

  const notify = useCallback((msg: string, kind: "info" | "error" = "info") => {
    setToast({ msg, kind });
    window.setTimeout(() => setToast((t) => (t?.msg === msg ? null : t)), 6000);
  }, []);

  const onAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) router.replace("/login");
      else notify((err as Error).message, "error");
    },
    [router, notify],
  );

  const loadDocs = useCallback(() => api<{ documents: Doc[] }>("/documents").then((r) => setDocs(r.documents)).catch(onAuthError), [onAuthError]);
  const loadConversations = useCallback(
    () => api<{ conversations: Conversation[] }>("/conversations").then((r) => setConversations(r.conversations)).catch(onAuthError),
    [onAuthError],
  );

  useEffect(() => {
    api<{ user: User }>("/auth/me")
      .then((r) => {
        setUser(r.user);
        loadDocs();
        loadConversations();
      })
      .catch(() => router.replace("/login"));
  }, [router, loadDocs, loadConversations]);

  // Poll while anything is being processed.
  const processing = docs.some((d) => d.pending && ["queued", "processing"].includes(d.pending.status));
  useEffect(() => {
    if (!processing) return;
    const t = window.setInterval(loadDocs, 2000);
    return () => window.clearInterval(t);
  }, [processing, loadDocs]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  async function openConversation(id: string) {
    if (busy) return;
    setActiveId(id);
    setPanel({ kind: "documents" });
    try {
      const r = await api<{ messages: Message[] }>(`/conversations/${id}`);
      setMessages(r.messages);
    } catch (err) {
      onAuthError(err);
    }
  }

  function newChat() {
    if (busy) return;
    setActiveId(null);
    setMessages([]);
  }

  async function removeConversation(id: string) {
    await api(`/conversations/${id}`, { method: "DELETE" }).catch(onAuthError);
    if (id === activeId) newChat();
    loadConversations();
  }

  async function send(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    setBusy(true);
    setInput("");
    try {
      let convId = activeId;
      if (!convId) {
        convId = (await api<{ conversation: Conversation }>("/conversations", { method: "POST" })).conversation.id;
        setActiveId(convId);
      }
      const tempId = `pending-${Date.now()}`;
      setMessages((m) => [
        ...m,
        { id: `${tempId}-q`, role: "user", content: q, status: "answered", notes: [], citations: [], createdAt: new Date().toISOString() },
        { id: tempId, role: "assistant", content: "", status: "answered", notes: [], citations: [], createdAt: "", pending: true, stage: "searching" },
      ]);
      const patch = (fn: (m: Message) => Message) => setMessages((ms) => ms.map((m) => (m.id === tempId ? fn(m) : m)));
      await ask(convId, q, selected.length ? selected : null, (e) => {
        if (e.type === "status") patch((m) => ({ ...m, stage: e.stage }));
        else if (e.type === "token") patch((m) => ({ ...m, content: m.content + e.text }));
        else if (e.type === "done") patch(() => e.message);
        else if (e.type === "error") patch((m) => ({ ...m, pending: false, status: "error", content: e.error }));
      });
      loadConversations();
    } catch (err) {
      setMessages((ms) => ms.filter((m) => !m.pending));
      onAuthError(err);
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/login");
  }

  if (!user) {
    return (
      <div className="flex h-full items-center justify-center text-slate-400">
        <Spinner className="h-5 w-5" />
      </div>
    );
  }

  const readyDocs = docs.filter((d) => d.current);
  const scopeLabel = selected.length
    ? `${selected.length} selected document${selected.length > 1 ? "s" : ""}`
    : `all ${readyDocs.length} document${readyDocs.length === 1 ? "" : "s"}`;
  const starter = readyDocs.flatMap((d) => d.current?.suggestedQuestions.slice(0, 1) ?? []).slice(0, 3);

  return (
    <div className="flex h-full">
      {/* Conversations */}
      <aside className="hidden w-60 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
        <div className="flex items-center gap-2 px-4 py-3">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white">D</div>
          <span className="font-semibold">DocChat</span>
        </div>
        <div className="px-3">
          <Button variant="secondary" className="w-full" onClick={newChat}>
            + New chat
          </Button>
        </div>
        <nav className="mt-3 flex-1 overflow-y-auto px-2">
          {conversations.map((c) => (
            <div
              key={c.id}
              className={`group flex items-center rounded-lg text-sm ${c.id === activeId ? "bg-slate-100 font-medium" : "hover:bg-slate-50"}`}
            >
              <button className="min-w-0 flex-1 truncate px-2 py-1.5 text-left" onClick={() => openConversation(c.id)} title={c.title}>
                {c.title}
              </button>
              <button
                className="hidden px-2 text-slate-400 hover:text-red-600 group-hover:block"
                onClick={() => removeConversation(c.id)}
                title="Delete chat"
                aria-label="Delete chat"
              >
                ×
              </button>
            </div>
          ))}
        </nav>
        <div className="relative border-t border-slate-200 p-3">
          <button className="w-full truncate rounded-lg px-2 py-1.5 text-left text-sm text-slate-600 hover:bg-slate-50" onClick={() => setAccountOpen((o) => !o)}>
            {user.email}
          </button>
          {accountOpen && (
            <div className="absolute bottom-14 left-3 right-3 rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
              <button className="w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-50" onClick={logout}>
                Sign out
              </button>
              <button
                className="w-full rounded-lg px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50"
                onClick={() => {
                  setAccountOpen(false);
                  setDeleteAccount(true);
                }}
              >
                Delete account & all data
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Chat */}
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-2 lg:hidden">
          <button className="text-sm text-slate-600 md:invisible" onClick={newChat}>
            + New chat
          </button>
          <Button onClick={() => setShowPanel(true)}>Documents ({docs.length})</Button>
        </div>
        <div ref={scroller} className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-4 py-8">
            {messages.length === 0 && (
              <div className="mt-16 text-center">
                <h1 className="text-2xl font-semibold tracking-tight">Ask your documents</h1>
                <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">
                  Answers come only from your files, with a numbered source for every claim. If the answer isn&apos;t in them, you&apos;ll
                  be told so.
                </p>
                {readyDocs.length === 0 && (
                  <p className="mt-6 text-sm text-indigo-600">Start by uploading a document on the right →</p>
                )}
                {starter.length > 0 && (
                  <div className="mt-6 flex flex-col items-center gap-2">
                    {starter.map((q) => (
                      <button key={q} onClick={() => send(q)} className="rounded-xl bg-white px-4 py-2 text-sm text-slate-700 ring-1 ring-slate-200 hover:ring-indigo-300">
                        {q}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="space-y-6">
              {messages.map((m) =>
                m.role === "user" ? (
                  <div key={m.id} className="flex justify-end">
                    <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-indigo-600 px-4 py-2 text-[15px] text-white">{m.content}</div>
                  </div>
                ) : (
                  <div key={m.id} className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
                    <AssistantMessage msg={m} onCite={(citation) => setPanel({ kind: "citation", citation })} />
                  </div>
                ),
              )}
            </div>
          </div>
        </div>
        <div className="border-t border-slate-200 bg-white">
          <form
            className="mx-auto max-w-3xl px-4 py-3"
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
          >
            <div className="flex items-end gap-2 rounded-2xl border border-slate-300 bg-white p-2 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-100">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send(input);
                  }
                }}
                rows={1}
                maxLength={2000}
                placeholder={readyDocs.length ? "Ask a question about your documents…" : "Upload a document to start"}
                className="max-h-40 min-h-[40px] flex-1 resize-none bg-transparent px-2 py-2 text-[15px] outline-none"
              />
              <Button variant="primary" disabled={busy || !input.trim()} className="h-10">
                {busy ? <Spinner /> : "Ask"}
              </Button>
            </div>
            <p className="mt-1.5 px-1 text-xs text-slate-400">Searching {scopeLabel}. Always check important answers against the source.</p>
          </form>
        </div>
      </main>

      {/* Documents / sources */}
      <aside
        className={`${
          showPanel ? "fixed inset-y-0 right-0 z-40 block w-full max-w-[380px] shadow-2xl" : "hidden"
        } shrink-0 border-l border-slate-200 bg-slate-50 lg:static lg:block lg:w-[380px] lg:shadow-none`}
      >
        {showPanel && (
          <button className="absolute right-3 top-2.5 z-10 text-slate-500 lg:hidden" onClick={() => setShowPanel(false)} aria-label="Close">
            ✕
          </button>
        )}
        {panel.kind === "documents" && (
          <DocumentsPanel
            docs={docs}
            selected={selected}
            onSelectedChange={setSelected}
            onChanged={() => {
              loadDocs();
              if (activeId) openConversation(activeId);
            }}
            onAsk={send}
            onViewText={(doc) => setPanel({ kind: "text", doc })}
            notify={notify}
          />
        )}
        {panel.kind === "citation" && (
          <CitationView
            citation={panel.citation}
            doc={docs.find((d) => d.id === panel.citation.documentId)}
            onClose={() => setPanel({ kind: "documents" })}
          />
        )}
        {panel.kind === "text" && <ExtractedTextView doc={panel.doc} onClose={() => setPanel({ kind: "documents" })} />}
      </aside>

      {toast && (
        <div
          className={`fixed bottom-6 left-1/2 z-50 max-w-md -translate-x-1/2 rounded-xl px-4 py-2.5 text-sm shadow-lg ${
            toast.kind === "error" ? "bg-red-600 text-white" : "bg-slate-900 text-white"
          }`}
        >
          {toast.msg}
        </div>
      )}

      {deleteAccount && <DeleteAccountModal onClose={() => setDeleteAccount(false)} onDeleted={() => router.replace("/signup")} />}
    </div>
  );
}

function DeleteAccountModal({ onClose, onDeleted }: { onClose: () => void; onDeleted: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title="Delete your account?" onClose={onClose}>
      <p>All your documents, their indexes and your chats will be permanently deleted.</p>
      <input
        type="password"
        placeholder="Confirm with your password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        className="mt-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-red-500"
      />
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="danger"
          disabled={!password}
          onClick={async () => {
            try {
              await api("/auth/account", { method: "DELETE", body: JSON.stringify({ password }) });
              onDeleted();
            } catch (err) {
              setError((err as Error).message);
            }
          }}
        >
          Delete everything
        </Button>
      </div>
    </Modal>
  );
}
