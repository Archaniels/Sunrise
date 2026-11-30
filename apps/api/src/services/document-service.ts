import { randomUUID } from 'node:crypto';
import {
  AcademicDocumentSchema,
  canRoleEditDocuments,
  countDocumentWords,
  CreateDocumentCommentInputSchema,
  CreateDocumentInputSchema,
  CreateDocumentSnapshotInputSchema,
  createEmptyAcademicDoc,
  DocumentCommentReplySchema,
  DocumentCommentSchema,
  DocumentSnapshotSchema,
  DocumentVersionConflictSchema,
  err,
  ListDocumentCommentsQuerySchema,
  ListDocumentsQuerySchema,
  ok,
  ReplyDocumentCommentInputSchema,
  ResolveDocumentCommentInputSchema,
  RestoreDocumentSnapshotInputSchema,
  UpdateDocumentInputSchema,
  UpdateDocumentOutcomeSchema,
  UuidSchema,
  type AcademicDocument,
  type CreateDocumentCommentInput,
  type CreateDocumentInput,
  type CreateDocumentSnapshotInput,
  type DocumentComment,
  type DocumentCommentReply,
  type DocumentSnapshot,
  type ListDocumentCommentsQuery,
  type ListDocumentsQuery,
  type ProjectRole,
  type ReplyDocumentCommentInput,
  type ResolveDocumentCommentInput,
  type RestoreDocumentSnapshotInput,
  type Result,
  type UpdateDocumentInput,
  type UpdateDocumentOutcome,
} from '@sunrise/shared';

export interface DocumentActor {
  readonly userId: string;
  readonly role: ProjectRole;
}

