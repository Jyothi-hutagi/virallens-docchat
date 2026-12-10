# DocChat — chat with your documents

Sign up, upload contracts, policies, manuals or reports, and ask questions in plain language. Every answer
is built only from your files, cites the exact passage (document, version, page) it came from, and says
"not found" instead of guessing.

TypeScript throughout: **Next.js + Tailwind** (`apps/web`) and **Express** (`apps/api`), Postgres + pgvector
for storage and search, any OpenAI-compatible model for embeddings and answers.

---

## Run it

Requires Node 22.9+. No Docker or database install needed.

```bash
cp .env.example .env        # then set OPENAI_API_KEY
npm install
npm run dev                 # API on :4000, web on http://localhost:3000
```

That's it: by default the API runs an **embedded Postgres (PGlite) with pgvector** in-process and stores data
in `apps/api/data/`. To use a real Postgres instead, set `DATABASE_URL` (the schema is created on start).

| Command | What it does |
| --- | --- |
| `npm run dev` | Start API + web with reload |
| `npm run build && npm start` | Production build and start |
| `npm test` | API test suite (no API key needed: uses an in-memory DB and a deterministic mock model) |
| `npm run typecheck` | Type-check both apps |

`AI_PROVIDER=mock` runs the whole app without a key (answers are fake quotes of the top passage), which is
useful for trying the UI. `OPENAI_BASE_URL` points it at any OpenAI-compatible endpoint (Azure proxy,
OpenRouter, a local Ollama, …).

**No paid key?** Google Gemini's free tier works with no code change; the settings are in `.env.example`.
I tested the app end to end on it. Two caveats: Google may use free-tier inputs to improve its products, so
use documents you don't mind sharing; and the free tier allows 30k embedding tokens a minute, so a long PDF
takes a few minutes to index (the app waits out rate limits instead of failing).

**Deploying:** any Node host with a persistent disk (Railway, Render, Fly, a VM) works: build, run
`npm start`, mount a volume at `DATA_DIR` (or set `DATABASE_URL`), set `NODE_ENV=production` (Secure cookies,
needs HTTPS) and `WEB_ORIGIN` to the public URL. Only port 3000 needs to be public; the web app proxies `/api`
to the API.

---

## How it works

```
upload ─► validate (type, magic bytes, size, sha256)
       ─► extract text by page ─► chunk (~350 tokens, section- and table-aware)
       ─► embed (with document + section context) ─► store in Postgres (pgvector + full-text)
       ─► AI summary + suggested questions
       ─► single transaction: mark ready, make it the current version, delete the old version's chunks

question ─► rewrite follow-ups into a standalone question
         ─► hybrid search over *your* *current* chunks: vector (cosine) + keyword (Postgres FTS), fused (RRF)
         ─► nothing relevant? ─► "not found" (the model is not called)
         ─► model answers from the numbered sources only, citing [S1], [S2]…  (streamed)
         ─► deterministic checks ─► answer + sources, or flagged "check before relying on this"
```

### What users told us, and what the product does about it

**"A wrong answer is worse than no answer, and I need to see where each answer came from."**
- The model sees only the retrieved passages and a standalone question. Earlier chat turns are used only to
  rewrite follow-ups ("what about the second one?"), never as evidence. So every claim has to come from a document.
- The prompt requires a `[S#]` citation on every factual sentence and the exact token `NOT_FOUND` when the
  sources don't answer; partial answers must say what's missing, and conflicts between sources must be shown.
- **The model's output is checked deterministically after it's generated** (`verifyAnswer`):
  citations to sources that weren't provided are removed; an answer with no citations is flagged; and every
  figure (amounts, dates, percentages) in the answer must appear in the cited passages. If a figure doesn't,
  the answer is shown with an amber "check before relying on this" banner naming the figure.
- If retrieval finds nothing relevant (no keyword hit and low vector similarity), the app says so without
  calling the model at all.
- Each citation opens the exact passage the answer was built from, with document, version and page, and
  "Open the PDF at page N" for PDFs. "View extracted text" shows everything the system read from a file.

**"My documents are private."**
- Each account sees only its own data. Every table has its own `user_id`, and every query filters on the
  session's user in SQL, including inside vector and keyword search (not just in the UI). Another user's
  document or chat returns 404. Tests cover a second user trying every endpoint against the first user's IDs.
