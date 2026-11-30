CREATE TABLE IF NOT EXISTS documents (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file_id UUID,
  title TEXT NOT NULL,
  content_json JSONB NOT NULL,
  citation_style_id TEXT NOT NULL DEFAULT 'apa-7',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  word_count INTEGER NOT NULL DEFAULT 0 CHECK (word_count >= 0),
  created_by UUID NOT NULL REFERENCES users(id),
  updated_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_documents_project_id_id UNIQUE (project_id, id),
  CONSTRAINT fk_documents_file
    FOREIGN KEY (project_id, file_id)
    REFERENCES project_files (project_id, id)
    ON DELETE SET NULL (file_id)
);

CREATE INDEX IF NOT EXISTS idx_documents_project_updated
  ON documents (project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS document_snapshots (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  document_id UUID NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  label TEXT,
  trigger TEXT NOT NULL CHECK (trigger IN ('auto', 'manual', 'pre_restore', 'pre_import')),
  content_json JSONB NOT NULL,
  citation_style_id TEXT NOT NULL,
  word_count INTEGER NOT NULL DEFAULT 0 CHECK (word_count >= 0),
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_document_snapshots_document
    FOREIGN KEY (project_id, document_id)
    REFERENCES documents (project_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_document_snapshots_project_doc_created
  ON document_snapshots (project_id, document_id, created_at DESC);

CREATE TABLE IF NOT EXISTS document_comments (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  document_id UUID NOT NULL,
  author_id UUID NOT NULL REFERENCES users(id),
  anchor_from INTEGER NOT NULL CHECK (anchor_from >= 0),
  anchor_to INTEGER NOT NULL CHECK (anchor_to >= anchor_from),
  quoted_text TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolved_by UUID REFERENCES users(id),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_document_comments_project_doc_id UNIQUE (project_id, document_id, id),
  CONSTRAINT fk_document_comments_document
    FOREIGN KEY (project_id, document_id)
    REFERENCES documents (project_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_document_comments_project_doc_status
  ON document_comments (project_id, document_id, status, created_at ASC);

CREATE TABLE IF NOT EXISTS document_comment_replies (
  id UUID PRIMARY KEY,
  comment_id UUID NOT NULL REFERENCES document_comments(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_document_comment_replies_comment_created
  ON document_comment_replies (comment_id, created_at ASC);

CREATE TABLE IF NOT EXISTS document_citations (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  document_id UUID NOT NULL,
  reference_id UUID NOT NULL,
  cite_key TEXT NOT NULL,
  first_appearance_order INTEGER NOT NULL CHECK (first_appearance_order >= 1),
  occurrence_count INTEGER NOT NULL CHECK (occurrence_count >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_document_citations_doc_ref UNIQUE (document_id, reference_id),
  CONSTRAINT fk_document_citations_document
    FOREIGN KEY (project_id, document_id)
    REFERENCES documents (project_id, id)
    ON DELETE CASCADE,
  CONSTRAINT fk_document_citations_reference
    FOREIGN KEY (project_id, reference_id)
    REFERENCES project_references (project_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_document_citations_project_doc_order
  ON document_citations (project_id, document_id, first_appearance_order ASC);
