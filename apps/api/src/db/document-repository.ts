import {
  AcademicDocumentSchema,
  DocumentCitationLinkSchema,
  DocumentCommentReplySchema,
  DocumentCommentSchema,
  DocumentSnapshotSchema,
  type AcademicDocument,
  type DocumentCitationLink,
  type DocumentComment,
  type DocumentCommentReply,
  type DocumentSnapshot,
} from '@sunrise/shared';
import type { DocumentRepository, DocumentUpdatePayload } from '../services/document-service.js';
import type { DocumentCitationRepository } from '../services/mention-autocomplete-service.js';
import { withTransaction, type TransactionClient, type TransactionPool } from './transaction.js';

interface QueryExecutor {
  readonly query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{
    readonly rows: ReadonlyArray<Readonly<Record<string, unknown>>>;
    readonly rowCount?: number | null;
  }>;
}

const SELECT_DOCUMENT_COLUMNS = `
  id, project_id, file_id, title, content_json, citation_style_id,
  version, word_count, created_by, updated_by, created_at, updated_at
`;

const SELECT_SNAPSHOT_COLUMNS = `
  id, project_id, document_id, version, label, trigger,
  content_json, citation_style_id, word_count, created_by, created_at
`;

const SELECT_COMMENT_COLUMNS = `
  id, project_id, document_id, author_id, anchor_from, anchor_to,
  quoted_text, body, status, resolved_by, resolved_at, created_at, updated_at
`;

const SELECT_REPLY_COLUMNS = `
  id, comment_id, author_id, body, created_at, updated_at
`;

const SELECT_CITATION_LINK_COLUMNS = `
  id, project_id, document_id, reference_id, cite_key,
  first_appearance_order, occurrence_count, updated_at
`;

function readTimestamp(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return typeof value === 'string' ? value : new Date().toISOString();
}

function readNullableTimestamp(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return readTimestamp(value);
}

function mapDocumentRow(
  row: Readonly<Record<string, unknown>> | undefined,
): AcademicDocument | null {
  if (!row) {
    return null;
  }
  const parsed = AcademicDocumentSchema.safeParse({
    id: row['id'],
    projectId: row['project_id'],
    fileId: row['file_id'] ?? null,
    title: row['title'],
    contentJson: row['content_json'],
    citationStyleId: row['citation_style_id'],
    version: row['version'],
    wordCount: row['word_count'],
    createdBy: row['created_by'],
    updatedBy: row['updated_by'],
    createdAt: readTimestamp(row['created_at']),
    updatedAt: readTimestamp(row['updated_at']),
  });
  return parsed.success ? parsed.data : null;
}

function mapSnapshotRow(
  row: Readonly<Record<string, unknown>> | undefined,
): DocumentSnapshot | null {
  if (!row) {
    return null;
  }
  const parsed = DocumentSnapshotSchema.safeParse({
    id: row['id'],
    projectId: row['project_id'],
    documentId: row['document_id'],
    version: row['version'],
    label: row['label'] ?? null,
    trigger: row['trigger'],
    contentJson: row['content_json'],
    citationStyleId: row['citation_style_id'],
    wordCount: row['word_count'],
    createdBy: row['created_by'],
    createdAt: readTimestamp(row['created_at']),
  });
  return parsed.success ? parsed.data : null;
}

function mapReplyRow(row: Readonly<Record<string, unknown>>): DocumentCommentReply | null {
  const parsed = DocumentCommentReplySchema.safeParse({
    id: row['id'],
    commentId: row['comment_id'],
    authorId: row['author_id'],
    body: row['body'],
    createdAt: readTimestamp(row['created_at']),
    updatedAt: readTimestamp(row['updated_at']),
  });
  return parsed.success ? parsed.data : null;
}

function mapCommentRow(
  row: Readonly<Record<string, unknown>> | undefined,
  replies: DocumentCommentReply[],
): DocumentComment | null {
  if (!row) {
    return null;
  }
  const parsed = DocumentCommentSchema.safeParse({
    id: row['id'],
    projectId: row['project_id'],
    documentId: row['document_id'],
    authorId: row['author_id'],
    anchor: {
      from: row['anchor_from'],
      to: row['anchor_to'],
      quotedText: row['quoted_text'],
    },
    body: row['body'],
    status: row['status'],
    resolvedBy: row['resolved_by'] ?? null,
    resolvedAt: readNullableTimestamp(row['resolved_at']),
    replies,
    createdAt: readTimestamp(row['created_at']),
    updatedAt: readTimestamp(row['updated_at']),
  });
  return parsed.success ? parsed.data : null;
}

