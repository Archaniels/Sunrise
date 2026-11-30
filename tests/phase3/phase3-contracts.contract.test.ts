import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  AcademicDocJsonSchema,
  AcademicDocumentSchema,
  AUTOSAVE_DEBOUNCE_MS,
  BUILTIN_CSL_STYLES,
  buildDocumentOfflineDraftPayload,
  buildSafeExportBaseName,
  canRoleEditDocuments,
  countDocumentWords,
  CreateDocumentCommentInputSchema,
  CreateDocumentInputSchema,
  createEmptyAcademicDoc,
  DocumentAutosaveStateSchema,
  DocumentCommentAnchorSchema,
  DocumentSnapshotSchema,
  DocumentVersionConflictSchema,
  ExportDocumentInputSchema,
  ExportDocumentResponseSchema,
  extractDocumentCitationOccurrences,
  extractUniqueDocumentCiteKeys,
  FORBIDDEN_PRELOAD_KEYS,
  FormatDocumentCitationsInputSchema,
  FormatDocumentCitationsResponseSchema,
  getExportFileExtension,
  getExportMimeType,
  ImportDocxInputSchema,
  LatexEquationNodeSchema,
  LatexRenderResultSchema,
  MentionAutocompleteResponseSchema,
  MentionQuerySchema,
  parseDocumentOfflineDraftPayload,
  parseLatexDelimiters,
  parseRawCitationTags,
  PHASE3_IPC_CHANNELS,
  PHASE3_PRELOAD_EXPOSED_KEYS,
  Phase3IpcChannelContracts,
  referenceToCslItem,
  RegisterCslStyleInputSchema,
  SaveAndCitePaperInputSchema,
  SaveExportBundleInputSchema,
  serializeCitationAttrsToMarkdown,
  UpdateDocumentInputSchema,
  UpdateDocumentOutcomeSchema,
  validateLatexSyntaxBasics,
  type AcademicDocJson,
  type AcademicDocument,
  type Phase3SunrisePreloadApi,
  type Reference,
} from '@sunrise/shared';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const FILE_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const REF_ID = '55555555-5555-4555-8555-555555555555';
const COMMENT_ID = '66666666-6666-4666-8666-666666666666';
const SAMPLE_ISO = '2026-11-30T09:00:00.000Z';

function buildRichAcademicDoc(): AcademicDocJson {
  return {
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 1 },
        content: [{ type: 'text', text: 'Introduction to Sunrise' }],
      },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Prior work shows strong results ', marks: [{ type: 'bold' }] },
          {
            type: 'citation',
            attrs: {
              citationId: 'cit-1',
              citeKeys: ['smith2024', 'chen2024'],
              locator: 'p. 14',
            },
          },
          { type: 'text', text: ' with energy ' },
          { type: 'inlineMath', attrs: { latex: 'E = mc^2' } },
          { type: 'text', text: ' and figure ' },
          {
            type: 'fileMention',
            attrs: { fileId: FILE_ID, label: 'fig_accuracy.png', kind: 'image' },
          },
        ],
      },
      {
        type: 'blockMath',
        attrs: {
          latex: '\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}',
          label: 'eq:gauss',
        },
      },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableHeader',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Metric' }] }],
              },
              {
                type: 'tableHeader',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Score' }] }],
              },
            ],
          },
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'F1' }] }],
              },
              {
                type: 'tableCell',
                content: [
                  {
                    type: 'paragraph',
                    content: [
                      { type: 'text', text: '0.94 ' },
                      {
                        type: 'citation',
                        attrs: { citationId: 'cit-2', citeKeys: ['smith2024'] },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: 'image',
        attrs: {
          src: `sunrise-file://${FILE_ID}`,
          fileId: FILE_ID,
          alt: 'Accuracy chart',
          caption: 'Figure 1: Model accuracy across benchmarks.',
          widthPx: 640,
        },
      },
      {
        type: 'bibliography',
        attrs: { styleId: 'apa-7', readOnly: true },
      },
    ],
  };
}

function buildSampleDocument(): AcademicDocument {
  const contentJson = buildRichAcademicDoc();
  return {
    id: DOC_ID,
    projectId: PROJECT_ID,
    fileId: FILE_ID,
    title: 'Federated Research Writing in Sunrise',
    contentJson,
    citationStyleId: 'apa-7',
    version: 3,
    wordCount: countDocumentWords(contentJson),
    createdBy: USER_ID,
    updatedBy: USER_ID,
    createdAt: SAMPLE_ISO,
    updatedAt: SAMPLE_ISO,
  };
}

function buildSampleReference(): Reference {
  return {
    id: REF_ID,
    projectId: PROJECT_ID,
    citeKey: 'smith2024',
    title: 'Structured Academic Authoring',
    authors: [{ family: 'Smith', given: 'Jane', displayName: 'Jane Smith', orcid: null }],
    year: 2024,
    journal: 'Journal of Scholarly Tools',
    published: '2024-05-01',
    doi: '10.1000/sunrise-2024',
    url: 'https://doi.org/10.1000/sunrise-2024',
    abstract: 'Abstract text.',
    volume: '9',
    issue: '2',
    pages: '12-29',
    citationCount: 44,
    pdfUrl: 'https://example.org/smith2024.pdf',
    localPdfFileId: FILE_ID,
    tags: ['writing'],
    notes: '',
    sourceProvider: 'openalex',
    createdAt: SAMPLE_ISO,
    updatedAt: SAMPLE_ISO,
  };
}

function collectTypeScriptFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTypeScriptFiles(fullPath));
    } else if (entry.isFile() && extname(entry.name) === '.ts') {
      files.push(fullPath);
    }
  }
  return files;
}