export interface DocumentUpdatePayload {
  readonly title: string;
  readonly contentJson: AcademicDocument['contentJson'];
  readonly citationStyleId: AcademicDocument['citationStyleId'];
  readonly wordCount: number;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

export interface DocumentRepository {
  readonly findById: (documentId: string) => Promise<AcademicDocument | null>;
  readonly listByProject: (projectId: string) => Promise<AcademicDocument[]>;
  readonly insertDocument: (document: AcademicDocument) => Promise<AcademicDocument>;
  readonly updateDocumentIfVersionMatches: (
    projectId: string,
    documentId: string,
    expectedVersion: number,
    patch: DocumentUpdatePayload,
  ) => Promise<AcademicDocument | null>;
  readonly insertSnapshot: (snapshot: DocumentSnapshot) => Promise<DocumentSnapshot>;
  readonly listSnapshots: (projectId: string, documentId: string) => Promise<DocumentSnapshot[]>;
  readonly findSnapshotById: (
    projectId: string,
    documentId: string,
    snapshotId: string,
  ) => Promise<DocumentSnapshot | null>;
  readonly insertComment: (comment: DocumentComment) => Promise<DocumentComment>;
  readonly findCommentById: (
    projectId: string,
    documentId: string,
    commentId: string,
  ) => Promise<DocumentComment | null>;
  readonly listComments: (projectId: string, documentId: string) => Promise<DocumentComment[]>;
  readonly insertCommentReply: (
    projectId: string,
    documentId: string,
    commentId: string,
    reply: DocumentCommentReply,
  ) => Promise<DocumentComment | null>;
  readonly updateCommentResolution: (
    projectId: string,
    documentId: string,
    commentId: string,
    resolved: boolean,
    resolvedBy: string | null,
    resolvedAt: string | null,
    updatedAt: string,
  ) => Promise<DocumentComment | null>;
  readonly runInTransaction?: <T>(fn: (txRepo: DocumentRepository) => Promise<T>) => Promise<T>;
}

export interface DocumentServiceOptions {
  readonly now?: () => Date;
  readonly assertFileInProject?: (projectId: string, fileId: string) => Promise<boolean>;
}

export interface DocumentService {
  readonly createDocument: (
    actor: DocumentActor,
    input: CreateDocumentInput,
  ) => Promise<Result<AcademicDocument>>;
  readonly getDocument: (
    actor: DocumentActor,
    projectId: string,
    documentId: string,
  ) => Promise<Result<AcademicDocument>>;
  readonly listDocuments: (
    actor: DocumentActor,
    query: ListDocumentsQuery,
  ) => Promise<Result<AcademicDocument[]>>;
  readonly updateDocument: (
    actor: DocumentActor,
    projectId: string,
    documentId: string,
    input: UpdateDocumentInput,
  ) => Promise<Result<UpdateDocumentOutcome>>;
  readonly createSnapshot: (
    actor: DocumentActor,
    input: CreateDocumentSnapshotInput,
  ) => Promise<Result<DocumentSnapshot>>;
  readonly listSnapshots: (
    actor: DocumentActor,
    projectId: string,
    documentId: string,
  ) => Promise<Result<DocumentSnapshot[]>>;
  readonly restoreSnapshot: (
    actor: DocumentActor,
    input: RestoreDocumentSnapshotInput,
  ) => Promise<Result<UpdateDocumentOutcome>>;
  readonly createComment: (
    actor: DocumentActor,
    input: CreateDocumentCommentInput,
  ) => Promise<Result<DocumentComment>>;
  readonly replyToComment: (
    actor: DocumentActor,
    input: ReplyDocumentCommentInput,
  ) => Promise<Result<DocumentComment>>;
  readonly resolveComment: (
    actor: DocumentActor,
    input: ResolveDocumentCommentInput,
  ) => Promise<Result<DocumentComment>>;
  readonly listComments: (
    actor: DocumentActor,
    query: ListDocumentCommentsQuery,
  ) => Promise<Result<DocumentComment[]>>;
}

interface InMemoryDocumentStores {
  readonly documents: Map<string, AcademicDocument>;
  readonly snapshots: Map<string, DocumentSnapshot>;
  readonly comments: Map<string, DocumentComment>;
}

function executeInDocumentTransaction<T>(
  repo: DocumentRepository,
  fn: (txRepo: DocumentRepository) => Promise<T>,
): Promise<T> {
  if (repo.runInTransaction) {
    return repo.runInTransaction(fn);
  }
  return fn(repo);
}

function replaceMap<K, V>(target: Map<K, V>, source: ReadonlyMap<K, V>): void {
  target.clear();
  for (const [key, value] of source.entries()) {
    target.set(key, value);
  }
}

function cloneComment(comment: DocumentComment): DocumentComment {
  return {
    ...comment,
    anchor: { ...comment.anchor },
    replies: comment.replies.map((reply) => ({ ...reply })),
  };
}

function cloneStores(stores: InMemoryDocumentStores): InMemoryDocumentStores {
  const comments = new Map<string, DocumentComment>();
  for (const [key, value] of stores.comments.entries()) {
    comments.set(key, cloneComment(value));
  }
  return {
    documents: new Map(stores.documents),
    snapshots: new Map(stores.snapshots),
    comments,
  };
}

function buildInMemoryDocumentCoreMethods(
  stores: InMemoryDocumentStores,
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
    findById: async (documentId) => stores.documents.get(documentId) ?? null,
    listByProject: async (projectId) =>
      Array.from(stores.documents.values())
        .filter((doc) => doc.projectId === projectId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    insertDocument: async (document) => {
      stores.documents.set(document.id, document);
      return document;
    },
    updateDocumentIfVersionMatches: async (projectId, documentId, expectedVersion, patch) => {
      const existing = stores.documents.get(documentId);
      if (!existing || existing.projectId !== projectId || existing.version !== expectedVersion) {
        return null;
      }
      const next = AcademicDocumentSchema.parse({
        ...existing,
        title: patch.title,
        contentJson: patch.contentJson,
        citationStyleId: patch.citationStyleId,
        version: existing.version + 1,
        wordCount: patch.wordCount,
        updatedBy: patch.updatedBy,
        updatedAt: patch.updatedAt,
      });
      stores.documents.set(documentId, next);
      return next;
    },
    insertSnapshot: async (snapshot) => {
      stores.snapshots.set(snapshot.id, snapshot);
      return snapshot;
    },
    listSnapshots: async (projectId, documentId) =>
      Array.from(stores.snapshots.values())
        .filter((snap) => snap.projectId === projectId && snap.documentId === documentId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    findSnapshotById: async (projectId, documentId, snapshotId) => {
      const snap = stores.snapshots.get(snapshotId);
      if (!snap || snap.projectId !== projectId || snap.documentId !== documentId) {
        return null;
      }
      return snap;
    },
  };
}

function buildInMemoryCommentMethods(
  stores: InMemoryDocumentStores,
): Pick<
  DocumentRepository,
  | 'insertComment'
  | 'findCommentById'
  | 'listComments'
  | 'insertCommentReply'
  | 'updateCommentResolution'
> {
  return {
    insertComment: async (comment) => {
      stores.comments.set(comment.id, cloneComment(comment));
      return cloneComment(comment);
    },
    findCommentById: async (projectId, documentId, commentId) => {
      const found = stores.comments.get(commentId);
      if (!found || found.projectId !== projectId || found.documentId !== documentId) {
        return null;
      }
      return cloneComment(found);
    },
    listComments: async (projectId, documentId) =>
      Array.from(stores.comments.values())
        .filter((item) => item.projectId === projectId && item.documentId === documentId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map(cloneComment),
    insertCommentReply: async (projectId, documentId, commentId, reply) => {
      const existing = stores.comments.get(commentId);
      if (!existing || existing.projectId !== projectId || existing.documentId !== documentId) {
        return null;
      }
      const updated = DocumentCommentSchema.parse({
        ...existing,
        replies: [...existing.replies, reply],
        updatedAt: reply.createdAt,
      });
      stores.comments.set(commentId, updated);
      return cloneComment(updated);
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
      const existing = stores.comments.get(commentId);
      if (!existing || existing.projectId !== projectId || existing.documentId !== documentId) {
        return null;
      }
      const updated = DocumentCommentSchema.parse({
        ...existing,
        status: resolved ? 'resolved' : 'open',
        resolvedBy,
        resolvedAt,
        updatedAt,
      });
      stores.comments.set(commentId, updated);
      return cloneComment(updated);
    },
  };
}

function buildInMemoryDocumentMethods(
  stores: InMemoryDocumentStores,
  runInTransaction: <T>(fn: (txRepo: DocumentRepository) => Promise<T>) => Promise<T>,
): DocumentRepository {
  return {
    ...buildInMemoryDocumentCoreMethods(stores),
    ...buildInMemoryCommentMethods(stores),
    runInTransaction,
  };
}

export function createInMemoryDocumentRepository(): DocumentRepository {
  const stores: InMemoryDocumentStores = {
    documents: new Map(),
    snapshots: new Map(),
    comments: new Map(),
  };
  let txQueue: Promise<void> = Promise.resolve();

  const runInTransaction = async <T>(
    fn: (txRepo: DocumentRepository) => Promise<T>,
  ): Promise<T> => {
    const previous = txQueue;
    let release: () => void = () => undefined;
    txQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    const staged = cloneStores(stores);
    const nestedTx = async <U>(inner: (txRepo: DocumentRepository) => Promise<U>): Promise<U> =>
      inner(txScopedRepo);
    const txScopedRepo = buildInMemoryDocumentMethods(staged, nestedTx);
    try {
      const result = await fn(txScopedRepo);
      replaceMap(stores.documents, staged.documents);
      replaceMap(stores.snapshots, staged.snapshots);
      replaceMap(stores.comments, staged.comments);
      return result;
    } finally {
      release();
    }
  };

  return buildInMemoryDocumentMethods(stores, runInTransaction);
}

function isValidUuidPair(first: string, second: string): boolean {
  return UuidSchema.safeParse(first).success && UuidSchema.safeParse(second).success;
}

function buildVersionConflictOutcome(
  existing: AcademicDocument,
  expectedVersion: number,
): UpdateDocumentOutcome {
  const conflict = DocumentVersionConflictSchema.parse({
    code: 'DOCUMENT_VERSION_CONFLICT',
    documentId: existing.id,
    expectedVersion,
    currentVersion: existing.version,
    serverDocument: existing,
    serverUpdatedAt: existing.updatedAt,
    serverUpdatedBy: existing.updatedBy,
  });
  return UpdateDocumentOutcomeSchema.parse({ status: 'conflict', conflict });
}

function ensureEditActor(actor: DocumentActor, actionLabel: string): Result<true> {
  if (!canRoleEditDocuments(actor.role)) {
    return err({ code: 'FORBIDDEN', message: `Insufficient role to ${actionLabel}` });
  }
  if (!UuidSchema.safeParse(actor.userId).success) {
    return err({ code: 'VALIDATION_ERROR', message: 'Invalid actor userId' });
  }
  return ok(true);
}

async function verifyDocumentFileOwnership(
  assertFileInProject: DocumentServiceOptions['assertFileInProject'],
  projectId: string,
  fileId: string | null,
): Promise<Result<true>> {
  if (!fileId) {
    return ok(true);
  }
  if (!assertFileInProject) {
    return err({ code: 'NOT_FOUND', message: 'File not found in this project' });
  }
  const owned = await assertFileInProject(projectId, fileId);
  if (!owned) {
    return err({ code: 'NOT_FOUND', message: 'File not found in this project' });
  }
  return ok(true);
}

async function loadScopedDocument(
  repo: DocumentRepository,
  projectId: string,
  documentId: string,
): Promise<Result<AcademicDocument>> {
  const doc = await repo.findById(documentId);
  if (!doc || doc.projectId !== projectId) {
    return err({ code: 'NOT_FOUND', message: 'Document not found' });
  }
  return ok(doc);
}

function buildSnapshotRecord(
  doc: AcademicDocument,
  label: string | null,
  trigger: DocumentSnapshot['trigger'],
  actorUserId: string,
  createdAt: string,
): DocumentSnapshot {
  return DocumentSnapshotSchema.parse({
    id: randomUUID(),
    projectId: doc.projectId,
    documentId: doc.id,
    version: doc.version,
    label,
    trigger,
    contentJson: doc.contentJson,
    citationStyleId: doc.citationStyleId,
    wordCount: doc.wordCount,
    createdBy: actorUserId,
    createdAt,
  });
}

function buildDocumentMutationHandlers(
  repo: DocumentRepository,
  options: DocumentServiceOptions,
  now: () => Date,
): Pick<DocumentService, 'createDocument' | 'getDocument' | 'listDocuments' | 'updateDocument'> {
  return {
    createDocument: async (actor, input): Promise<Result<AcademicDocument>> => {
      const actorCheck = ensureEditActor(actor, 'create documents');
      if (!actorCheck.ok) {
        return actorCheck;
      }
      const parsed = CreateDocumentInputSchema.safeParse(input);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid document payload',
        });
      }
      const fileCheck = await verifyDocumentFileOwnership(
        options.assertFileInProject,
        parsed.data.projectId,
        parsed.data.fileId,
      );
      if (!fileCheck.ok) {
        return fileCheck;
      }
      const contentJson = parsed.data.contentJson ?? createEmptyAcademicDoc();
      const nowIso = now().toISOString();
      const created = AcademicDocumentSchema.parse({
        id: randomUUID(),
        projectId: parsed.data.projectId,
        fileId: parsed.data.fileId,
        title: parsed.data.title,
        contentJson,
        citationStyleId: parsed.data.citationStyleId,
        version: 1,
        wordCount: countDocumentWords(contentJson),
        createdBy: actor.userId,
        updatedBy: actor.userId,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      await executeInDocumentTransaction(repo, (txRepo) => txRepo.insertDocument(created));
      return ok(created);
    },

    getDocument: async (_actor, projectId, documentId): Promise<Result<AcademicDocument>> => {
      if (!isValidUuidPair(projectId, documentId)) {
        return err({ code: 'VALIDATION_ERROR', message: 'Invalid projectId or documentId' });
      }
      return loadScopedDocument(repo, projectId, documentId);
    },

    listDocuments: async (_actor, query): Promise<Result<AcademicDocument[]>> => {
      const parsed = ListDocumentsQuerySchema.safeParse(query);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid document list query',
        });
      }
      const all = await repo.listByProject(parsed.data.projectId);
      const search = parsed.data.search?.toLowerCase();
      const filtered = search ? all.filter((doc) => doc.title.toLowerCase().includes(search)) : all;
      return ok(filtered.slice(0, parsed.data.limit));
    },