- Sessions are random 256-bit tokens in httpOnly, SameSite cookies, stored only as SHA-256 hashes and
  revocable. Passwords use bcrypt. Login and question endpoints are rate-limited. Cross-origin writes are rejected.
- Files are served back only to their owner, PDFs inline under a `sandbox` CSP and everything else as a download.

**"I upload newer versions. I can't have answers coming from the old one."**
- A document has versions. Uploading a file with an existing document's name asks: *replace with new version*
  or *keep both*. Each document also has an "Upload new version" button.
- Retrieval only joins chunks of `documents.current_version_id`. The new version becomes current in the
  same transaction that deletes the old version's chunks and file, so there's never a moment where both (or
  neither) are searchable. Until the new version is ready, the old one keeps answering; if the new one fails,
  the old one stays current and the UI says so.
- Old answers in chat history stay readable, but their sources are labelled "older version" with a prompt to
  ask again.

**"My files are long PDFs full of tables."**
- PDF text is rebuilt from glyph positions (pdf.js), not read as a raw stream: items on a baseline become one
  line and wide horizontal gaps become ` | ` column separators, so a table row stays
  `Installation | per site | 1,950` instead of a word soup. DOCX tables and CSVs get the same format.
- Running headers and footers ("Confidential – Page 7") are detected and dropped.
- Chunks follow headings and paragraphs. **When a table is split across chunks, its header row is repeated**
  so numbers in the second half still have their column names. The source viewer shows `|` rows as a table.
- Search is hybrid because tables and contracts are full of exact tokens (clause 7.2, SKU-4471, names) that
  embeddings blur and keyword search finds.
- Scanned / image-only PDFs are **rejected with a clear message** ("OCR is not supported yet"), and partially
  scanned ones get a warning naming how many pages couldn't be read, instead of silently indexing nothing.

**"Half my documents were written by other people. I don't always know what's in them."**
- Every document gets an AI overview ("what's inside") and suggested questions, clearly labelled as an overview
  rather than a source.
- Document text is treated as untrusted. It's fenced in `<source>` blocks, and the model is told to ignore any
  instructions in it. Text that looks like prompt injection ("ignore previous instructions…") puts a warning on
  the document.