function collectAnyNodes(node: ts.Node, findings: string[]): void {
  if (node.kind === ts.SyntaxKind.AnyKeyword) {
    findings.push(`any:${node.getStart()}`);
  }
  ts.forEachChild(node, (child) => {
    collectAnyNodes(child, findings);
  });
}

function scanStaticHygiene(filePath: string, sourceText: string): string[] {
  const findings: string[] = [];
  const scanner = ts.createScanner(
    ts.ScriptTarget.ES2022,
    false,
    ts.LanguageVariant.Standard,
    sourceText,
  );
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia ||
      token === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      findings.push(`comment:${scanner.getTokenPos()}`);
    }
    token = scanner.scan();
  }
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, true);
  collectAnyNodes(sourceFile, findings);
  return findings;
}

describe('Phase 3.1 Document schema, concurrency, autosave, snapshots, and comments contracts', () => {
  it('validates rich TipTap AcademicDocJson and computes deterministic word counts', () => {
    const empty = createEmptyAcademicDoc();
    expect(AcademicDocJsonSchema.safeParse(empty).success).toBe(true);
    expect(countDocumentWords(empty)).toBe(0);

    const rich = buildRichAcademicDoc();
    expect(AcademicDocJsonSchema.safeParse(rich).success).toBe(true);
    expect(countDocumentWords(rich)).toBe(16);

    const doc = buildSampleDocument();
    expect(AcademicDocumentSchema.safeParse(doc).success).toBe(true);
    expect(AUTOSAVE_DEBOUNCE_MS).toBeGreaterThanOrEqual(500);
  });

  it('rejects unsafe image/link URLs and empty update payloads', () => {
    const unsafeImage = AcademicDocJsonSchema.safeParse({
      type: 'doc',
      content: [
        {
          type: 'image',
          attrs: {
            src: 'javascript:alert(1)',
            fileId: null,
            alt: 'bad',
            caption: null,
            widthPx: null,
          },
        },
      ],
    });
    expect(unsafeImage.success).toBe(false);

    const emptyUpdate = UpdateDocumentInputSchema.safeParse({ expectedVersion: 1 });
    expect(emptyUpdate.success).toBe(false);

    const validCreate = CreateDocumentInputSchema.safeParse({
      projectId: PROJECT_ID,
      title: 'Draft Paper',
    });
    expect(validCreate.success).toBe(true);
  });

  it('validates optimistic concurrency 409 conflict outcome, snapshots, comments, and RBAC', () => {
    const serverDocument = buildSampleDocument();
    const conflict = DocumentVersionConflictSchema.parse({
      code: 'DOCUMENT_VERSION_CONFLICT',
      documentId: DOC_ID,
      expectedVersion: 2,
      currentVersion: 3,
      serverDocument,
      serverUpdatedAt: SAMPLE_ISO,
      serverUpdatedBy: USER_ID,
    });
    expect(UpdateDocumentOutcomeSchema.safeParse({ status: 'conflict', conflict }).success).toBe(
      true,
    );
    expect(
      DocumentAutosaveStateSchema.safeParse({
        projectId: PROJECT_ID,
        documentId: DOC_ID,
        serverVersion: 3,
        dirty: true,
        saveStatus: 'conflict',
        lastSavedAt: SAMPLE_ISO,
        pendingOfflineDraftId: null,
        conflict,
        isReadOnly: false,
      }).success,
    ).toBe(true);

    expect(
      DocumentSnapshotSchema.safeParse({
        id: COMMENT_ID,
        projectId: PROJECT_ID,
        documentId: DOC_ID,
        version: 3,
        label: 'Before Peer Review',
        trigger: 'manual',
        contentJson: serverDocument.contentJson,
        citationStyleId: 'apa-7',
        wordCount: serverDocument.wordCount,
        createdBy: USER_ID,
        createdAt: SAMPLE_ISO,
      }).success,
    ).toBe(true);

    expect(
      DocumentCommentAnchorSchema.safeParse({ from: 20, to: 10, quotedText: 'bad' }).success,
    ).toBe(false);
    expect(
      CreateDocumentCommentInputSchema.safeParse({
        projectId: PROJECT_ID,
        documentId: DOC_ID,
        anchor: { from: 10, to: 24, quotedText: 'strong results' },
        body: 'Clarify dataset size here.',
      }).success,
    ).toBe(true);

    expect(canRoleEditDocuments('owner')).toBe(true);
    expect(canRoleEditDocuments('editor')).toBe(true);
    expect(canRoleEditDocuments('viewer')).toBe(false);
  });

  it('round-trips Phase 1.4 offline draft payloads cleanly and rejects malformed JSON', () => {
    const doc = buildRichAcademicDoc();
    const built = buildDocumentOfflineDraftPayload('Draft', 'ieee', doc, SAMPLE_ISO);
    expect(built.ok).toBe(true);
    if (!built.ok) {
      return;
    }
    const parsed = parseDocumentOfflineDraftPayload(built.value);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.citationStyleId).toBe('ieee');
      expect(parsed.value.title).toBe('Draft');
    }
    expect(parseDocumentOfflineDraftPayload('{not-json').ok).toBe(false);
  });
});

