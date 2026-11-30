import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ExportDocumentResponseSchema,
  ImportDocxResponseSchema,
  LatexRenderResultSchema,
  type AcademicDocJson,
  type AcademicDocument,
  type ExportDocumentInput,
  type ExportDocumentResponse,
  type ImportDocxInput,
  type ImportDocxResponse,
  type LatexDisplayMode,
  type LatexRenderResult,
  type ProjectRole,
  type Reference,
  type Result,
} from '@sunrise/shared';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const REF_ID = '33333333-3333-4333-8333-333333333333';
const FILE_FIG_ID = '44444444-4444-4444-8444-444444444444';
const EDITOR_ID = '55555555-5555-4555-8555-555555555555';
const VIEWER_ID = '66666666-6666-4666-8666-666666666666';
const SAMPLE_ISO = '2026-11-30T09:00:00.000Z';

interface IoActor {
  readonly userId: string;
  readonly role: ProjectRole;
}

interface DocumentExportServiceLike {
  readonly exportDocument: (
    actor: IoActor,
    input: ExportDocumentInput,
  ) => Promise<Result<ExportDocumentResponse>>;
}

interface DocumentImportServiceLike {
  readonly importDocx: (
    actor: IoActor,
    input: ImportDocxInput,
  ) => Promise<Result<ImportDocxResponse>>;
}

function hasFunctionProp(value: unknown, key: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    key in value &&
    typeof (value as Record<string, unknown>)[key] === 'function'
  );
}

function buildExportableDocJson(): AcademicDocJson {
  return {
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 1 },
        content: [{ type: 'text', text: 'Experimental Results' }],
      },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'We validate prior findings ' },
          { type: 'citation', attrs: { citationId: 'cit-1', citeKeys: ['smith2024'] } },
          { type: 'text', text: ' with relation ' },
          { type: 'inlineMath', attrs: { latex: 'E = mc^2' } },
          { type: 'text', text: '.' },
        ],
      },
      {
        type: 'blockMath',
        attrs: { latex: '\\sum_{i=1}^{n} x_i^2', label: 'eq:sum' },
      },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableHeader',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Model' }] }],
              },
              {
                type: 'tableHeader',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Accuracy' }] }],
              },
            ],
          },
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Sunrise-v3' }] }],
              },
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: '96.4%' }] }],
              },
            ],
          },
        ],
      },
      {
        type: 'image',
        attrs: {
          src: `sunrise-file://${FILE_FIG_ID}`,
          fileId: FILE_FIG_ID,
          alt: 'Benchmark Curve',
          caption: 'Figure 1: Benchmark Curve',
          widthPx: 480,
        },
      },
      {
        type: 'bibliography',
        attrs: { styleId: 'ieee', readOnly: true },
      },
    ],
  };
}

function buildExportableDocument(): AcademicDocument {
  return {
    id: DOC_ID,
    projectId: PROJECT_ID,
    fileId: null,
    title: 'Sunrise Export Manuscript',
    contentJson: buildExportableDocJson(),
    citationStyleId: 'ieee',
    version: 2,
    wordCount: 16,
    createdBy: EDITOR_ID,
    updatedBy: EDITOR_ID,
    createdAt: SAMPLE_ISO,
    updatedAt: SAMPLE_ISO,
  };
}

function buildExportableReference(): Reference {
  return {
    id: REF_ID,
    projectId: PROJECT_ID,
    citeKey: 'smith2024',
    title: 'Structured Academic Authoring Systems',
    authors: [{ family: 'Smith', given: 'Jane', displayName: 'Jane Smith', orcid: null }],
    year: 2024,
    journal: 'Journal of Scholarly Tools',
    published: '2024-06-01',
    doi: '10.1000/smith-2024',
    url: 'https://doi.org/10.1000/smith-2024',
    abstract: null,
    volume: '14',
    issue: '2',
    pages: '100-115',
    citationCount: 50,
    pdfUrl: null,
    localPdfFileId: null,
    tags: [],
    notes: '',
    sourceProvider: 'openalex',
    createdAt: SAMPLE_ISO,
    updatedAt: SAMPLE_ISO,
  };
}

