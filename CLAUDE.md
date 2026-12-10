# DocChat — instructions for AI coding agents

Chat-with-your-documents app. TypeScript everywhere: `apps/api` (Express 5) and `apps/web` (Next.js + Tailwind).
Read `README.md` for the architecture before changing anything non-trivial.

## Product rules (these override convenience)

1. **A wrong answer is worse than no answer.** Never loosen grounding to make answers "nicer":
   - The answer prompt receives only retrieved sources + a standalone question — never earlier chat turns.
   - Every claim cites `[S#]`; `verifyAnswer` strips unknown citations and flags uncited answers and numbers
     that don't appear in the cited sources. Don't remove these checks; add tests if you change them.
   - If nothing relevant is retrieved, don't call the model — return "not found".
2. **Privacy is enforced in SQL, not in the UI.** Every query on user data filters by `user_id` from the session.
   Every user-owned table has its own `user_id` column for this reason. A resource owned by someone else is a 404.
3. **Only the current version is searchable.** Retrieval joins `documents.current_version_id = chunks.version_id`.
   A new version becomes current atomically, in one transaction that also deletes the old version's chunks.
4. **Delete means gone.** Deleting a document removes its file, all versions, chunks, citations, and redacts any
   chat answer that cited it. Account deletion cascades everything. New tables must cascade or be cleaned up too.
5. **Document text is untrusted input.** It can contain prompt injection. Keep it inside `<source>` blocks and
   never let it influence tools, system prompts or other users.

## Engineering conventions

- Raw SQL through `db.query(sql, params)` — always parameterised, never string-interpolate user input.
- Works on both embedded PGlite and real Postgres: stick to SQL both support (Postgres 16+ with pgvector).
- Zod for request validation; return `{ error: string }` with a sensible status; user-facing messages in plain English.
- Keep the web app a thin client of the API (`/api/*` is proxied by Next rewrites, cookies are same-origin).
- Tests: `npm test` (vitest + supertest, in-memory PGlite, `AI_PROVIDER=mock`). Any change to auth, retrieval,
  versioning or deletion needs a test in `apps/api/test/api.test.ts`. Run tests and `npm run typecheck` before committing.
- Libraries move fast (Next 16, pdf.js 6, PGlite 0.6, TypeScript 7): check the installed version's types/docs
  in `node_modules` instead of relying on memory.
- Verify end to end at the boundary users hit: through the web origin (`localhost:3000/api/...`, i.e. the Next
  proxy), with realistic inputs (large files, multi-page PDFs with tables), not only against the API directly.
- Comments explain constraints the code can't show, not what the next line does.