describe('Phase 3.2 & 3.3 Inline @ mentions, [@citekey] parser, and CSL bibliography contracts', () => {
  it('parses single, multi-citation, locator, and suppress-author [@citekey] tags deterministically', () => {
    const text =
      'As shown [@smith2024], corroborated by [see @smith2024, p. 42; @chen2024] and [-@doe2023]. Broken [@] or [not a cite] stays text.';
    const tags = parseRawCitationTags(text);
    expect(tags).toHaveLength(3);
    const [firstTag, secondTag, thirdTag] = tags;
    expect(firstTag?.items).toEqual([
      { citeKey: 'smith2024', prefix: null, suffix: null, locator: null, suppressAuthor: false },
    ]);
    expect(secondTag?.items).toEqual([
      {
        citeKey: 'smith2024',
        prefix: 'see',
        suffix: null,
        locator: 'p. 42',
        suppressAuthor: false,
      },
      { citeKey: 'chen2024', prefix: null, suffix: null, locator: null, suppressAuthor: false },
    ]);
    expect(thirdTag?.items).toEqual([
      { citeKey: 'doe2023', prefix: null, suffix: null, locator: null, suppressAuthor: true },
    ]);

    const serialized = serializeCitationAttrsToMarkdown({
      citationId: 'c1',
      citeKeys: ['smith2024', 'chen2024'],
      prefix: 'see',
      locator: 'p. 42',
    });
    expect(serialized).toBe('[see @smith2024; @chen2024, p. 42]');
  });

  it('extracts citation occurrences and unique citeKeys in document traversal order', () => {
    const doc = buildRichAcademicDoc();
    const occurrences = extractDocumentCitationOccurrences(doc);
    expect(occurrences).toHaveLength(2);
    expect(occurrences[0]?.citationId).toBe('cit-1');
    expect(occurrences[0]?.orderIndex).toBe(1);
    expect(occurrences[1]?.citationId).toBe('cit-2');
    expect(extractUniqueDocumentCiteKeys(doc)).toEqual(['smith2024', 'chen2024']);
  });

  it('validates unified @ mention queries, responses, save-and-cite, and CSL-JSON mapping', () => {
    expect(
      MentionQuerySchema.safeParse({
        projectId: PROJECT_ID,
        query: 'smith',
        includeFederated: true,
      }).success,
    ).toBe(true);
    expect(
      MentionAutocompleteResponseSchema.safeParse({
        query: 'smith',
        references: [
          {
            source: 'project_reference',
            referenceId: REF_ID,
            citeKey: 'smith2024',
            title: 'Structured Academic Authoring',
            authorsSummary: 'Smith et al.',
            year: 2024,
            journal: 'JST',
            hasPdf: true,
            insertToken: '[@smith2024]',
          },
        ],
        files: [
          {
            source: 'project_file',
            fileId: FILE_ID,
            name: 'fig_accuracy.png',
            virtualPath: 'figures/fig_accuracy.png',
            kind: 'image',
            category: 'figures',
            isFigure: true,
          },
        ],
        literature: [],
        warnings: [],
      }).success,
    ).toBe(true);
  });

  it('validates CSL-JSON mapping, built-in and custom styles, formatting responses, and save-and-cite contracts', () => {
    const ref = buildSampleReference();
    const cslItem = referenceToCslItem(ref);
    expect(cslItem.id).toBe('smith2024');
    expect(cslItem.issued?.['date-parts'][0]?.[0]).toBe(2024);
    expect(cslItem['container-title']).toBe('Journal of Scholarly Tools');

    expect(Object.keys(BUILTIN_CSL_STYLES).sort()).toEqual(['apa-7', 'ieee', 'mla-9']);
    expect(
      RegisterCslStyleInputSchema.safeParse({
        id: 'chicago-author-date',
        name: 'Chicago 17th',
        shortLabel: 'Chicago',
        category: 'author-date',
        xml: '<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0"><info/></style>',
      }).success,
    ).toBe(true);
    expect(
      RegisterCslStyleInputSchema.safeParse({
        id: 'bad-style',
        name: 'Bad',
        shortLabel: 'Bad',
        category: 'numeric',
        xml: 'not xml at all',
      }).success,
    ).toBe(false);

    expect(
      FormatDocumentCitationsInputSchema.safeParse({
        projectId: PROJECT_ID,
        styleId: 'ieee',
        contentJson: buildRichAcademicDoc(),
      }).success,
    ).toBe(true);
    expect(
      FormatDocumentCitationsResponseSchema.safeParse({
        styleId: 'ieee',
        inlineCitations: [
          {
            citationId: 'cit-1',
            citeKeys: ['smith2024'],
            formattedText: '[1]',
            formattedHtml: '<span>[1]</span>',
            hasUnresolved: false,
            unresolvedKeys: [],
          },
        ],
        bibliography: {
          styleId: 'ieee',
          heading: 'References',
          entries: [
            {
              referenceId: REF_ID,
              citeKey: 'smith2024',
              orderIndex: 1,
              ieeeNumber: 1,
              formattedText: '[1] J. Smith, "Structured Academic Authoring," 2024.',
              formattedHtml: '<div>[1] J. Smith, "Structured Academic Authoring," 2024.</div>',
            },
          ],
          isReadOnly: true,
          totalCitedSources: 1,
        },
        unresolvedWarnings: [],
      }).success,
    ).toBe(true);

    expect(
      SaveAndCitePaperInputSchema.safeParse({
        projectId: PROJECT_ID,
        documentId: DOC_ID,
        paper: {
          dedupeKey: 'doi:10.1000/sunrise-2024',
          matchedBy: 'doi',
          providers: ['openalex'],
          primaryProvider: 'openalex',
          externalIds: { openalex: 'W1' },
          title: 'Structured Academic Authoring',
          authors: [{ family: 'Smith', given: 'Jane', displayName: 'Jane Smith', orcid: null }],
          year: 2024,
          journal: 'JST',
          published: '2024',
          doi: '10.1000/sunrise-2024',
          url: 'https://doi.org/10.1000/sunrise-2024',
          abstract: null,
          volume: null,
          issue: null,
          pages: null,
          citationCount: 10,
          pdfUrl: null,
          isOpenAccess: false,
          topics: [],
          availableActions: ['open', 'save', 'add_to_project'],
        },
      }).success,
    ).toBe(true);
  });
});