async function assertExportFormatsAndCounts(
  service: DocumentExportServiceLike,
  editor: IoActor,
): Promise<string> {
  const md = await service.exportDocument(editor, {
    projectId: PROJECT_ID,
    documentId: DOC_ID,
    format: 'markdown',
  });
  expect(md.ok && ExportDocumentResponseSchema.safeParse(md.value).success).toBe(true);
  if (md.ok) {
    expect(md.value.primaryFile.content).toContain('# Experimental Results');
    expect(md.value.primaryFile.content).toContain('$E = mc^2$');
    expect(md.value.primaryFile.content).toContain('[1]');
    expect(md.value.preservedCounts.tables).toBe(1);
    expect(md.value.preservedCounts.equations).toBe(2);
  }

  const latex = await service.exportDocument(editor, {
    projectId: PROJECT_ID,
    documentId: DOC_ID,
    format: 'latex',
  });
  expect(latex.ok && ExportDocumentResponseSchema.safeParse(latex.value).success).toBe(true);
  if (latex.ok) {
    expect(latex.value.primaryFile.fileName.endsWith('.tex')).toBe(true);
    expect(latex.value.primaryFile.content).toContain('\\section{Experimental Results}');
    expect(latex.value.primaryFile.content).toContain('\\cite{smith2024}');
    expect(latex.value.companionFiles.some((f) => f.fileName.endsWith('.bib'))).toBe(true);
  }

  const pdf = await service.exportDocument(editor, {
    projectId: PROJECT_ID,
    documentId: DOC_ID,
    format: 'pdf',
  });
  expect(pdf.ok && ExportDocumentResponseSchema.safeParse(pdf.value).success).toBe(true);
  if (pdf.ok) {
    const header = Buffer.from(pdf.value.primaryFile.content, 'base64')
      .subarray(0, 5)
      .toString('ascii');
    expect(header).toBe('%PDF-');
  }

  const docx = await service.exportDocument(editor, {
    projectId: PROJECT_ID,
    documentId: DOC_ID,
    format: 'docx',
  });
  expect(docx.ok && ExportDocumentResponseSchema.safeParse(docx.value).success).toBe(true);
  if (!docx.ok) {
    return '';
  }
  const zipHeader = Buffer.from(docx.value.primaryFile.content, 'base64')
    .subarray(0, 2)
    .toString('ascii');
  expect(zipHeader).toBe('PK');
  return docx.value.primaryFile.content;
}

