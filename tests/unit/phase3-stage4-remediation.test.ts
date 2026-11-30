import {
  type AcademicDocJson,
  type AcademicDocument,
  type DocumentBlockNode,
  type DocumentSnapshot,
  type Reference,
} from '@sunrise/shared';
import { describe, expect, it, vi } from 'vitest';
import { registerCitationRoutes } from '../../apps/api/src/controllers/citation-controller.js';
import { registerDocumentRoutes } from '../../apps/api/src/controllers/document-controller.js';
import { registerDocumentIoRoutes } from '../../apps/api/src/controllers/document-io-controller.js';
import { createApiServer } from '../../apps/api/src/server.js';
import { createInMemoryAuthService } from '../../apps/api/src/services/auth-service.js';
import { createCslFormatterService } from '../../apps/api/src/services/csl-formatter-service.js';
import { renderDocumentToDocxBuffer } from '../../apps/api/src/services/document-export-docx.js';
import { createDocumentExportService } from '../../apps/api/src/services/document-export-service.js';
import { createDocumentImportService } from '../../apps/api/src/services/document-import-service.js';
import {
  createDocumentService,
  createInMemoryDocumentRepository,
  createInMemoryDocumentService,
  type DocumentRepository,
} from '../../apps/api/src/services/document-service.js';
import { createInMemoryFileExplorerService } from '../../apps/api/src/services/file-explorer-service.js';
import {
  createInMemoryDocumentCitationRepository,
  createMentionAutocompleteService,
} from '../../apps/api/src/services/mention-autocomplete-service.js';
import { createInMemoryProjectService } from '../../apps/api/src/services/project-service.js';
import { createInMemoryReferenceService } from '../../apps/api/src/services/reference-service.js';
import {
  academicDocToTipTapContent,
  isAllowedEditorLinkUri,
  isSafeEditorImageSrc,
  parseSelectedCitationStyleId,
} from '../../apps/desktop/src/renderer/editor/tiptap-extensions.js';

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';
const DOC_A = '33333333-3333-4333-8333-333333333333';
const FILE_A = '44444444-4444-4444-8444-444444444444';
const USER_A = '55555555-5555-4555-8555-555555555555';
const REF_A = '66666666-6666-4666-8666-666666666666';
const SAMPLE_ISO = '2026-11-30T11:00:00.000Z';

const VALID_CUSTOM_CSL_XML = `<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
  <info>
    <title>Custom Style</title>
    <id>http://sunrise.research/styles/custom</id>
    <updated>2026-11-30T00:00:00+00:00</updated>
  </info>
  <citation>
    <layout prefix="(" suffix=")" delimiter=", ">
      <text variable="citation-number"/>
    </layout>
  </citation>
  <bibliography>
    <layout>
      <text variable="title"/>
    </layout>
  </bibliography>
</style>`;

const HEALTH_PROBES = {
  checkPostgres: async () => 1,
  checkPgvector: async () => 1,
  checkS3: async () => 1,
};