    updateDocument: async (
      actor,
      projectId,
      documentId,
      input,
    ): Promise<Result<UpdateDocumentOutcome>> => {
      const actorCheck = ensureEditActor(actor, 'update documents');
      if (!actorCheck.ok) {
        return actorCheck;
      }
      if (!isValidUuidPair(projectId, documentId)) {
        return err({ code: 'VALIDATION_ERROR', message: 'Invalid projectId or documentId' });
      }
      const parsed = UpdateDocumentInputSchema.safeParse(input);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid document update payload',
        });
      }
      return executeInDocumentTransaction(repo, async (txRepo) => {
        const currentResult = await loadScopedDocument(txRepo, projectId, documentId);
        if (!currentResult.ok) {
          return currentResult;
        }
        const existing = currentResult.value;
        if (existing.version !== parsed.data.expectedVersion) {
          return ok(buildVersionConflictOutcome(existing, parsed.data.expectedVersion));
        }
        const nextContent = parsed.data.contentJson ?? existing.contentJson;
        const updated = await txRepo.updateDocumentIfVersionMatches(
          projectId,
          documentId,
          parsed.data.expectedVersion,
          {
            title: parsed.data.title ?? existing.title,
            contentJson: nextContent,
            citationStyleId: parsed.data.citationStyleId ?? existing.citationStyleId,
            wordCount: countDocumentWords(nextContent),
            updatedBy: actor.userId,
            updatedAt: now().toISOString(),
          },
        );
        if (!updated) {
          const latest = await txRepo.findById(documentId);
          if (!latest || latest.projectId !== projectId) {
            return err({ code: 'NOT_FOUND', message: 'Document not found' });
          }
          return ok(buildVersionConflictOutcome(latest, parsed.data.expectedVersion));
        }
        return ok(UpdateDocumentOutcomeSchema.parse({ status: 'updated', document: updated }));
      });
    },
  };
}

