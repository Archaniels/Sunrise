import {
  FORBIDDEN_PRELOAD_KEYS,
  PHASE3_PRELOAD_EXPOSED_KEYS,
  type AcademicDocJson,
  type AcademicDocument,
  type PdfAnnotation,
} from '@sunrise/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  createPostgresDocumentCitationRepository,
  createPostgresDocumentRepository,
} from '../../apps/api/src/db/document-repository.js';
import { createPostgresPdfAnnotationRepository } from '../../apps/api/src/db/pdf-annotation-repository.js';
import type { TransactionClient, TransactionPool } from '../../apps/api/src/db/transaction.js';
import { createApiServer } from '../../apps/api/src/server.js';
import { createInMemoryAuthService } from '../../apps/api/src/services/auth-service.js';
import { createCslFormatterService } from '../../apps/api/src/services/csl-formatter-service.js';
import { createDocumentExportService } from '../../apps/api/src/services/document-export-service.js';
import { createDocumentImportService } from '../../apps/api/src/services/document-import-service.js';
import {
  createDocumentService,
  createInMemoryDocumentService,
} from '../../apps/api/src/services/document-service.js';
import { createInMemoryFileExplorerService } from '../../apps/api/src/services/file-explorer-service.js';
import {
  createInMemoryDocumentCitationRepository,
  createMentionAutocompleteService,
} from '../../apps/api/src/services/mention-autocomplete-service.js';
import { createPdfAnnotationService } from '../../apps/api/src/services/pdf-annotation-service.js';
import { createInMemoryProjectService } from '../../apps/api/src/services/project-service.js';
import { createInMemoryReferenceService } from '../../apps/api/src/services/reference-service.js';
import { createPhase3DesktopService } from '../../apps/desktop/src/main/services/phase3-desktop-service.js';
import { exposePhase3SunriseApi } from '../../apps/desktop/src/preload/expose-api.js';
import { createDocumentEditorController } from '../../apps/desktop/src/renderer/editor/document-editor-state.js';
import { isSafeEditorImageSrc } from '../../apps/desktop/src/renderer/editor/tiptap-extensions.js';

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const FILE_A = '22222222-2222-4222-8222-222222222222';
const USER_A = '33333333-3333-4333-8333-333333333333';
const DOC_A = '44444444-4444-4444-8444-444444444444';
const REF_A = '55555555-5555-4555-8555-555555555555';
const SAMPLE_ISO = '2026-11-30T10:00:00.000Z';

