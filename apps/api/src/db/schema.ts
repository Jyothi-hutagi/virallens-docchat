import { config } from "../config.js";

// Idempotent schema. Every user-owned row carries user_id so that every query can be scoped
// by owner without relying on a join being written correctly.
export const schemaSql = () => `
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title              text NOT NULL,
  current_version_id uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS documents_user_idx ON documents(user_id);

CREATE TABLE IF NOT EXISTS document_versions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id         uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version             int  NOT NULL,
  filename            text NOT NULL,
  mime_type           text NOT NULL,
  size_bytes          int  NOT NULL,
  sha256              text NOT NULL,
  storage_path        text,
  status              text NOT NULL DEFAULT 'queued'
                      CHECK (status IN ('queued','processing','ready','failed','superseded')),
  error               text,
  page_count          int,
  chunk_count         int,
  summary             text,
  suggested_questions jsonb,
  warnings            jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  ready_at            timestamptz,
  UNIQUE (document_id, version)
);
CREATE INDEX IF NOT EXISTS versions_user_idx ON document_versions(user_id);

CREATE TABLE IF NOT EXISTS chunks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id  uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  ordinal     int  NOT NULL,
  page_start  int,
  page_end    int,
  section     text,
  content     text NOT NULL,
  embedding   vector(${config.EMBEDDING_DIMENSIONS}) NOT NULL,
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(section,'') || ' ' || content)) STORED
);
CREATE INDEX IF NOT EXISTS chunks_user_version_idx ON chunks(user_id, version_id);
CREATE INDEX IF NOT EXISTS chunks_tsv_idx ON chunks USING gin(tsv);
-- No ANN (HNSW) index on purpose: with a shared index, the per-user filter is applied after the
-- approximate search and can silently drop a small user's chunks. Exact scan over one user's chunks
-- (via chunks_user_version_idx) is correct and fast at per-user corpus sizes.

CREATE TABLE IF NOT EXISTS conversations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        text NOT NULL DEFAULT 'New chat',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversations_user_idx ON conversations(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user','assistant')),
  content         text NOT NULL,
  status          text NOT NULL DEFAULT 'answered'
                  CHECK (status IN ('answered','not_found','unverified','redacted','error')),
  scope           jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_conv_idx ON messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS citations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id  uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id  uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  label       int  NOT NULL,
  page_start  int,
  page_end    int,
  snippet     text NOT NULL
);
CREATE INDEX IF NOT EXISTS citations_message_idx ON citations(message_id);
CREATE INDEX IF NOT EXISTS citations_document_idx ON citations(document_id);
`;