function buildSnapshotHandlers(
  repo: DocumentRepository,
  now: () => Date,
): Pick<DocumentService, 'createSnapshot' | 'listSnapshots' | 'restoreSnapshot'> {
  return {
    createSnapshot: async (actor, input): Promise<Result<DocumentSnapshot>> => {
      const actorCheck = ensureEditActor(actor, 'create document snapshots');
      if (!actorCheck.ok) {
        return actorCheck;
      }
      const parsed = CreateDocumentSnapshotInputSchema.safeParse(input);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid snapshot payload',
        });
      }
      return executeInDocumentTransaction(repo, async (txRepo) => {
        const docResult = await loadScopedDocument(
          txRepo,
          parsed.data.projectId,
          parsed.data.documentId,
        );
        if (!docResult.ok) {
          return docResult;
        }
        const snapshot = buildSnapshotRecord(
          docResult.value,
          parsed.data.label ?? null,
          parsed.data.trigger,
          actor.userId,
          now().toISOString(),
        );
        await txRepo.insertSnapshot(snapshot);
        return ok(snapshot);
      });
    },

    listSnapshots: async (_actor, projectId, documentId): Promise<Result<DocumentSnapshot[]>> => {
      if (!isValidUuidPair(projectId, documentId)) {
        return err({ code: 'VALIDATION_ERROR', message: 'Invalid projectId or documentId' });
      }
      const docResult = await loadScopedDocument(repo, projectId, documentId);
      if (!docResult.ok) {
        return docResult;
      }
      return ok(await repo.listSnapshots(projectId, documentId));
    },

    restoreSnapshot: async (actor, input): Promise<Result<UpdateDocumentOutcome>> => {
      const actorCheck = ensureEditActor(actor, 'restore document snapshots');
      if (!actorCheck.ok) {
        return actorCheck;
      }
      const parsed = RestoreDocumentSnapshotInputSchema.safeParse(input);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid snapshot restore payload',
        });
      }
      return executeInDocumentTransaction(repo, async (txRepo) => {
        const docResult = await loadScopedDocument(
          txRepo,
          parsed.data.projectId,
          parsed.data.documentId,
        );
        if (!docResult.ok) {
          return docResult;
        }
        const existing = docResult.value;
        if (existing.version !== parsed.data.expectedVersion) {
          return ok(buildVersionConflictOutcome(existing, parsed.data.expectedVersion));
        }
        const target = await txRepo.findSnapshotById(
          parsed.data.projectId,
          parsed.data.documentId,
          parsed.data.snapshotId,
        );
        if (!target) {
          return err({ code: 'NOT_FOUND', message: 'Document snapshot not found' });
        }
        const nowIso = now().toISOString();
        const restored = await txRepo.updateDocumentIfVersionMatches(
          parsed.data.projectId,
          parsed.data.documentId,
          parsed.data.expectedVersion,
          {
            title: existing.title,
            contentJson: target.contentJson,
            citationStyleId: target.citationStyleId,
            wordCount: countDocumentWords(target.contentJson),
            updatedBy: actor.userId,
            updatedAt: nowIso,
          },
        );
        if (!restored) {
          const latest = await txRepo.findById(parsed.data.documentId);
          if (!latest || latest.projectId !== parsed.data.projectId) {
            return err({ code: 'NOT_FOUND', message: 'Document not found' });
          }
          return ok(buildVersionConflictOutcome(latest, parsed.data.expectedVersion));
        }
        const preRestore = buildSnapshotRecord(
          existing,
          `Before restore to v${target.version}`,
          'pre_restore',
          actor.userId,
          nowIso,
        );
        await txRepo.insertSnapshot(preRestore);
        return ok(UpdateDocumentOutcomeSchema.parse({ status: 'updated', document: restored }));
      });
    },
  };
}