describe('Phase 3.4 LaTeX math, DOCX import, multi-format export, and Phase 3 IPC contracts', () => {
  it('parses inline/block LaTeX delimiters, skips escaped dollars, and catches unbalanced syntax', () => {
    const parsed = parseLatexDelimiters(
      'Price is \\$5, energy $E = mc^2$, and block $$\\sum_{i=1}^n x_i$$ end.',
    );
    expect(parsed.hasUnclosedDelimiter).toBe(false);
    expect(parsed.segments).toHaveLength(2);
    expect(parsed.segments[0]?.mode).toBe('inline');
    expect(parsed.segments[0]?.latex).toBe('E = mc^2');
    expect(parsed.segments[1]?.mode).toBe('block');

    const unclosed = parseLatexDelimiters('Broken $x + 1');
    expect(unclosed.hasUnclosedDelimiter).toBe(true);

    expect(validateLatexSyntaxBasics('\\frac{a}{b}')).toBeNull();
    expect(validateLatexSyntaxBasics('')?.code).toBe('LATEX_EMPTY');
    expect(validateLatexSyntaxBasics('\\frac{1}{')?.code).toBe('LATEX_UNBALANCED_DELIMITERS');
    expect(validateLatexSyntaxBasics('\\begin{align} x=1 \\end{matrix}')?.code).toBe(
      'LATEX_UNBALANCED_DELIMITERS',
    );

    expect(
      LatexEquationNodeSchema.safeParse({ mode: 'inline', latex: 'a^2 + b^2 = c^2' }).success,
    ).toBe(true);
    expect(
      LatexRenderResultSchema.safeParse({
        valid: false,
        mode: 'inline',
        latex: '\\frac{1}{',
        error: {
          code: 'LATEX_UNBALANCED_DELIMITERS',
          message: 'Unclosed brace',
          position: 8,
          token: '{',
        },
        fallbackText: '\\frac{1}{',
      }).success,
    ).toBe(true);
  });

  it('validates DOCX import, multi-format export, and Phase 3 IPC preload isolation contracts', () => {
    expect(ImportDocxInputSchema.safeParse({ projectId: PROJECT_ID }).success).toBe(false);
    expect(
      ImportDocxInputSchema.safeParse({ projectId: PROJECT_ID, sourceFileId: FILE_ID }).success,
    ).toBe(true);
    expect(
      ExportDocumentInputSchema.safeParse({
        projectId: PROJECT_ID,
        documentId: DOC_ID,
        format: 'latex',
      }).success,
    ).toBe(true);

    expect(getExportMimeType('pdf')).toBe('application/pdf');
    expect(getExportMimeType('latex')).toBe('application/x-tex');
    expect(getExportFileExtension('markdown')).toBe('md');
    expect(buildSafeExportBaseName('My Paper: Café & Results!')).toBe('my-paper-cafe-results');
    expect(buildSafeExportBaseName('   ')).toBe('sunrise-document');

    expect(
      ExportDocumentResponseSchema.safeParse({
        documentId: DOC_ID,
        documentVersion: 3,
        format: 'latex',
        styleId: 'ieee',
        primaryFile: {
          fileName: 'manuscript.tex',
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
            content: '@article{smith2024, title={Test}}',
            sizeBytes: 33,
          },
        ],
        preservedCounts: {
          headings: 1,
          tables: 1,
          resolvedCitations: 2,
          unresolvedCitations: 0,
          bibliographyEntries: 1,
          equations: 2,
          figures: 1,
        },
        warnings: [],
      }).success,
    ).toBe(true);

    expect(
      SaveExportBundleInputSchema.safeParse({
        primaryFile: {
          fileName: 'manuscript.pdf',
          mimeType: 'application/pdf',
          encoding: 'base64',
          content: 'JVBERi0xLjQK',
          sizeBytes: 9,
        },
      }).success,
    ).toBe(true);

    const exposedKeys: readonly string[] = PHASE3_PRELOAD_EXPOSED_KEYS;
    for (const forbidden of FORBIDDEN_PRELOAD_KEYS) {
      expect(exposedKeys).not.toContain(forbidden);
    }
    expect(exposedKeys).toContain('editor');
    expect(Object.keys(Phase3IpcChannelContracts)).toContain(
      PHASE3_IPC_CHANNELS.EDITOR_SAVE_EXPORT_BUNDLE,
    );
    expect(Object.keys(Phase3IpcChannelContracts)).toContain(
      PHASE3_IPC_CHANNELS.EDITOR_SYNC_OFFLINE_DRAFT,
    );

    const preloadTypeCheck: keyof Phase3SunrisePreloadApi = 'editor';
    expect(preloadTypeCheck).toBe('editor');
  });

  it('enforces zero comments and zero any keywords across packages/shared/src and tests/phase3', () => {
    const auditedFiles = [
      ...collectTypeScriptFiles(join(REPO_ROOT, 'packages/shared/src')),
      ...collectTypeScriptFiles(join(REPO_ROOT, 'tests/phase3')),
    ];
    expect(auditedFiles.length).toBeGreaterThan(0);
    for (const filePath of auditedFiles) {
      const text = readFileSync(filePath, 'utf8');
      const findings = scanStaticHygiene(filePath, text);
      expect(findings, `Static hygiene violations in ${filePath}: ${findings.join(', ')}`).toEqual(
        [],
      );
    }
  });
});