function buildDocJson(text: string): AcademicDocJson {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

function buildSampleRef(): Reference {
  return {
    id: REF_A,
    projectId: PROJECT_A,
    citeKey: 'smith2024',
    title: 'Robust Citation Processing',
    authors: [{ family: 'Smith', given: 'Jane', displayName: 'Jane Smith', orcid: null }],
    year: 2024,
    journal: 'Sunrise Journal',
    published: '2024-01-01',
    doi: '10.1000/robust-2024',
    url: 'https://doi.org/10.1000/robust-2024',
    abstract: null,
    volume: '1',
    issue: '1',
    pages: '1-10',
    citationCount: 5,
    pdfUrl: null,
    localPdfFileId: null,
    tags: [],
    notes: '',
    sourceProvider: 'manual',
    createdAt: SAMPLE_ISO,
    updatedAt: SAMPLE_ISO,
  };
}

async function setupTwoTenants() {
  const authService = createInMemoryAuthService();
  const alice = await authService.signup({
    email: 'alice-s4@sunrise.edu',
    password: 'StrongPassword!2026',
    displayName: 'Alice',
  });
  const bob = await authService.signup({
    email: 'bob-s4@sunrise.edu',
    password: 'StrongPassword!2026',
    displayName: 'Bob',
  });
  if (!alice.ok || !bob.ok) {
    throw new Error('Failed tenant setup');
  }
  const projectService = createInMemoryProjectService([alice.value.user, bob.value.user]);
  const projA = await projectService.createProject(alice.value.user.id, { name: 'Alpha' });
  const projB = await projectService.createProject(bob.value.user.id, { name: 'Beta' });
  if (!projA.ok || !projB.ok) {
    throw new Error('Failed project setup');
  }
  return {
    authService,
    projectService,
    aliceHeaders: { authorization: `Bearer ${alice.value.tokens.accessToken}` },
    bobHeaders: { authorization: `Bearer ${bob.value.tokens.accessToken}` },
    aliceId: alice.value.user.id,
    projectAId: projA.value.id,
    projectBId: projB.value.id,
  };
}

describe('Phase 3 Stage 4 Audit Remediations (F1-F5 + Obs 1/2/4)', () => {
  it('F1 & Obs 2: prevents built-in/existing CSL overwrites, caps custom styles, blocks DOCTYPE/ENTITY, isolates tenants, and catches engine errors', async () => {
    const csl = createCslFormatterService({ maxCustomStyles: 2 });

    const overwriteBuiltIn = csl.registerStyle({
      id: 'apa-7',
      name: 'Hijacked APA',
      shortLabel: 'APA',
      category: 'author-date',
      xml: VALID_CUSTOM_CSL_XML,
    });
    expect(overwriteBuiltIn.ok).toBe(false);
    if (!overwriteBuiltIn.ok) {
      expect(overwriteBuiltIn.error.code).toBe('FORBIDDEN');
    }

    const doctypePayload = `<!DOCTYPE style [<!ENTITY xxe "boom">]>${VALID_CUSTOM_CSL_XML}`;
    const blockedXxe = csl.registerStyle({
      id: 'xxe-attempt',
      name: 'XXE',
      shortLabel: 'XXE',
      category: 'numeric',
      xml: doctypePayload,
    });
    expect(blockedXxe.ok).toBe(false);
    if (!blockedXxe.ok) {
      expect(blockedXxe.error.code).toBe('VALIDATION_ERROR');
    }

    const first = csl.registerStyle(
      {
        id: 'custom-one',
        name: 'Custom One',
        shortLabel: 'C1',
        category: 'numeric',
        xml: VALID_CUSTOM_CSL_XML,
      },
      PROJECT_A,
    );
    expect(first.ok).toBe(true);

    const duplicate = csl.registerStyle(
      {
        id: 'custom-one',
        name: 'Duplicate One',
        shortLabel: 'C1',
        category: 'numeric',
        xml: VALID_CUSTOM_CSL_XML,
      },
      PROJECT_A,
    );
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.error.code).toBe('CONFLICT');
    }

    const second = csl.registerStyle(
      {
        id: 'custom-two',
        name: 'Custom Two',
        shortLabel: 'C2',
        category: 'numeric',
        xml: VALID_CUSTOM_CSL_XML,
      },
      PROJECT_A,
    );
    expect(second.ok).toBe(true);

    const overCap = csl.registerStyle(
      {
        id: 'custom-three',
        name: 'Custom Three',
        shortLabel: 'C3',
        category: 'numeric',
        xml: VALID_CUSTOM_CSL_XML,
      },
      PROJECT_A,
    );
    expect(overCap.ok).toBe(false);
    if (!overCap.ok) {
      expect(overCap.error.code).toBe('CONFLICT');
    }

    expect(csl.listStyles(PROJECT_B).map((s) => s.id)).not.toContain('custom-one');

    const throwingCsl = createCslFormatterService({
      engineFactory: () => {
        throw new Error('simulated citeproc runtime crash');
      },
    });
    const crashedFormat = throwingCsl.formatDocument({
      styleId: 'apa-7',
      contentJson: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'citation', attrs: { citationId: 'c1', citeKeys: ['smith2024'] } }],
          },
        ],
      },
      references: [buildSampleRef()],
    });
    expect(crashedFormat.ok).toBe(false);
    if (!crashedFormat.ok) {
      expect(crashedFormat.error.code).toBe('VALIDATION_ERROR');
      expect(crashedFormat.error.message).toContain('simulated citeproc runtime crash');
    }

    const { authService, projectService, aliceHeaders, bobHeaders, projectAId } =
      await setupTwoTenants();
    const app = createApiServer(HEALTH_PROBES, '0.1.0');
    const refService = createInMemoryReferenceService();
    const mentionService = createMentionAutocompleteService({
      listProjectReferences: async () => [],
      listProjectFiles: async () => [],
      assertDocumentInProject: async () => true,
      referenceService: refService,
      citationRepository: createInMemoryDocumentCitationRepository(),
    });
    registerCitationRoutes(app, authService, projectService, {
      mentionService,
      cslService: csl,
      listProjectReferences: async () => [],
      assertDocumentInProject: async () => true,
    });
    try {
      const noProjectRes = await app.inject({
        method: 'POST',
        url: '/csl/styles',
        headers: aliceHeaders,
        payload: {
          id: 'global-hijack',
          name: 'Global',
          shortLabel: 'G',
          category: 'numeric',
          xml: VALID_CUSTOM_CSL_XML,
        },
      });
      expect(noProjectRes.statusCode).toBe(400);

      const crossTenantRes = await app.inject({
        method: 'POST',
        url: `/projects/${projectAId}/csl/styles`,
        headers: bobHeaders,
        payload: {
          id: 'bob-style-in-alice',
          name: 'Bob',
          shortLabel: 'B',
          category: 'numeric',
          xml: VALID_CUSTOM_CSL_XML,
        },
      });
      expect(crossTenantRes.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('F2: fails closed (404 / NOT_FOUND) when ownership guards are omitted or sourceFileId is cross-project alongside docxBase64', async () => {
    const editor = { userId: USER_A, role: 'editor' as const };
    const docServiceNoGuard = createInMemoryDocumentService();
    const docWithUnverifiedFile = await docServiceNoGuard.createDocument(editor, {
      projectId: PROJECT_A,
      title: 'Unverified File Link',
      fileId: FILE_A,
    });
    expect(docWithUnverifiedFile.ok).toBe(false);
    if (!docWithUnverifiedFile.ok) {
      expect(docWithUnverifiedFile.error.code).toBe('NOT_FOUND');
    }

    const mentionNoGuard = createMentionAutocompleteService({
      listProjectReferences: async () => [],
      listProjectFiles: async () => [],
      referenceService: createInMemoryReferenceService(),
      citationRepository: createInMemoryDocumentCitationRepository(),
    });
    const syncNoGuard = await mentionNoGuard.syncDocumentCitations(
      editor,
      PROJECT_A,
      DOC_A,
      buildDocJson('hello'),
    );
    expect(syncNoGuard.ok).toBe(false);
    if (!syncNoGuard.ok) {
      expect(syncNoGuard.error.code).toBe('NOT_FOUND');
    }

    const emptyFormatted = {
      styleId: 'apa-7',
      inlineCitations: [],
      bibliography: {
        styleId: 'apa-7',
        heading: 'References',
        entries: [],
        isReadOnly: true as const,
        totalCitedSources: 0,
      },
      unresolvedWarnings: [],
    };
    const validDocxBuf = await renderDocumentToDocxBuffer({
      title: 'Hello',
      contentJson: buildDocJson('Hello'),
      formattedCitations: emptyFormatted,
      includeTitleHeader: true,
      includeBibliography: false,
    });
    const importWithStrictGuard = createDocumentImportService({
      documentService: createInMemoryDocumentService({
        assertFileInProject: async () => false,
      }),
      assertFileInProject: async () => false,
    });
    const crossProjectSourceWithBase64 = await importWithStrictGuard.importDocx(editor, {
      projectId: PROJECT_A,
      title: 'Sneaky Cross Project Source',
      sourceFileId: FILE_A,
      docxBase64: validDocxBuf.toString('base64'),
    });
    expect(crossProjectSourceWithBase64.ok).toBe(false);
    if (!crossProjectSourceWithBase64.ok) {
      expect(crossProjectSourceWithBase64.error.code).toBe('NOT_FOUND');
    }

    const { authService, projectService, aliceHeaders, projectAId } = await setupTwoTenants();
    const app = createApiServer(HEALTH_PROBES, '0.1.0');
    registerDocumentRoutes(app, authService, projectService, docServiceNoGuard);
    registerCitationRoutes(app, authService, projectService, {
      mentionService: mentionNoGuard,
      cslService: createCslFormatterService(),
      listProjectReferences: async () => [],
    });
    registerDocumentIoRoutes(
      app,
      authService,
      projectService,
      createDocumentExportService({
        getDocument: async () => null,
        listProjectReferences: async () => [],
      }),
      importWithStrictGuard,
    );
    try {
      const docFileRes = await app.inject({
        method: 'POST',
        url: `/projects/${projectAId}/documents`,
        headers: aliceHeaders,
        payload: { title: 'No Guard File', fileId: FILE_A },
      });
      expect(docFileRes.statusCode).toBe(404);

      const syncRes = await app.inject({
        method: 'POST',
        url: `/projects/${projectAId}/documents/${DOC_A}/citations/sync`,
        headers: aliceHeaders,
        payload: { contentJson: buildDocJson('test') },
      });
      expect(syncRes.statusCode).toBe(404);

      const importRes = await app.inject({
        method: 'POST',
        url: `/projects/${projectAId}/documents/import/docx`,
        headers: aliceHeaders,
        payload: {
          title: 'No Guard Import',
          sourceFileId: FILE_A,
          docxBase64: validDocxBuf.toString('base64'),
        },
      });
      expect(importRes.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('F3: leaves zero orphan pre_restore snapshots when concurrent restoreSnapshot hits 409 conflict', async () => {
    const baseRepo = createInMemoryDocumentRepository();
    let forceConcurrentRace = false;
    const racingRepo: DocumentRepository = {
      ...baseRepo,
      runInTransaction: async (fn) => fn(racingRepo),
      updateDocumentIfVersionMatches: async (projectId, documentId, expectedVersion, patch) => {
        if (forceConcurrentRace) {
          return null;
        }
        return baseRepo.updateDocumentIfVersionMatches(
          projectId,
          documentId,
          expectedVersion,
          patch,
        );
      },
    };
    const service = createDocumentService(racingRepo);
    const editor = { userId: USER_A, role: 'editor' as const };

    const created = await service.createDocument(editor, {
      projectId: PROJECT_A,
      title: 'Race Test',
      contentJson: buildDocJson('v1'),
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const snap = await service.createSnapshot(editor, {
      projectId: PROJECT_A,
      documentId: created.value.id,
      label: 'Baseline',
    });
    expect(snap.ok).toBe(true);
    if (!snap.ok) {
      return;
    }

    forceConcurrentRace = true;
    const raced = await service.restoreSnapshot(editor, {
      projectId: PROJECT_A,
      documentId: created.value.id,
      snapshotId: snap.value.id,
      expectedVersion: 1,
    });
    expect(raced.ok && raced.value.status === 'conflict').toBe(true);

    const snapsAfter = await service.listSnapshots(editor, PROJECT_A, created.value.id);
    expect(snapsAfter.ok).toBe(true);
    if (snapsAfter.ok) {
      const preRestores = snapsAfter.value.filter(
        (item: DocumentSnapshot) => item.trigger === 'pre_restore',
      );
      expect(preRestores).toHaveLength(0);
      expect(snapsAfter.value).toHaveLength(1);
    }
  });

  it('F4: accepts >1 MiB DOCX import payloads via route bodyLimit and uses metadata-only file checks without readFileBytes', async () => {
    const { authService, projectService, aliceHeaders, aliceId, projectAId } =
      await setupTwoTenants();
    const fileExplorerService = createInMemoryFileExplorerService();
    const readBytesSpy = vi.spyOn(fileExplorerService, 'readFileBytes');

    const uploaded = await fileExplorerService.uploadFile(
      { userId: aliceId, role: 'owner', projectId: projectAId },
      {
        projectId: projectAId,
        parentId: null,
        fileName: 'notes.txt',
        mimeType: 'text/plain',
        sizeBytes: 5,
        contentBase64: Buffer.from('hello').toString('base64'),
      },
    );
    const folder = await fileExplorerService.createFolder(
      { userId: aliceId, role: 'owner', projectId: projectAId },
      { projectId: projectAId, parentId: null, name: 'drafts' },
    );
    if (!uploaded.ok || !folder.ok) {
      throw new Error('Failed file setup');
    }

    const documentService = createInMemoryDocumentService({
      assertFileInProject: (pid, fid) => fileExplorerService.hasNonFolderFileInProject(pid, fid),
    });
    const documentImportService = createDocumentImportService({
      documentService,
      assertFileInProject: (pid, fid) => fileExplorerService.hasNonFolderFileInProject(pid, fid),
    });
    const documentExportService = createDocumentExportService({
      getDocument: async () => null,
      listProjectReferences: async () => [],
    });

    const app = createApiServer(
      HEALTH_PROBES,
      '0.1.0',
      { authService, projectService, fileExplorerService },
      undefined,
      { documentService, documentExportService, documentImportService },
    );

    try {
      const docWithFile = await app.inject({
        method: 'POST',
        url: `/projects/${projectAId}/documents`,
        headers: aliceHeaders,
        payload: { title: 'Metadata Owned File', fileId: uploaded.value.id },
      });
      expect(docWithFile.statusCode).toBe(201);
      expect(readBytesSpy).toHaveBeenCalledTimes(0);

      const docWithFolder = await app.inject({
        method: 'POST',
        url: `/projects/${projectAId}/documents`,
        headers: aliceHeaders,
        payload: { title: 'Reject Folder As File', fileId: folder.value.id },
      });
      expect(docWithFolder.statusCode).toBe(404);
      expect(readBytesSpy).toHaveBeenCalledTimes(0);

      const bigBlocks: DocumentBlockNode[] = [];
      let seed = 0x12345678;
      for (let i = 0; i < 2500; i += 1) {
        let line = '';
        for (let j = 0; j < 75; j += 1) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          line += seed.toString(36) + ' ';
        }
        bigBlocks.push({
          type: 'paragraph',
          content: [{ type: 'text', text: line.trim() }],
        });
      }
      const largeDocxBuf = await renderDocumentToDocxBuffer({
        title: 'Large Manuscript',
        contentJson: { type: 'doc', content: bigBlocks },
        formattedCitations: {
          styleId: 'apa-7',
          inlineCitations: [],
          bibliography: {
            styleId: 'apa-7',
            heading: 'References',
            entries: [],
            isReadOnly: true,
            totalCitedSources: 0,
          },
          unresolvedWarnings: [],
        },
        includeTitleHeader: true,
        includeBibliography: false,
      });
      const largeBase64 = largeDocxBuf.toString('base64');
      expect(Buffer.byteLength(largeBase64, 'utf8')).toBeGreaterThan(1024 * 1024);

      const largeImportRes = await app.inject({
        method: 'POST',
        url: `/projects/${projectAId}/documents/import/docx`,
        headers: aliceHeaders,
        payload: {
          title: 'Large >1 MiB Manuscript',
          docxBase64: largeBase64,
        },
      });
      expect(largeImportRes.statusCode).toBe(201);
    } finally {
      await app.close();
    }
  });

  it('F5, Obs 1 & Obs 4: degrades gracefully on corrupt PNG in PDF export, validates Link/Image URIs, and converts TipTap JSON cleanly', async () => {
    const docWithCorruptPng: AcademicDocument = {
      id: DOC_A,
      projectId: PROJECT_A,
      fileId: null,
      title: 'Corrupt Figure Test',
      contentJson: {
        type: 'doc',
        content: [
          {
            type: 'image',
            attrs: {
              src: `sunrise-file://${FILE_A}`,
              fileId: FILE_A,
              alt: 'Corrupt Chart',
              caption: 'Figure 1: Corrupt PNG fallback',
              widthPx: 320,
            },
          },
        ],
      },
      citationStyleId: 'apa-7',
      version: 1,
      wordCount: 0,
      createdBy: USER_A,
      updatedBy: USER_A,
      createdAt: SAMPLE_ISO,
      updatedAt: SAMPLE_ISO,
    };

    const corruptPngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]);
    const exportService = createDocumentExportService({
      getDocument: async () => docWithCorruptPng,
      listProjectReferences: async () => [],
      readFileBytes: async () => corruptPngBytes,
    });

    const pdfRes = await exportService.exportDocument(
      { userId: USER_A, role: 'editor' },
      { projectId: PROJECT_A, documentId: DOC_A, format: 'pdf' },
    );
    expect(pdfRes.ok).toBe(true);
    if (pdfRes.ok) {
      const header = Buffer.from(pdfRes.value.primaryFile.content, 'base64')
        .subarray(0, 5)
        .toString('ascii');
      expect(header).toBe('%PDF-');
      expect(pdfRes.value.warnings.some((w) => w.includes('Corrupt Chart'))).toBe(true);
    }

    expect(isAllowedEditorLinkUri('https://doi.org/10.1000/test')).toBe(true);
    expect(isAllowedEditorLinkUri('http://example.org/paper')).toBe(true);
    expect(isAllowedEditorLinkUri(`sunrise-file://${FILE_A}`)).toBe(true);
    expect(isAllowedEditorLinkUri('javascript:alert(1)')).toBe(false);
    expect(isAllowedEditorLinkUri('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isAllowedEditorLinkUri('file:///etc/passwd')).toBe(false);
    expect(isSafeEditorImageSrc(`sunrise-file://${FILE_A}`)).toBe(true);
    expect(isSafeEditorImageSrc('javascript:alert(1)')).toBe(false);

    expect(parseSelectedCitationStyleId('ieee')).toBe('ieee');
    expect(parseSelectedCitationStyleId('invalid style!')).toBeNull();

    const converted = academicDocToTipTapContent(docWithCorruptPng.contentJson);
    expect(converted.type).toBe('doc');
    expect(converted.content).toHaveLength(1);
  });
});