function mapCitationLinkRow(row: Readonly<Record<string, unknown>>): DocumentCitationLink | null {
  const parsed = DocumentCitationLinkSchema.safeParse({
    id: row['id'],
    projectId: row['project_id'],
    documentId: row['document_id'],
    referenceId: row['reference_id'],
    citeKey: row['cite_key'],
    firstAppearanceOrder: row['first_appearance_order'],
    occurrenceCount: row['occurrence_count'],
    updatedAt: readTimestamp(row['updated_at']),
  });
  return parsed.success ? parsed.data : null;
}

function createPoolExecutor(pool: TransactionPool): QueryExecutor {
  return {
    query: async (sql, params) => {
      const client = await pool.connect();
      try {
        return await client.query(sql, params);
      } finally {
        client.release();
      }
    },
  };
}

async function fetchRepliesForComments(
  executor: QueryExecutor,
  commentIds: readonly string[],
): Promise<Map<string, DocumentCommentReply[]>> {
  const byComment = new Map<string, DocumentCommentReply[]>();
  if (commentIds.length === 0) {
    return byComment;
  }
  const result = await executor.query(
    `SELECT ${SELECT_REPLY_COLUMNS} FROM document_comment_replies WHERE comment_id = ANY($1::uuid[]) ORDER BY created_at ASC`,
    [commentIds],
  );
  for (const row of result.rows) {
    const mapped = mapReplyRow(row);
    if (!mapped) {
      continue;
    }
    const list = byComment.get(mapped.commentId) ?? [];
    list.push(mapped);
    byComment.set(mapped.commentId, list);
  }
  return byComment;
}

function buildPostgresDocumentCoreMethods(
  executor: QueryExecutor,
): Pick<
  DocumentRepository,
  | 'findById'
  | 'listByProject'
  | 'insertDocument'
  | 'updateDocumentIfVersionMatches'
  | 'insertSnapshot'
  | 'listSnapshots'
  | 'findSnapshotById'
> {
  return {
    findById: async (documentId) => {
      const result = await executor.query(
        `SELECT ${SELECT_DOCUMENT_COLUMNS} FROM documents WHERE id = $1 LIMIT 1`,
        [documentId],
      );
      return mapDocumentRow(result.rows[0]);
    },

    listByProject: async (projectId) => {
      const result = await executor.query(
        `SELECT ${SELECT_DOCUMENT_COLUMNS} FROM documents WHERE project_id = $1 ORDER BY updated_at DESC`,
        [projectId],
      );
      const docs: AcademicDocument[] = [];
      for (const row of result.rows) {
        const mapped = mapDocumentRow(row);
        if (mapped) {
          docs.push(mapped);
        }
      }
      return docs;
    },

    insertDocument: async (doc) => {
      await executor.query(
        `INSERT INTO documents (
          id, project_id, file_id, title, content_json, citation_style_id,
          version, word_count, created_by, updated_by, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12)`,
        [
          doc.id,
          doc.projectId,
          doc.fileId,
          doc.title,
          JSON.stringify(doc.contentJson),
          doc.citationStyleId,
          doc.version,
          doc.wordCount,
          doc.createdBy,
          doc.updatedBy,
          doc.createdAt,
          doc.updatedAt,
        ],
      );
      return doc;
    },

    updateDocumentIfVersionMatches: async (
      projectId,
      documentId,
      expectedVersion,
      patch: DocumentUpdatePayload,
    ) => {
      const result = await executor.query(
        `UPDATE documents
         SET title = $4,
             content_json = $5::jsonb,
             citation_style_id = $6,
             version = version + 1,
             word_count = $7,
             updated_by = $8,
             updated_at = $9
         WHERE project_id = $1 AND id = $2 AND version = $3
         RETURNING ${SELECT_DOCUMENT_COLUMNS}`,
        [
          projectId,
          documentId,
          expectedVersion,
          patch.title,
          JSON.stringify(patch.contentJson),
          patch.citationStyleId,
          patch.wordCount,
          patch.updatedBy,
          patch.updatedAt,
        ],
      );
      return mapDocumentRow(result.rows[0]);
    },

    insertSnapshot: async (snapshot) => {
      await executor.query(
        `INSERT INTO document_snapshots (
          id, project_id, document_id, version, label, trigger,
          content_json, citation_style_id, word_count, created_by, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)`,
        [
          snapshot.id,
          snapshot.projectId,
          snapshot.documentId,
          snapshot.version,
          snapshot.label,
          snapshot.trigger,
          JSON.stringify(snapshot.contentJson),
          snapshot.citationStyleId,
          snapshot.wordCount,
          snapshot.createdBy,
          snapshot.createdAt,
        ],
      );
      return snapshot;
    },

    listSnapshots: async (projectId, documentId) => {
      const result = await executor.query(
        `SELECT ${SELECT_SNAPSHOT_COLUMNS} FROM document_snapshots WHERE project_id = $1 AND document_id = $2 ORDER BY created_at DESC`,
        [projectId, documentId],
      );
      const snapshots: DocumentSnapshot[] = [];
      for (const row of result.rows) {
        const mapped = mapSnapshotRow(row);
        if (mapped) {
          snapshots.push(mapped);
        }
      }
      return snapshots;
    },

    findSnapshotById: async (projectId, documentId, snapshotId) => {
      const result = await executor.query(
        `SELECT ${SELECT_SNAPSHOT_COLUMNS} FROM document_snapshots WHERE project_id = $1 AND document_id = $2 AND id = $3 LIMIT 1`,
        [projectId, documentId, snapshotId],
      );
      return mapSnapshotRow(result.rows[0]);
    },
  };
}

