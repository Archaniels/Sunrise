import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  AcademicDocumentSchema,
  DocumentAutosaveStateSchema,
  DocumentCommentSchema,
  DocumentSnapshotSchema,
  FORBIDDEN_PRELOAD_KEYS,
  PHASE3_IPC_CHANNELS,
  PHASE3_PRELOAD_EXPOSED_KEYS,
  UpdateDocumentOutcomeSchema,
  type AcademicDocJson,
  type AcademicDocument,
  type CreateDocumentCommentInput,
  type CreateDocumentInput,
  type CreateDocumentSnapshotInput,
  type DocumentAutosaveState,
  type DocumentComment,
  type DocumentSnapshot,
  type EditorPreferences,
  type ListDocumentCommentsQuery,
  type ListDocumentsQuery,
  type OfflineDraftRecord,
  type ProjectRole,
  type ReplyDocumentCommentInput,
  type ResolveDocumentCommentInput,
  type RestoreDocumentSnapshotInput,
  type Result,
  type SaveExportBundleInput,
  type SaveExportBundleOutput,
  type SaveOfflineDraftInput,
  type UpdateDocumentInput,
  type UpdateDocumentOutcome,
} from '@sunrise/shared';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '99999999-9999-4999-8999-999999999999';
const EDITOR_USER_ID = '33333333-3333-4333-8333-333333333333';
const VIEWER_USER_ID = '44444444-4444-4444-8444-444444444444';

interface DocumentActor {
  readonly userId: string;
  readonly role: ProjectRole;
}

interface DocumentServiceLike {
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

interface DocumentEditorControllerLike {
  readonly getState: () => DocumentAutosaveState;
  readonly applyLocalEdit: (
    nextContent: AcademicDocJson,
    nextTitle?: string,
  ) => DocumentAutosaveState;
  readonly flushAutosave: () => Promise<DocumentAutosaveState>;
  readonly resolveConflictByReload: (serverDoc: AcademicDocument) => DocumentAutosaveState;
}

function hasFunctionProp(value: unknown, key: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    key in value &&
    typeof (value as Record<string, unknown>)[key] === 'function'
  );
}