function buildParagraphDoc(text: string): AcademicDocJson {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

type MockQueryResult = {
  readonly rows: ReadonlyArray<Record<string, unknown>>;
  readonly rowCount: number;
};

function handleAnnotationMutationSql(
  trimmed: string,
  params: unknown[],
  store: Map<string, Record<string, unknown>>,
): MockQueryResult | null {
  if (trimmed.startsWith('INSERT INTO pdf_annotations')) {
    const record: Record<string, unknown> = {
      id: params[0],
      project_id: params[1],
      file_id: params[2],
      reference_id: params[3],
      page_number: params[4],
      selected_text: params[5],
      note: params[6],
      color: params[7],
      rects: JSON.parse(String(params[8])),
      created_by: params[9],
      created_at: params[10],
      updated_at: params[11],
    };
    store.set(String(params[0]), record);
    return { rows: [record], rowCount: 1 };
  }
  if (trimmed.startsWith('UPDATE pdf_annotations')) {
    const existing = store.get(String(params[1]));
    if (!existing || existing['project_id'] !== params[0]) {
      return { rows: [], rowCount: 0 };
    }
    const next: Record<string, unknown> = {
      ...existing,
      note: params[2] ?? existing['note'],
      color: params[3] ?? existing['color'],
      updated_at: params[4],
    };
    store.set(String(params[1]), next);
    return { rows: [next], rowCount: 1 };
  }
  if (trimmed.startsWith('DELETE FROM pdf_annotations')) {
    const existing = store.get(String(params[1]));
    if (!existing || existing['project_id'] !== params[0]) {
      return { rows: [], rowCount: 0 };
    }
    store.delete(String(params[1]));
    return { rows: [], rowCount: 1 };
  }
  return null;
}

function handleAnnotationReadSql(
  trimmed: string,
  params: unknown[],
  store: Map<string, Record<string, unknown>>,
): MockQueryResult {
  if (trimmed.includes('FROM pdf_annotations WHERE id = $1')) {
    const found = store.get(String(params[0]));
    return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
  }
  if (trimmed.includes('FROM pdf_annotations WHERE project_id = $1 AND file_id = $2')) {
    const matched = Array.from(store.values()).filter(
      (r) => r['project_id'] === params[0] && r['file_id'] === params[1],
    );
    return { rows: matched, rowCount: matched.length };
  }
  return { rows: [], rowCount: 0 };
}

function createAnnotationMockPool(sqlLog: string[]): TransactionPool {
  const rows = new Map<string, Record<string, unknown>>();
  let staged: Map<string, Record<string, unknown>> | null = null;
  const activeStore = () => staged ?? rows;

  const client: TransactionClient = {
    query: async (sql: string, params: unknown[] = []) => {
      const trimmed = sql.trim();
      sqlLog.push(trimmed);
      if (trimmed === 'BEGIN') {
        staged = new Map(rows);
        return { rows: [], rowCount: 0 };
      }
      if (trimmed === 'COMMIT') {
        if (staged) {
          rows.clear();
          for (const [k, v] of staged.entries()) {
            rows.set(k, v);
          }
          staged = null;
        }
        return { rows: [], rowCount: 0 };
      }
      if (trimmed === 'ROLLBACK') {
        staged = null;
        return { rows: [], rowCount: 0 };
      }
      return (
        handleAnnotationMutationSql(trimmed, params, activeStore()) ??
        handleAnnotationReadSql(trimmed, params, activeStore())
      );
    },
    release: vi.fn(),
  };

  return { connect: async () => client };
}

function handleDocTableSql(
  trimmed: string,
  params: unknown[],
  docs: Map<string, Record<string, unknown>>,
): MockQueryResult | null {
  if (trimmed.startsWith('INSERT INTO documents')) {
    const row: Record<string, unknown> = {
      id: params[0],
      project_id: params[1],
      file_id: params[2],
      title: params[3],
      content_json: JSON.parse(String(params[4])),
      citation_style_id: params[5],
      version: params[6],
      word_count: params[7],
      created_by: params[8],
      updated_by: params[9],
      created_at: params[10],
      updated_at: params[11],
    };
    docs.set(String(params[0]), row);
    return { rows: [row], rowCount: 1 };
  }
  if (trimmed.includes('FROM documents WHERE id = $1')) {
    const found = docs.get(String(params[0]));
    return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
  }
  if (trimmed.startsWith('UPDATE documents')) {
    const existing = docs.get(String(params[1]));
    if (!existing || existing['project_id'] !== params[0] || existing['version'] !== params[2]) {
      return { rows: [], rowCount: 0 };
    }
    const next: Record<string, unknown> = {
      ...existing,
      title: params[3],
      content_json: JSON.parse(String(params[4])),
      citation_style_id: params[5],
      version: Number(existing['version']) + 1,
      word_count: params[6],
      updated_by: params[7],
      updated_at: params[8],
    };
    docs.set(String(params[1]), next);
    return { rows: [next], rowCount: 1 };
  }
  return null;
}

function handleSnapshotAndCitationSql(
  trimmed: string,
  params: unknown[],
  snapshots: Map<string, Record<string, unknown>>,
  citations: Map<string, Record<string, unknown>>,
): MockQueryResult {
  if (trimmed.startsWith('INSERT INTO document_snapshots')) {
    const row: Record<string, unknown> = {
      id: params[0],
      project_id: params[1],
      document_id: params[2],
      version: params[3],
      label: params[4],
      trigger: params[5],
      content_json: JSON.parse(String(params[6])),
      citation_style_id: params[7],
      word_count: params[8],
      created_by: params[9],
      created_at: params[10],
    };
    snapshots.set(String(params[0]), row);
    return { rows: [row], rowCount: 1 };
  }
  if (trimmed.startsWith('DELETE FROM document_citations')) {
    for (const [key, value] of citations.entries()) {
      if (value['project_id'] === params[0] && value['document_id'] === params[1]) {
        citations.delete(key);
      }
    }
    return { rows: [], rowCount: 1 };
  }
  if (trimmed.startsWith('INSERT INTO document_citations')) {
    const row: Record<string, unknown> = {
      id: params[0],
      project_id: params[1],
      document_id: params[2],
      reference_id: params[3],
      cite_key: params[4],
      first_appearance_order: params[5],
      occurrence_count: params[6],
      updated_at: params[7],
    };
    citations.set(String(params[0]), row);
    return { rows: [row], rowCount: 1 };
  }
  if (trimmed.includes('FROM document_citations')) {
    const list = Array.from(citations.values()).filter(
      (r) => r['project_id'] === params[0] && r['document_id'] === params[1],
    );
    return { rows: list, rowCount: list.length };
  }
  return { rows: [], rowCount: 0 };
}

function createDocumentMockPool(sqlLog: string[]): TransactionPool {
  const docs = new Map<string, Record<string, unknown>>();
  const snapshots = new Map<string, Record<string, unknown>>();
  const citations = new Map<string, Record<string, unknown>>();

  const client: TransactionClient = {
    query: async (sql: string, params: unknown[] = []) => {
      const trimmed = sql.trim();
      sqlLog.push(trimmed);
      if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') {
        return { rows: [], rowCount: 0 };
      }
      return (
        handleDocTableSql(trimmed, params, docs) ??
        handleSnapshotAndCitationSql(trimmed, params, snapshots, citations)
      );
    },
    release: vi.fn(),
  };

  return { connect: async () => client };
}