describe('Phase 3.4 Live LaTeX equations (KaTeX) and DOCX/PDF/MD/LaTeX import-export acceptance', () => {
  it('renders valid inline and display LaTeX via KaTeX and returns non-crashing syntax-error indicators for invalid LaTeX', async () => {
    const rendererPath = join(REPO_ROOT, 'apps/desktop/src/renderer/editor/katex-renderer.ts');
    expect(
      existsSync(rendererPath),
      'Missing apps/desktop/src/renderer/editor/katex-renderer.ts',
    ).toBe(true);

    const loaded: unknown = await import(pathToFileURL(rendererPath).href);
    expect(hasFunctionProp(loaded, 'renderLatexEquation')).toBe(true);
    if (!hasFunctionProp(loaded, 'renderLatexEquation')) {
      return;
    }

    const render = (
      loaded as {
        readonly renderLatexEquation: (latex: string, mode: LatexDisplayMode) => LatexRenderResult;
      }
    ).renderLatexEquation;

    const validInline = render('E = mc^2', 'inline');
    expect(LatexRenderResultSchema.safeParse(validInline).success).toBe(true);
    expect(validInline.valid).toBe(true);
    if (validInline.valid) {
      expect(validInline.html).toContain('katex');
    }

    const validBlock = render('\\int_0^\\infty e^{-x^2} dx', 'block');
    expect(validBlock.valid).toBe(true);

    const invalid = render('\\frac{1}{', 'inline');
    expect(LatexRenderResultSchema.safeParse(invalid).success).toBe(true);
    expect(invalid.valid).toBe(false);
    if (!invalid.valid) {
      expect(invalid.error.message.length).toBeGreaterThan(0);
      expect(invalid.fallbackText).toBe('\\frac{1}{');
    }
  });

  it('exports documents to PDF, DOCX, Markdown, and LaTeX (.tex + .bib) and round-trips DOCX import into native TipTap JSON', async () => {
    const exportPath = join(REPO_ROOT, 'apps/api/src/services/document-export-service.ts');
    const importPath = join(REPO_ROOT, 'apps/api/src/services/document-import-service.ts');
    expect(existsSync(exportPath), 'Missing apps/api/src/services/document-export-service.ts').toBe(
      true,
    );
    expect(existsSync(importPath), 'Missing apps/api/src/services/document-import-service.ts').toBe(
      true,
    );

    const exportLoaded: unknown = await import(pathToFileURL(exportPath).href);
    const importLoaded: unknown = await import(pathToFileURL(importPath).href);
    expect(hasFunctionProp(exportLoaded, 'createInMemoryDocumentExportService')).toBe(true);
    expect(hasFunctionProp(importLoaded, 'createInMemoryDocumentImportService')).toBe(true);
    if (
      !hasFunctionProp(exportLoaded, 'createInMemoryDocumentExportService') ||
      !hasFunctionProp(importLoaded, 'createInMemoryDocumentImportService')
    ) {
      return;
    }

    const exportService = (
      exportLoaded as {
        readonly createInMemoryDocumentExportService: (seed: {
          readonly documents: readonly AcademicDocument[];
          readonly references: readonly Reference[];
        }) => DocumentExportServiceLike;
      }
    ).createInMemoryDocumentExportService({
      documents: [buildExportableDocument()],
      references: [buildExportableReference()],
    });

    const editor: IoActor = { userId: EDITOR_ID, role: 'editor' };
    const viewer: IoActor = { userId: VIEWER_ID, role: 'viewer' };
    const exportedDocxBase64 = await assertExportFormatsAndCounts(exportService, editor);
    expect(exportedDocxBase64.length).toBeGreaterThan(0);

    const importService = (
      importLoaded as {
        readonly createInMemoryDocumentImportService: () => DocumentImportServiceLike;
      }
    ).createInMemoryDocumentImportService();

    const viewerBlocked = await importService.importDocx(viewer, {
      projectId: PROJECT_ID,
      title: 'Blocked Import',
      docxBase64: exportedDocxBase64,
    });
    expect(viewerBlocked.ok).toBe(false);
    if (!viewerBlocked.ok) {
      expect(viewerBlocked.error.code).toBe('FORBIDDEN');
    }

    const imported = await importService.importDocx(editor, {
      projectId: PROJECT_ID,
      title: 'Imported Manuscript',
      docxBase64: exportedDocxBase64,
    });
    expect(imported.ok && ImportDocxResponseSchema.safeParse(imported.value).success).toBe(true);
    if (imported.ok) {
      expect(imported.value.importedHeadingCount).toBeGreaterThanOrEqual(1);
      expect(imported.value.importedTableCount).toBeGreaterThanOrEqual(1);
    }

    const corrupt = await importService.importDocx(editor, {
      projectId: PROJECT_ID,
      title: 'Corrupt File',
      docxBase64: Buffer.from('not-a-valid-docx').toString('base64'),
    });
    expect(corrupt.ok).toBe(false);
    if (!corrupt.ok) {
      expect(corrupt.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('registers authenticated document import/export HTTP controller routes', async () => {
    const controllerPath = join(REPO_ROOT, 'apps/api/src/controllers/document-io-controller.ts');
    expect(
      existsSync(controllerPath),
      'Missing apps/api/src/controllers/document-io-controller.ts',
    ).toBe(true);
    const loaded: unknown = await import(pathToFileURL(controllerPath).href);
    expect(hasFunctionProp(loaded, 'registerDocumentIoRoutes')).toBe(true);
  });
});