function buildPostgresCommentMethods(
  executor: QueryExecutor,
): Pick<
  DocumentRepository,
  | 'insertComment'
  | 'findCommentById'
  | 'listComments'
  | 'insertCommentReply'
  | 'updateCommentResolution'
> {
  const loadCommentWithReplies = async (
    projectId: string,
    documentId: string,
    commentId: string,
  ): Promise<DocumentComment | null> => {
    const result = await executor.query(
      `SELECT ${SELECT_COMMENT_COLUMNS} FROM document_comments WHERE project_id = $1 AND document_id = $2 AND id = $3 LIMIT 1`,
      [projectId, documentId, commentId],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    const repliesMap = await fetchRepliesForComments(executor, [commentId]);
    return mapCommentRow(row, repliesMap.get(commentId) ?? []);
  };

  return {
    insertComment: async (comment) => {
      await executor.query(
        `INSERT INTO document_comments (
          id, project_id, document_id, author_id, anchor_from, anchor_to,
          quoted_text, body, status, resolved_by, resolved_at, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          comment.id,
          comment.projectId,
          comment.documentId,
          comment.authorId,
          comment.anchor.from,
          comment.anchor.to,
          comment.anchor.quotedText,
          comment.body,
          comment.status,
          comment.resolvedBy,
          comment.resolvedAt,
          comment.createdAt,
          comment.updatedAt,
        ],
      );
      return comment;
    },

    findCommentById: loadCommentWithReplies,

    listComments: async (projectId, documentId) => {
      const result = await executor.query(
        `SELECT ${SELECT_COMMENT_COLUMNS} FROM document_comments WHERE project_id = $1 AND document_id = $2 ORDER BY created_at ASC`,
        [projectId, documentId],
      );
      const commentIds = result.rows
        .map((row) => row['id'])
        .filter((id): id is string => typeof id === 'string');
      const repliesMap = await fetchRepliesForComments(executor, commentIds);
      const comments: DocumentComment[] = [];
      for (const row of result.rows) {
        const id = typeof row['id'] === 'string' ? row['id'] : '';
        const mapped = mapCommentRow(row, repliesMap.get(id) ?? []);
        if (mapped) {
          comments.push(mapped);
        }
      }
      return comments;
    },

    insertCommentReply: async (projectId, documentId, commentId, reply) => {
      const existing = await loadCommentWithReplies(projectId, documentId, commentId);
      if (!existing) {
        return null;
      }
      await executor.query(
        `INSERT INTO document_comment_replies (id, comment_id, author_id, body, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [reply.id, reply.commentId, reply.authorId, reply.body, reply.createdAt, reply.updatedAt],
      );
      await executor.query(
        'UPDATE document_comments SET updated_at = $4 WHERE project_id = $1 AND document_id = $2 AND id = $3',
        [projectId, documentId, commentId, reply.createdAt],
      );
      return loadCommentWithReplies(projectId, documentId, commentId);
    },

    updateCommentResolution: async (
      projectId,
      documentId,
      commentId,
      resolved,
      resolvedBy,
      resolvedAt,
      updatedAt,
    ) => {
      const result = await executor.query(
        `UPDATE document_comments
         SET status = $4, resolved_by = $5, resolved_at = $6, updated_at = $7
         WHERE project_id = $1 AND document_id = $2 AND id = $3
         RETURNING ${SELECT_COMMENT_COLUMNS}`,
        [
          projectId,
          documentId,
          commentId,
          resolved ? 'resolved' : 'open',
          resolvedBy,
          resolvedAt,
          updatedAt,
        ],
      );
      const row = result.rows[0];
      if (!row) {
        return null;
      }
      const repliesMap = await fetchRepliesForComments(executor, [commentId]);
      return mapCommentRow(row, repliesMap.get(commentId) ?? []);
    },
  };
}

function buildPostgresDocumentRepositoryMethods(
  executor: QueryExecutor,
  runInTransaction: <T>(fn: (txRepo: DocumentRepository) => Promise<T>) => Promise<T>,
): DocumentRepository {
  return {
    ...buildPostgresDocumentCoreMethods(executor),
    ...buildPostgresCommentMethods(executor),
    runInTransaction,
  };
}

function createClientScopedDocumentRepository(client: TransactionClient): DocumentRepository {
  const nestedTx = async <T>(fn: (txRepo: DocumentRepository) => Promise<T>): Promise<T> =>
    fn(createClientScopedDocumentRepository(client));
  return buildPostgresDocumentRepositoryMethods(client, nestedTx);
}

export function createPostgresDocumentRepository(pool: TransactionPool): DocumentRepository {
  const runInTransaction = async <T>(fn: (txRepo: DocumentRepository) => Promise<T>): Promise<T> =>
    withTransaction(pool, (client) => fn(createClientScopedDocumentRepository(client)));

  return buildPostgresDocumentRepositoryMethods(createPoolExecutor(pool), runInTransaction);
}

function buildPostgresCitationMethods(
  executor: QueryExecutor,
  runInTransaction: <T>(fn: (txRepo: DocumentCitationRepository) => Promise<T>) => Promise<T>,
): DocumentCitationRepository {
  return {
    listByDocument: async (projectId, documentId) => {
      const result = await executor.query(
        `SELECT ${SELECT_CITATION_LINK_COLUMNS}
         FROM document_citations
         WHERE project_id = $1 AND document_id = $2
         ORDER BY first_appearance_order ASC`,
        [projectId, documentId],
      );
      const links: DocumentCitationLink[] = [];
      for (const row of result.rows) {
        const mapped = mapCitationLinkRow(row);
        if (mapped) {
          links.push(mapped);
        }
      }
      return links;
    },

    replaceForDocument: async (projectId, documentId, links) => {
      await executor.query(
        'DELETE FROM document_citations WHERE project_id = $1 AND document_id = $2',
        [projectId, documentId],
      );
      for (const link of links) {
        await executor.query(
          `INSERT INTO document_citations (
            id, project_id, document_id, reference_id, cite_key,
            first_appearance_order, occurrence_count, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            link.id,
            link.projectId,
            link.documentId,
            link.referenceId,
            link.citeKey,
            link.firstAppearanceOrder,
            link.occurrenceCount,
            link.updatedAt,
          ],
        );
      }
      return [...links];
    },

    runInTransaction,
  };
}

function createClientScopedCitationRepository(
  client: TransactionClient,
): DocumentCitationRepository {
  const nestedTx = async <T>(fn: (txRepo: DocumentCitationRepository) => Promise<T>): Promise<T> =>
    fn(createClientScopedCitationRepository(client));
  return buildPostgresCitationMethods(client, nestedTx);
}

export function createPostgresDocumentCitationRepository(
  pool: TransactionPool,
): DocumentCitationRepository {
  const runInTransaction = async <T>(
    fn: (txRepo: DocumentCitationRepository) => Promise<T>,
  ): Promise<T> =>
    withTransaction(pool, (client) => fn(createClientScopedCitationRepository(client)));

  return buildPostgresCitationMethods(createPoolExecutor(pool), runInTransaction);
}
