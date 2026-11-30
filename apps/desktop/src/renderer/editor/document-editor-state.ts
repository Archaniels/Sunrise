import {
  AUTOSAVE_DEBOUNCE_MS,
  buildDocumentOfflineDraftPayload,
  canRoleEditDocuments,
  DocumentAutosaveStateSchema,
  type AcademicDocJson,
  type AcademicDocument,
  type CslStyleId,
  type DocumentAutosaveState,
  type OfflineDraftRecord,
  type ProjectRole,
  type Result,
  type SaveOfflineDraftInput,
  type UpdateDocumentInput,
  type UpdateDocumentOutcome,
} from '@sunrise/shared';

export interface DocumentEditorControllerOptions {
  readonly document: AcademicDocument;
  readonly role: ProjectRole;
  readonly isOnline: () => boolean;
  readonly saveRemote: (input: UpdateDocumentInput) => Promise<Result<UpdateDocumentOutcome>>;
  readonly saveOfflineDraft: (input: SaveOfflineDraftInput) => Promise<Result<OfflineDraftRecord>>;
  readonly now?: () => Date;
  readonly debounceMs?: number;
}

export interface DocumentEditorController {
  readonly getState: () => DocumentAutosaveState;
  readonly applyLocalEdit: (
    nextContent: AcademicDocJson,
    nextTitle?: string,
    nextStyleId?: CslStyleId,
  ) => DocumentAutosaveState;
  readonly flushAutosave: () => Promise<DocumentAutosaveState>;
  readonly resolveConflictByReload: (serverDoc: AcademicDocument) => DocumentAutosaveState;
  readonly dispose: () => void;
}

function createDraftUuid(): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return globalThis.crypto.randomUUID();
  }
  return '00000000-0000-4000-8000-000000000001';
}

export function createDocumentEditorController(
  options: DocumentEditorControllerOptions,
): DocumentEditorController {
  const now = options.now ?? (() => new Date());
  const isReadOnly = !canRoleEditDocuments(options.role);
  const debounceMs = options.debounceMs ?? AUTOSAVE_DEBOUNCE_MS;

  let currentTitle = options.document.title;
  let currentContent: AcademicDocJson = options.document.contentJson;
  let currentStyleId: CslStyleId = options.document.citationStyleId;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;

  let state: DocumentAutosaveState = DocumentAutosaveStateSchema.parse({
    projectId: options.document.projectId,
    documentId: options.document.id,
    serverVersion: options.document.version,
    dirty: false,
    saveStatus: 'idle',
    lastSavedAt: options.document.updatedAt,
    pendingOfflineDraftId: null,
    conflict: null,
    isReadOnly,
  });

  const cancelDebounce = (): void => {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  };

  const persistOfflineFallback = async (): Promise<DocumentAutosaveState> => {
    const savedAt = now().toISOString();
    const payloadResult = buildDocumentOfflineDraftPayload(
      currentTitle,
      currentStyleId,
      currentContent,
      savedAt,
    );
    if (!payloadResult.ok) {
      state = DocumentAutosaveStateSchema.parse({ ...state, saveStatus: 'error' });
      return state;
    }
    const draftId = state.pendingOfflineDraftId ?? createDraftUuid();
    const saved = await options.saveOfflineDraft({
      draftId,
      projectId: state.projectId,
      documentId: state.documentId,
      payloadJson: payloadResult.value,
      baseServerVersion: state.serverVersion,
    });
    if (!saved.ok) {
      state = DocumentAutosaveStateSchema.parse({ ...state, saveStatus: 'error' });
      return state;
    }
    state = DocumentAutosaveStateSchema.parse({
      ...state,
      saveStatus: 'offline_queued',
      pendingOfflineDraftId: saved.value.draftId,
      conflict: null,
    });
    return state;
  };

  const flushAutosave = async (): Promise<DocumentAutosaveState> => {
    cancelDebounce();
    if (isReadOnly || !state.dirty) {
      return state;
    }
    if (!options.isOnline()) {
      return persistOfflineFallback();
    }

    state = DocumentAutosaveStateSchema.parse({ ...state, saveStatus: 'saving' });
    const remoteResult = await options.saveRemote({
      expectedVersion: state.serverVersion,
      title: currentTitle,
      contentJson: currentContent,
      citationStyleId: currentStyleId,
      saveReason: 'autosave',
    });

    if (!remoteResult.ok) {
      if (remoteResult.error.code === 'DEPENDENCY_UNAVAILABLE') {
        return persistOfflineFallback();
      }
      state = DocumentAutosaveStateSchema.parse({ ...state, saveStatus: 'error' });
      return state;
    }

    if (remoteResult.value.status === 'conflict') {
      state = DocumentAutosaveStateSchema.parse({
        ...state,
        serverVersion: remoteResult.value.conflict.currentVersion,
        saveStatus: 'conflict',
        conflict: remoteResult.value.conflict,
      });
      return state;
    }

    const savedDoc = remoteResult.value.document;
    currentTitle = savedDoc.title;
    currentContent = savedDoc.contentJson;
    currentStyleId = savedDoc.citationStyleId;
    state = DocumentAutosaveStateSchema.parse({
      ...state,
      serverVersion: savedDoc.version,
      dirty: false,
      saveStatus: 'saved',
      lastSavedAt: savedDoc.updatedAt,
      pendingOfflineDraftId: null,
      conflict: null,
    });
    return state;
  };

  const scheduleAutosave = (): void => {
    cancelDebounce();
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      void flushAutosave();
    }, debounceMs);
  };

  return {
    getState: () => state,

    applyLocalEdit: (nextContent, nextTitle, nextStyleId) => {
      if (isReadOnly) {
        return state;
      }
      currentContent = nextContent;
      if (nextTitle !== undefined) {
        currentTitle = nextTitle;
      }
      if (nextStyleId !== undefined) {
        currentStyleId = nextStyleId;
      }
      state = DocumentAutosaveStateSchema.parse({
        ...state,
        dirty: true,
        saveStatus: state.saveStatus === 'conflict' ? 'conflict' : 'idle',
      });
      scheduleAutosave();
      return state;
    },

    flushAutosave,

    resolveConflictByReload: (serverDoc) => {
      cancelDebounce();
      currentTitle = serverDoc.title;
      currentContent = serverDoc.contentJson;
      currentStyleId = serverDoc.citationStyleId;
      state = DocumentAutosaveStateSchema.parse({
        ...state,
        serverVersion: serverDoc.version,
        dirty: false,
        saveStatus: 'saved',
        lastSavedAt: serverDoc.updatedAt,
        pendingOfflineDraftId: null,
        conflict: null,
      });
      return state;
    },

    dispose: () => {
      cancelDebounce();
    },
  };
}