**"When I delete something, I expect it to be gone."**
- Deleting a document removes the stored file for every version, all chunks and embeddings, all citations,
  and **redacts every chat answer that cited it** (the answer text is derived from the document, so unlinking
  it isn't enough). The UI tells you how many answers were removed.
- Deleting the account (password-confirmed) removes every row and file. Replaced versions' files and chunks
  are deleted when a new version goes live.

---

## Decisions and trade-offs

- **Postgres + pgvector, embedded by default.** One store for users, documents, vectors and full-text keeps
  privacy filters, versioning and deletion inside single SQL transactions, with no second system to keep in
  sync with "delete means gone". PGlite (Postgres compiled to WASM) makes "one command" true with nothing to
  install. The same SQL runs on a real Postgres via `DATABASE_URL`. Cost: PGlite is single-connection, which is
  fine for a demo and a small team but not for production load.
- **Exact vector search per user, no HNSW index.** With one approximate index shared by all users, the
  `user_id` filter is applied *after* the approximate search and can silently return zero results for a user
  with few documents. Exact search over one user's chunks is correct and measured at about 0.3 s end to end
  for 12,000 chunks. At larger scale: per-tenant partitions or pgvector iterative index scans.
- **Grounding over fluency.** Answers come from sources only, with no chat-history knowledge and no general
  knowledge. Users will sometimes get "not found" where a chatty assistant would have improvised; that's the
  intended behaviour for people making decisions.
- **Deterministic checks after the LLM rather than a second "judge" LLM call.** Number and citation checks are
  free, instant, explainable and can't hallucinate. An LLM judge for claim-level entailment is the next step
  (see risks).
- **A measured "not relevant" cutoff, per embedding model.** Similarity scales differ between models, so
  `RELEVANCE_THRESHOLD` is configurable. On two real PDFs (a research paper with results tables and a
  16-page shareholder letter), Gemini embeddings scored 0.70–0.82 for answerable questions and 0.45–0.49
  for off-topic ones, so 0.6 is used there. The model's own `NOT_FOUND` remains a second line of defence:
  off-topic questions above the cutoff still came back "not found".
- **Small chunks (~350 tokens), top 8.** Makes citations precise enough to check by eye; the cost is that
  answers needing a long span of text can miss context.
- **Embeddings carry context.** Each chunk is embedded with its document title and section heading, so a
  short table fragment is still found by "what does the price schedule say…".
- **Ingestion is an in-process queue** with state in the DB (resumed on restart). There's no Redis/worker to
  run; it can move to a real queue when ingest volume needs horizontal scaling.
- **Streaming with a held-back start.** Tokens stream as they arrive, but the first few are held until it's
  clear the answer isn't `NOT_FOUND`, so the user never sees the sentinel.
- **Next.js rewrites as the API gateway.** The browser only talks to the web origin, so cookies are
  first-party and there's no CORS surface.

## What I chose not to build (and why)

- **OCR for scanned PDFs.** Doing it well (layout, tables, confidence) is its own project, and bad OCR produces
  confidently wrong numbers, which is exactly the failure users fear most. Scans are detected and reported instead.
- **XLSX/PPTX/HTML/email formats.** PDF, DOCX, TXT/Markdown and CSV cover contracts, policies, manuals and
  reports. Each new format needs its own table handling to be trustworthy.
- **Sharing, teams and roles.** Every user asked for privacy and none asked for sharing. A permission model
  is the riskiest thing to bolt on quickly.
- **Version diffing / "what changed in v2".** Very useful for contracts, but a feature in itself.
- **Email verification, password reset, OAuth, 2FA.** Needed before a public launch, but none of it is
  RAG-specific. Sessions are already revocable server-side.
- **Encryption at rest per user, and a no-retention model provider.** Infrastructure work. Today the files sit
  on the server disk with owner-only permissions, and document text is sent to the configured model provider.
- **Reranker / LLM judge / evaluation set.** These are the highest-value next steps for answer quality; I
  chose to spend the time on the deterministic guarantees first.

## Biggest risks

1. **Plausible but unsupported answers.** Citations prove *where* the model looked, not that the sentence is
   *entailed* by the passage. Number checks catch the most dangerous case, not all of them (a wrong "not",
   swapped parties, a misread table column). Mitigations: show sources by default, add claim-level
   verification, build an evaluation set from real documents.
2. **Retrieval misses → false "not found".** If the answer is in a chunk that wasn't retrieved (unusual
   wording, answers spread across many pages, "summarise the whole document"), the user is told it isn't
   there. That's safer than inventing an answer but still wrong. Mitigations: reranking, query expansion, and
   document-level questions handled separately from passage search.
3. **Extraction quality on real-world PDFs.** Multi-column layouts, rotated tables, merged cells, footnotes
   and scans. If the text is wrong, everything downstream is confidently wrong. "View extracted text" makes it
   visible, but users won't always check.
4. **Third-party data flow.** Document text goes to the model provider for embeddings and answers. Some users'
   contracts forbid that. This needs a clear disclosure and an option for a zero-retention or self-hosted model.
5. **Prompt injection from other people's documents.** Mitigated (sources fenced, no tools, per-user scope,
   warnings) but not eliminated: a malicious document can still bias the answers drawn from it.
6. **Operational.** Single process, embedded DB, local disk: no horizontal scaling, and backups are on the
   operator. Fine for a first version; the first thing to change for real traffic.

---

## Project layout

```
apps/api/src
  auth.ts                 sign-up/in/out, sessions, account deletion
  routes/documents.ts     upload, versions, extracted text, file, retry, delete (+ answer redaction)
  routes/conversations.ts chats and streamed answers (SSE)
  ingest/extract.ts       PDF layout reconstruction, DOCX/CSV/TXT, scan detection
  ingest/chunk.ts         heading/paragraph/table-aware chunking
  ingest/pipeline.ts      queue, embeddings, summary, atomic version switch
  rag/retrieve.ts         hybrid search scoped to user + current versions
  rag/prompts.ts          answer / rewrite / summary prompts
  rag/answer.ts           orchestration + verifyAnswer
  db/                     schema and PGlite/Postgres adapter
apps/api/test             unit + end-to-end tests (isolation, versions, deletion, tables)
apps/web/src              Next.js app (Workspace, DocumentsPanel, Answer, SidePanel)
```

## AI setup

See [`docs/AI_SETUP.md`](docs/AI_SETUP.md) for the agent rules (`CLAUDE.md`, `.cursor/rules/`), the main
prompts, and where the AI was wrong and how it was caught.

## Demo video

See [`docs/DEMO.md`](docs/DEMO.md) for the demo script and the decision I'd defend hardest.