function buildCommentHandlers(
  repo: DocumentRepository,
  now: () => Date,
): Pick<DocumentService, 'createComment' | 'replyToComment' | 'resolveComment' | 'listComments'> {
  return {
    createComment: async (actor, input): Promise<Result<DocumentComment>> => {
      const actorCheck = ensureEditActor(actor, 'create document comments');
      if (!actorCheck.ok) {
        return actorCheck;
      }
      const parsed = CreateDocumentCommentInputSchema.safeParse(input);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid document comment payload',
        });
      }
      return executeInDocumentTransaction(repo, async (txRepo) => {
        const docResult = await loadScopedDocument(
          txRepo,
          parsed.data.projectId,
          parsed.data.documentId,
        );
        if (!docResult.ok) {
          return docResult;
        }
        const nowIso = now().toISOString();
        const created = DocumentCommentSchema.parse({
          id: randomUUID(),
          projectId: parsed.data.projectId,
          documentId: parsed.data.documentId,
          authorId: actor.userId,
          anchor: parsed.data.anchor,
          body: parsed.data.body,
          status: 'open',
          resolvedBy: null,
          resolvedAt: null,
          replies: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        return ok(await txRepo.insertComment(created));
      });
    },

    replyToComment: async (actor, input): Promise<Result<DocumentComment>> => {
      const actorCheck = ensureEditActor(actor, 'reply to document comments');
      if (!actorCheck.ok) {
        return actorCheck;
      }
      const parsed = ReplyDocumentCommentInputSchema.safeParse(input);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid comment reply payload',
        });
      }
      return executeInDocumentTransaction(repo, async (txRepo) => {
        const docResult = await loadScopedDocument(
          txRepo,
          parsed.data.projectId,
          parsed.data.documentId,
        );
        if (!docResult.ok) {
          return docResult;
        }
        const nowIso = now().toISOString();
        const reply = DocumentCommentReplySchema.parse({
          id: randomUUID(),
          commentId: parsed.data.commentId,
          authorId: actor.userId,
          body: parsed.data.body,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        const updated = await txRepo.insertCommentReply(
          parsed.data.projectId,
          parsed.data.documentId,
          parsed.data.commentId,
          reply,
        );
        if (!updated) {
          return err({ code: 'NOT_FOUND', message: 'Document comment not found' });
        }
        return ok(updated);
      });
    },

    resolveComment: async (actor, input): Promise<Result<DocumentComment>> => {
      const actorCheck = ensureEditActor(actor, 'resolve document comments');
      if (!actorCheck.ok) {
        return actorCheck;
      }
      const parsed = ResolveDocumentCommentInputSchema.safeParse(input);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid comment resolution payload',
        });
      }
      return executeInDocumentTransaction(repo, async (txRepo) => {
        const docResult = await loadScopedDocument(
          txRepo,
          parsed.data.projectId,
          parsed.data.documentId,
        );
        if (!docResult.ok) {
          return docResult;
        }
        const nowIso = now().toISOString();
        const updated = await txRepo.updateCommentResolution(
          parsed.data.projectId,
          parsed.data.documentId,
          parsed.data.commentId,
          parsed.data.resolved,
          parsed.data.resolved ? actor.userId : null,
          parsed.data.resolved ? nowIso : null,
          nowIso,
        );
        if (!updated) {
          return err({ code: 'NOT_FOUND', message: 'Document comment not found' });
        }
        return ok(updated);
      });
    },

    listComments: async (_actor, query): Promise<Result<DocumentComment[]>> => {
      const parsed = ListDocumentCommentsQuerySchema.safeParse(query);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid document comments query',
        });
      }
      const docResult = await loadScopedDocument(
        repo,
        parsed.data.projectId,
        parsed.data.documentId,
      );
      if (!docResult.ok) {
        return docResult;
      }
      const all = await repo.listComments(parsed.data.projectId, parsed.data.documentId);
      const filtered = parsed.data.status
        ? all.filter((item) => item.status === parsed.data.status)
        : all;
      return ok(filtered);
    },
  };
}

export function createDocumentService(
  repo: DocumentRepository,
  options: DocumentServiceOptions = {},
): DocumentService {
  const now = options.now ?? (() => new Date());
  return {
    ...buildDocumentMutationHandlers(repo, options, now),
    ...buildSnapshotHandlers(repo, now),
    ...buildCommentHandlers(repo, now),
  };
}

export function createInMemoryDocumentService(
  options: DocumentServiceOptions = {},
): DocumentService {
  return createDocumentService(createInMemoryDocumentRepository(), options);
}