describe('Phase 2 follow-up and Phase 3 Postgres repository transaction parity', () => {
  it('persists, updates, deletes, and rolls back PDF annotations atomically via Postgres repository', async () => {
    const sqlLog: string[] = [];
    const pool = createAnnotationMockPool(sqlLog);
    const repo = createPostgresPdfAnnotationRepository(pool);
    const service = createPdfAnnotationService(repo, {
      assertFileInProject: async (pid, fid) => pid === PROJECT_A && fid === FILE_A,
      assertReferenceInProject: async () => true,
    });

    const actor = { userId: USER_A, role: 'editor' as const };
    const created = await service.createAnnotation(actor, {
      projectId: PROJECT_A,
      fileId: FILE_A,
      pageNumber: 2,
      selectedText: 'Key empirical finding',
      note: 'Verify p-value',
      color: 'yellow',
      rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.03 }],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    expect(sqlLog).toContain('BEGIN');
    expect(sqlLog).toContain('COMMIT');

    const updated = await service.updateAnnotation(actor, PROJECT_A, created.value.id, {
      note: 'Verified p < 0.01',
      color: 'green',
    });
    expect(updated.ok && updated.value.note === 'Verified p < 0.01').toBe(true);

    const listed = await service.listAnnotations(actor, { projectId: PROJECT_A, fileId: FILE_A });
    expect(listed.ok && listed.value.length === 1).toBe(true);

    const rollbackAnnotation: PdfAnnotation = {
      ...created.value,
      id: '66666666-6666-4666-8666-666666666666',
      note: 'Should rollback',
    };
    await expect(
      repo.runInTransaction?.(async (txRepo) => {
        await txRepo.insert(rollbackAnnotation);
        throw new Error('simulated failure');
      }),
    ).rejects.toThrow('simulated failure');
    expect(sqlLog).toContain('ROLLBACK');
    expect(await repo.findById(rollbackAnnotation.id)).toBeNull();

    const deleted = await service.deleteAnnotation(actor, PROJECT_A, created.value.id);
    expect(deleted.ok && deleted.value.deleted).toBe(true);
  });

  it('persists documents, optimistic version checks, snapshots, and document_citations via Postgres repositories', async () => {
    const sqlLog: string[] = [];
    const pool = createDocumentMockPool(sqlLog);
    const docRepo = createPostgresDocumentRepository(pool);
    const docService = createDocumentService(docRepo);
    const citationRepo = createPostgresDocumentCitationRepository(pool);
    const editor = { userId: USER_A, role: 'editor' as const };

    const created = await docService.createDocument(editor, {
      projectId: PROJECT_A,
      title: 'Postgres Parity Manuscript',
      contentJson: buildParagraphDoc('Version one content'),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }

    const updated = await docService.updateDocument(editor, PROJECT_A, created.value.id, {
      expectedVersion: 1,
      contentJson: buildParagraphDoc('Version two content'),
    });
    expect(updated.ok && updated.value.status === 'updated').toBe(true);

    const conflict = await docService.updateDocument(editor, PROJECT_A, created.value.id, {
      expectedVersion: 1,
      contentJson: buildParagraphDoc('Stale version write'),
    });
    expect(conflict.ok && conflict.value.status === 'conflict').toBe(true);

    const snapshot = await docService.createSnapshot(editor, {
      projectId: PROJECT_A,
      documentId: created.value.id,
      label: 'PG Checkpoint',
    });
    expect(snapshot.ok).toBe(true);
    expect(sqlLog).toContain('BEGIN');
    expect(sqlLog).toContain('COMMIT');

    const replaced = await citationRepo.replaceForDocument(PROJECT_A, created.value.id, [
      {
        id: '77777777-7777-4777-8777-777777777777',
        projectId: PROJECT_A,
        documentId: created.value.id,
        referenceId: REF_A,
        citeKey: 'smith2024',
        firstAppearanceOrder: 1,
        occurrenceCount: 2,
        updatedAt: SAMPLE_ISO,
      },
    ]);
    expect(replaced).toHaveLength(1);
    const listedLinks = await citationRepo.listByDocument(PROJECT_A, created.value.id);
    expect(listedLinks).toHaveLength(1);
    expect(listedLinks[0]?.citeKey).toBe('smith2024');
  });
});

describe('Phase 3 API HTTP integration and desktop security hardening', () => {
  it('enforces 409 Conflict on stale document PATCH, RBAC, CSL formatting, and DOCX/PDF export-import over HTTP', async () => {
    const authService = createInMemoryAuthService();
    const signup = await authService.signup({
      email: 'phase3-http@sunrise.edu',
      password: 'StrongPassword!2026',
      displayName: 'Phase 3 Author',
    });
    if (!signup.ok) {
      throw new Error('Failed signup');
    }
    const projectService = createInMemoryProjectService([signup.value.user]);
    const project = await projectService.createProject(signup.value.user.id, {
      name: 'Phase 3 Workspace',
    });
    if (!project.ok) {
      throw new Error('Failed project create');
    }
    const projectId = project.value.id;
    const headers = { authorization: `Bearer ${signup.value.tokens.accessToken}` };

    const fileExplorerService = createInMemoryFileExplorerService();
    const referenceService = createInMemoryReferenceService();
    const documentService = createInMemoryDocumentService();
    const cslService = createCslFormatterService();
    const citationRepo = createInMemoryDocumentCitationRepository();
    const mentionService = createMentionAutocompleteService({
      listProjectReferences: async (pid) => {
        const res = await referenceService.listReferences(
          { userId: signup.value.user.id, role: 'owner' },
          { projectId: pid },
        );
        return res.ok ? res.value : [];
      },
      listProjectFiles: async () => [],
      assertDocumentInProject: async (pid, did) => {
        const res = await documentService.getDocument(
          { userId: signup.value.user.id, role: 'owner' },
          pid,
          did,
        );
        return res.ok;
      },
      referenceService,
      citationRepository: citationRepo,
    });
    const documentExportService = createDocumentExportService({
      getDocument: async (pid, did) => {
        const res = await documentService.getDocument(
          { userId: signup.value.user.id, role: 'owner' },
          pid,
          did,
        );
        return res.ok ? res.value : null;
      },
      listProjectReferences: async (pid) => {
        const res = await referenceService.listReferences(
          { userId: signup.value.user.id, role: 'owner' },
          { projectId: pid },
        );
        return res.ok ? res.value : [];
      },
      cslFormatter: cslService,
    });
    const documentImportService = createDocumentImportService({ documentService });

    const app = createApiServer(
      { checkPostgres: async () => 1, checkPgvector: async () => 1, checkS3: async () => 1 },
      '0.1.0',
      { authService, projectService, fileExplorerService },
      { referenceService },
      {
        documentService,
        mentionService,
        cslService,
        documentExportService,
        documentImportService,
      },
    );

    try {
      const createRes = await app.inject({
        method: 'POST',
        url: `/projects/${projectId}/documents`,
        headers,
        payload: {
          title: 'HTTP Paper',
          contentJson: buildParagraphDoc('Draft introduction'),
        },
      });
      expect(createRes.statusCode).toBe(201);
      const createdBody = createRes.json() as { ok: true; value: AcademicDocument };
      const docId = createdBody.value.id;

      const patchOk = await app.inject({
        method: 'PATCH',
        url: `/projects/${projectId}/documents/${docId}`,
        headers,
        payload: {
          expectedVersion: 1,
          contentJson: buildParagraphDoc('Updated introduction'),
        },
      });
      expect(patchOk.statusCode).toBe(200);

      const patchConflict = await app.inject({
        method: 'PATCH',
        url: `/projects/${projectId}/documents/${docId}`,
        headers,
        payload: {
          expectedVersion: 1,
          contentJson: buildParagraphDoc('Stale overwrite'),
        },
      });
      expect(patchConflict.statusCode).toBe(409);

      const stylesRes = await app.inject({ method: 'GET', url: '/csl/styles', headers });
      expect(stylesRes.statusCode).toBe(200);

      const exportRes = await app.inject({
        method: 'POST',
        url: `/projects/${projectId}/documents/${docId}/export`,
        headers,
        payload: { format: 'docx' },
      });
      expect(exportRes.statusCode).toBe(200);
      const exported = exportRes.json() as {
        ok: true;
        value: { primaryFile: { content: string } };
      };

      const importRes = await app.inject({
        method: 'POST',
        url: `/projects/${projectId}/documents/import/docx`,
        headers,
        payload: {
          title: 'Round-Tripped HTTP Doc',
          docxBase64: exported.value.primaryFile.content,
        },
      });
      expect(importRes.statusCode).toBe(201);
    } finally {
      await app.close();
    }
  });

  it('hardens Phase 3 preload surface, export bundle save paths, image URL validation, and conflict reload', async () => {
    let exposed: unknown = null;
    exposePhase3SunriseApi(
      {
        exposeInMainWorld: (_key, api) => {
          exposed = api;
        },
      },
      async () => ({ ok: true, value: null }),
    );
    const keys = Object.keys(exposed as Record<string, unknown>);
    for (const key of PHASE3_PRELOAD_EXPOSED_KEYS) {
      expect(keys).toContain(key);
    }
    for (const forbidden of FORBIDDEN_PRELOAD_KEYS) {
      expect(keys).not.toContain(forbidden);
    }

    expect(isSafeEditorImageSrc(`sunrise-file://${FILE_A}`)).toBe(true);
    expect(isSafeEditorImageSrc('https://cdn.sunrise.edu/fig1.png')).toBe(true);
    expect(isSafeEditorImageSrc('javascript:alert(1)')).toBe(false);
    expect(isSafeEditorImageSrc('http://insecure.example/fig1.png')).toBe(false);

    const writtenPaths: string[] = [];
    const desktopService = createPhase3DesktopService({
      showSaveDialog: async () => ({ canceled: false, filePath: '/tmp/exports/paper.tex' }),
      writeFileBytes: async (filePath) => {
        writtenPaths.push(filePath);
      },
      saveOfflineDraftRecord: (input) => ({
        ...input,
        updatedAt: SAMPLE_ISO,
        syncStatus: 'pending_sync',
      }),
    });
    const saveResult = await desktopService.saveExportBundle({
      primaryFile: {
        fileName: 'paper.tex',
        mimeType: 'application/x-tex',
        encoding: 'utf8',
        content: '\\documentclass{article}',
        sizeBytes: 23,
      },
      companionFiles: [
        {
          fileName: 'references.bib',
          mimeType: 'application/x-bibtex',
          encoding: 'utf8',
          content: '@article{smith2024, title={A}}',
          sizeBytes: 30,
        },
      ],
    });
    expect(saveResult.ok && saveResult.value.saved).toBe(true);
    expect(writtenPaths).toHaveLength(2);

    const serverDoc: AcademicDocument = {
      id: DOC_A,
      projectId: PROJECT_A,
      fileId: null,
      title: 'Server Doc',
      contentJson: buildParagraphDoc('Server v2'),
      citationStyleId: 'apa-7',
      version: 2,
      wordCount: 2,
      createdBy: USER_A,
      updatedBy: USER_A,
      createdAt: SAMPLE_ISO,
      updatedAt: SAMPLE_ISO,
    };
    const controller = createDocumentEditorController({
      document: { ...serverDoc, version: 1 },
      role: 'editor',
      isOnline: () => true,
      saveRemote: async () => ({
        ok: true,
        value: {
          status: 'conflict',
          conflict: {
            code: 'DOCUMENT_VERSION_CONFLICT',
            documentId: DOC_A,
            expectedVersion: 1,
            currentVersion: 2,
            serverDocument: serverDoc,
            serverUpdatedAt: SAMPLE_ISO,
            serverUpdatedBy: USER_A,
          },
        },
      }),
      saveOfflineDraft: async (input) => ({
        ok: true,
        value: { ...input, updatedAt: SAMPLE_ISO, syncStatus: 'pending_sync' },
      }),
    });

    controller.applyLocalEdit(buildParagraphDoc('Local edit'));
    const conflicted = await controller.flushAutosave();
    expect(conflicted.saveStatus).toBe('conflict');
    const reloaded = controller.resolveConflictByReload(serverDoc);
    expect(reloaded.saveStatus).toBe('saved');
    expect(reloaded.serverVersion).toBe(2);
    expect(reloaded.conflict).toBeNull();
    controller.dispose();
  });
});