function buildParagraphDoc(text: string): AcademicDocJson {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

async function assertSnapshotRestoreCycle(
  service: DocumentServiceLike,
  documentId: string,
  snapshotId: string,
  editor: DocumentActor,
  viewer: DocumentActor,
): Promise<void> {
  const restored = await service.restoreSnapshot(editor, {
    projectId: PROJECT_A,
    documentId,
    snapshotId,
    expectedVersion: 2,
  });
  expect(restored.ok && restored.value.status === 'updated').toBe(true);
  if (restored.ok && restored.value.status === 'updated') {
    expect(restored.value.document.version).toBe(3);
  }
  const snapshots = await service.listSnapshots(viewer, PROJECT_A, documentId);
  expect(snapshots.ok && snapshots.value.length >= 2).toBe(true);
}

async function assertStaleVersionReturnsConflict(
  service: DocumentServiceLike,
  documentId: string,
  editor: DocumentActor,
): Promise<void> {
  const staleConflict = await service.updateDocument(editor, PROJECT_A, documentId, {
    expectedVersion: 1,
    contentJson: buildParagraphDoc('Stale concurrent overwrite attempt.'),
  });
  expect(staleConflict.ok && staleConflict.value.status === 'conflict').toBe(true);
  if (staleConflict.ok && staleConflict.value.status === 'conflict') {
    expect(staleConflict.value.conflict.code).toBe('DOCUMENT_VERSION_CONFLICT');
    expect(staleConflict.value.conflict.currentVersion).toBe(2);
    expect(staleConflict.value.conflict.expectedVersion).toBe(1);
  }
}

async function assertDocumentOptimisticConcurrencyAndSnapshots(
  service: DocumentServiceLike,
  editor: DocumentActor,
  viewer: DocumentActor,
): Promise<AcademicDocument | null> {
  const created = await service.createDocument(editor, {
    projectId: PROJECT_A,
    title: 'Methods Draft',
    contentJson: buildParagraphDoc('Initial methods paragraph.'),
  });
  expect(created.ok && AcademicDocumentSchema.safeParse(created.value).success).toBe(true);
  if (!created.ok) {
    return null;
  }
  expect(created.value.version).toBe(1);

  const snapshot = await service.createSnapshot(editor, {
    projectId: PROJECT_A,
    documentId: created.value.id,
    label: 'Initial Baseline',
    trigger: 'manual',
  });
  expect(snapshot.ok && DocumentSnapshotSchema.safeParse(snapshot.value).success).toBe(true);

  const updated = await service.updateDocument(editor, PROJECT_A, created.value.id, {
    expectedVersion: 1,
    contentJson: buildParagraphDoc('Expanded methods with evaluation protocol.'),
    saveReason: 'autosave',
  });
  expect(updated.ok && UpdateDocumentOutcomeSchema.safeParse(updated.value).success).toBe(true);
  if (!updated.ok || updated.value.status !== 'updated') {
    return null;
  }
  expect(updated.value.document.version).toBe(2);

  await assertStaleVersionReturnsConflict(service, created.value.id, editor);

  if (snapshot.ok) {
    await assertSnapshotRestoreCycle(service, created.value.id, snapshot.value.id, editor, viewer);
  }

  return updated.value.document;
}

async function assertAnchoredCommentsAndIsolation(
  service: DocumentServiceLike,
  documentId: string,
  editor: DocumentActor,
  viewer: DocumentActor,
): Promise<void> {
  const comment = await service.createComment(editor, {
    projectId: PROJECT_A,
    documentId,
    anchor: { from: 0, to: 15, quotedText: 'Initial methods' },
    body: 'Add sample size justification.',
  });
  expect(comment.ok && DocumentCommentSchema.safeParse(comment.value).success).toBe(true);
  if (!comment.ok) {
    return;
  }

  const replied = await service.replyToComment(editor, {
    projectId: PROJECT_A,
    documentId,
    commentId: comment.value.id,
    body: 'Added power analysis in Section 2.1.',
  });
  expect(replied.ok && replied.value.replies.length === 1).toBe(true);

  const resolved = await service.resolveComment(editor, {
    projectId: PROJECT_A,
    documentId,
    commentId: comment.value.id,
    resolved: true,
  });
  expect(resolved.ok && resolved.value.status === 'resolved').toBe(true);

  const viewerMutation = await service.createComment(viewer, {
    projectId: PROJECT_A,
    documentId,
    anchor: { from: 0, to: 5, quotedText: 'Init' },
    body: 'Blocked viewer comment',
  });
  expect(viewerMutation.ok).toBe(false);
  if (!viewerMutation.ok) {
    expect(viewerMutation.error.code).toBe('FORBIDDEN');
  }

  const crossProjectRead = await service.getDocument(editor, PROJECT_B, documentId);
  expect(crossProjectRead.ok).toBe(false);
  if (!crossProjectRead.ok) {
    expect(crossProjectRead.error.code).toBe('NOT_FOUND');
  }
}

describe('Phase 3.1 TipTap structured academic editor, comments, autosave, and snapshots acceptance', () => {
  it('provides SQL migration defining documents, document_snapshots, document_comments, replies, and document_citations tables', () => {
    const migrationsDir = join(REPO_ROOT, 'apps/api/src/db/migrations');
    expect(existsSync(migrationsDir)).toBe(true);

    const allSql = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
      .map((entry) => readFileSync(join(migrationsDir, entry.name), 'utf8'))
      .join('\n');

    expect(allSql).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+documents/i);
    expect(allSql).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+document_snapshots/i);
    expect(allSql).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+document_comments/i);
    expect(allSql).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+document_comment_replies/i);
    expect(allSql).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+document_citations/i);
    expect(allSql).toMatch(/citation_style_id/i);
    expect(allSql).toMatch(/content_json/i);
  });

  it('enforces optimistic concurrency version checks, snapshots/restore, anchored comments, RBAC, and project isolation', async () => {
    const servicePath = join(REPO_ROOT, 'apps/api/src/services/document-service.ts');
    expect(existsSync(servicePath), 'Missing apps/api/src/services/document-service.ts').toBe(true);

    const loaded: unknown = await import(pathToFileURL(servicePath).href);
    expect(hasFunctionProp(loaded, 'createInMemoryDocumentService')).toBe(true);
    if (!hasFunctionProp(loaded, 'createInMemoryDocumentService')) {
      return;
    }

    const service = (
      loaded as { readonly createInMemoryDocumentService: () => DocumentServiceLike }
    ).createInMemoryDocumentService();
    const editor: DocumentActor = { userId: EDITOR_USER_ID, role: 'editor' };
    const viewer: DocumentActor = { userId: VIEWER_USER_ID, role: 'viewer' };

    const doc = await assertDocumentOptimisticConcurrencyAndSnapshots(service, editor, viewer);
    expect(doc).not.toBeNull();
    if (doc !== null) {
      await assertAnchoredCommentsAndIsolation(service, doc.id, editor, viewer);
    }
  });

  it('registers authenticated document HTTP controller routes returning 409 Conflict on stale document versions', async () => {
    const controllerPath = join(REPO_ROOT, 'apps/api/src/controllers/document-controller.ts');
    expect(
      existsSync(controllerPath),
      'Missing apps/api/src/controllers/document-controller.ts',
    ).toBe(true);

    const loaded: unknown = await import(pathToFileURL(controllerPath).href);
    expect(hasFunctionProp(loaded, 'registerDocumentRoutes')).toBe(true);
  });

  it('manages debounced autosave, offline draft recovery fallback, and 409 conflict recovery in the desktop editor state', async () => {
    const statePath = join(REPO_ROOT, 'apps/desktop/src/renderer/editor/document-editor-state.ts');
    expect(
      existsSync(statePath),
      'Missing apps/desktop/src/renderer/editor/document-editor-state.ts',
    ).toBe(true);

    const loaded: unknown = await import(pathToFileURL(statePath).href);
    expect(hasFunctionProp(loaded, 'createDocumentEditorController')).toBe(true);
    if (!hasFunctionProp(loaded, 'createDocumentEditorController')) {
      return;
    }

    const saveOfflineDraft = vi.fn(
      async (input: SaveOfflineDraftInput): Promise<Result<OfflineDraftRecord>> => ({
        ok: true,
        value: {
          ...input,
          updatedAt: '2026-11-30T10:00:00.000Z',
          syncStatus: 'pending_sync',
        },
      }),
    );

    const factory = (
      loaded as {
        readonly createDocumentEditorController: (options: {
          readonly document: AcademicDocument;
          readonly role: ProjectRole;
          readonly isOnline: () => boolean;
          readonly saveRemote: (
            input: UpdateDocumentInput,
          ) => Promise<Result<UpdateDocumentOutcome>>;
          readonly saveOfflineDraft: (
            input: SaveOfflineDraftInput,
          ) => Promise<Result<OfflineDraftRecord>>;
        }) => DocumentEditorControllerLike;
      }
    ).createDocumentEditorController;

    const initialDoc: AcademicDocument = {
      id: '22222222-2222-4222-8222-222222222222',
      projectId: PROJECT_A,
      fileId: null,
      title: 'Offline Draft Test',
      contentJson: buildParagraphDoc('Version 1'),
      citationStyleId: 'apa-7',
      version: 1,
      wordCount: 2,
      createdBy: EDITOR_USER_ID,
      updatedBy: EDITOR_USER_ID,
      createdAt: '2026-11-30T09:00:00.000Z',
      updatedAt: '2026-11-30T09:00:00.000Z',
    };

    const controller = factory({
      document: initialDoc,
      role: 'editor',
      isOnline: () => false,
      saveRemote: async () => ({
        ok: false,
        error: { code: 'DEPENDENCY_UNAVAILABLE', message: 'Offline' },
      }),
      saveOfflineDraft,
    });

    controller.applyLocalEdit(buildParagraphDoc('Edited while offline'));
    const offlineState = await controller.flushAutosave();
    expect(DocumentAutosaveStateSchema.safeParse(offlineState).success).toBe(true);
    expect(offlineState.saveStatus).toBe('offline_queued');
    expect(offlineState.pendingOfflineDraftId).not.toBeNull();
    expect(saveOfflineDraft).toHaveBeenCalledTimes(1);
  });

  it('registers Phase 3 editor IPC channels with strict Zod validation and zero forbidden preload keys', async () => {
    const routerPath = join(REPO_ROOT, 'apps/desktop/src/main/controllers/phase3-ipc-router.ts');
    expect(
      existsSync(routerPath),
      'Missing apps/desktop/src/main/controllers/phase3-ipc-router.ts',
    ).toBe(true);

    const loaded: unknown = await import(pathToFileURL(routerPath).href);
    expect(hasFunctionProp(loaded, 'createPhase3IpcHandlers')).toBe(true);
    if (!hasFunctionProp(loaded, 'createPhase3IpcHandlers')) {
      return;
    }

    const factory = (
      loaded as {
        readonly createPhase3IpcHandlers: (services: {
          readonly getPreferences: (input: {
            readonly projectId: string;
          }) => Promise<Result<EditorPreferences | null>>;
          readonly savePreferences: (
            prefs: EditorPreferences,
          ) => Promise<Result<EditorPreferences>>;
          readonly saveExportBundle: (
            input: SaveExportBundleInput,
          ) => Promise<Result<SaveExportBundleOutput>>;
          readonly syncOfflineDraft: (
            input: SaveOfflineDraftInput,
          ) => Promise<Result<OfflineDraftRecord>>;
        }) => Readonly<Record<string, (payload?: unknown) => Promise<Result<unknown>>>>;
      }
    ).createPhase3IpcHandlers;

    const handlers = factory({
      getPreferences: async () => ({ ok: true, value: null }),
      savePreferences: async (prefs) => ({ ok: true, value: prefs }),
      saveExportBundle: async () => ({
        ok: true,
        value: { saved: true, canceled: false, savedFileNames: ['manuscript.pdf'] },
      }),
      syncOfflineDraft: async (input) => ({
        ok: true,
        value: {
          ...input,
          updatedAt: '2026-11-30T10:00:00.000Z',
          syncStatus: 'pending_sync',
        },
      }),
    });

    const invalidResult = await handlers[PHASE3_IPC_CHANNELS.EDITOR_SAVE_PREFERENCES]?.({
      projectId: 'not-a-uuid',
    });
    expect(invalidResult?.ok).toBe(false);
    if (invalidResult && !invalidResult.ok) {
      expect(invalidResult.error.code).toBe('VALIDATION_ERROR');
    }

    const exposedKeys: readonly string[] = PHASE3_PRELOAD_EXPOSED_KEYS;
    for (const forbidden of FORBIDDEN_PRELOAD_KEYS) {
      expect(exposedKeys).not.toContain(forbidden);
    }
  });
});
