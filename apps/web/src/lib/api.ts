export type User = { id: string; email: string };

export type VersionStatus = "queued" | "processing" | "ready" | "failed" | "superseded";

export type DocVersion = {
  id: string;
  version: number;
  filename: string;
  sizeBytes: number;
  status: VersionStatus;
  error: string | null;
  pageCount: number | null;
  chunkCount: number | null;
  summary: string | null;
  suggestedQuestions: string[];
  warnings: string[];
  createdAt: string;
  readyAt: string | null;
};

export type Doc = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  current: DocVersion | null;
  pending: DocVersion | null;
  versions: DocVersion[];
};

export type Citation = {
  label: number;
  documentId: string;
  versionId: string;
  title: string;
  version: number;
  isCurrent?: boolean;
  pageStart: number | null;
  pageEnd: number | null;
  snippet: string;
};

export type MessageStatus = "answered" | "not_found" | "unverified" | "redacted" | "error";

export type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus;
  notes: string[];
  citations: Citation[];
  createdAt: string;
  pending?: boolean;
  stage?: string;
};

export type Conversation = { id: string; title: string; createdAt: string; updatedAt: string };

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: any = {},
  ) {
    super(message);
  }
}

export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData;
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: "same-origin",
    headers: isForm || !init.body ? init.headers : { "Content-Type": "application/json", ...init.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? `Request failed (${res.status})`, body);
  return body as T;
}

export type AskEvent =
  | { type: "status"; stage: "searching" | "answering"; query?: string }
  | { type: "token"; text: string }
  | { type: "done"; message: Message }
  | { type: "error"; error: string };

/** POST a question and consume the Server-Sent Events stream. */
export async function ask(
  conversationId: string,
  question: string,
  documentIds: string[] | null,
  onEvent: (e: AskEvent) => void,
) {
  const res = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, documentIds }),
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? "Request failed");
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      if (frame.startsWith("data: ")) onEvent(JSON.parse(frame.slice(6)));
    }
  }
}

export const pageLabel = (start: number | null, end: number | null) =>
  start ? (end && end !== start ? `pp. ${start}–${end}` : `p. ${start}`) : null;
