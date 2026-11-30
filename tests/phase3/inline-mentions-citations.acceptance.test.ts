import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DocumentCitationSyncResultSchema,
  MentionAutocompleteResponseSchema,
  SaveAndCitePaperResponseSchema,
  type AcademicDocJson,
  type DocumentCitationSyncResult,
  type FederatedPaperResult,
  type MentionAutocompleteResponse,
  type MentionQuery,
  type ProjectRole,
  type Reference,
  type Result,
  type SaveAndCitePaperInput,
  type SaveAndCitePaperResponse,
} from '@sunrise/shared';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const REF_SMITH_ID = '33333333-3333-4333-8333-333333333333';
const FILE_FIG_ID = '44444444-4444-4444-8444-444444444444';
const EDITOR_ID = '55555555-5555-4555-8555-555555555555';
const VIEWER_ID = '66666666-6666-4666-8666-666666666666';
const SAMPLE_ISO = '2026-11-30T09:00:00.000Z';

interface CitationActor {
  readonly userId: string;
  readonly role: ProjectRole;
}

interface MentionAutocompleteServiceLike {
  readonly queryMentions: (
    actor: CitationActor,
    query: MentionQuery,
  ) => Promise<Result<MentionAutocompleteResponse>>;
  readonly saveAndCitePaper: (
    actor: CitationActor,
    input: SaveAndCitePaperInput,
  ) => Promise<Result<SaveAndCitePaperResponse>>;
  readonly parseMarkdownCitationsToDoc: (doc: AcademicDocJson) => AcademicDocJson;
  readonly syncDocumentCitations: (
    actor: CitationActor,
    projectId: string,
    documentId: string,
    doc: AcademicDocJson,
  ) => Promise<Result<DocumentCitationSyncResult>>;
}

interface MentionAutocompleteStateLike {
  readonly isOpen: boolean;
  readonly query: string;
  readonly activeIndex: number;
  readonly results: MentionAutocompleteResponse | null;
}

interface MentionAutocompleteControllerLike {
  readonly getState: () => MentionAutocompleteStateLike;
  readonly open: (query: string) => MentionAutocompleteStateLike;
  readonly setResults: (response: MentionAutocompleteResponse) => MentionAutocompleteStateLike;
  readonly moveSelection: (delta: number) => MentionAutocompleteStateLike;
  readonly close: () => MentionAutocompleteStateLike;
}

function hasFunctionProp(value: unknown, key: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    key in value &&
    typeof (value as Record<string, unknown>)[key] === 'function'
  );
}

function buildSeedReference(): Reference {
  return {
    id: REF_SMITH_ID,
    projectId: PROJECT_ID,
    citeKey: 'smith2024',
    title: 'Neural Citation Grounding',
    authors: [{ family: 'Smith', given: 'Jane', displayName: 'Jane Smith', orcid: null }],
    year: 2024,
    journal: 'Nature Digital Research',
    published: '2024-06-01',
    doi: '10.1038/s41586-024-00010-1',
    url: 'https://doi.org/10.1038/s41586-024-00010-1',
    abstract: null,
    volume: '12',
    issue: '1',
    pages: '1-12',
    citationCount: 95,
    pdfUrl: 'https://example.org/smith2024.pdf',
    localPdfFileId: null,
    tags: ['citations'],
    notes: '',
    sourceProvider: 'openalex',
    createdAt: SAMPLE_ISO,
    updatedAt: SAMPLE_ISO,
  };
}

function buildFederatedCandidate(): FederatedPaperResult {
  return {
    dedupeKey: 'doi:10.1145/3600000.3600001',
    matchedBy: 'doi',
    providers: ['openalex', 'crossref'],
    primaryProvider: 'openalex',
    externalIds: { openalex: 'W999', crossref: '10.1145/3600000.3600001' },
    title: 'Interactive Scholarly Document Editors',
    authors: [{ family: 'Chen', given: 'Wei', displayName: 'Wei Chen', orcid: null }],
    year: 2025,
    journal: 'ACM CHI',
    published: '2025-04-01',
    doi: '10.1145/3600000.3600001',
    url: 'https://doi.org/10.1145/3600000.3600001',
    abstract: 'Unified citation insertion.',
    volume: null,
    issue: null,
    pages: '45-58',
    citationCount: 23,
    pdfUrl: 'https://example.org/chen2025.pdf',
    isOpenAccess: true,
    topics: ['HCI'],
    availableActions: ['open', 'save', 'pdf', 'add_to_project'],
  };
}

describe('Phase 3.2 Inline @ global/citation autocomplete and [@citekey] engine acceptance', () => {
  it('returns unified @ suggestions across project references, project files/figures, and live federated literature', async () => {
    const servicePath = join(REPO_ROOT, 'apps/api/src/services/mention-autocomplete-service.ts');
    expect(
      existsSync(servicePath),
      'Missing apps/api/src/services/mention-autocomplete-service.ts',
    ).toBe(true);

    const loaded: unknown = await import(pathToFileURL(servicePath).href);
    expect(hasFunctionProp(loaded, 'createInMemoryMentionAutocompleteService')).toBe(true);
    if (!hasFunctionProp(loaded, 'createInMemoryMentionAutocompleteService')) {
      return;
    }

    const factory = (
      loaded as {
        readonly createInMemoryMentionAutocompleteService: (seed: {
          readonly references: readonly Reference[];
          readonly files: ReadonlyArray<{
            readonly id: string;
            readonly projectId: string;
            readonly name: string;
            readonly virtualPath: string;
            readonly kind: 'image' | 'pdf';
            readonly category: 'figures' | 'references';
          }>;
          readonly federatedPapers: readonly FederatedPaperResult[];
        }) => MentionAutocompleteServiceLike;
      }
    ).createInMemoryMentionAutocompleteService;

    const service = factory({
      references: [buildSeedReference()],
      files: [
        {
          id: FILE_FIG_ID,
          projectId: PROJECT_ID,
          name: 'fig_accuracy.png',
          virtualPath: 'figures/fig_accuracy.png',
          kind: 'image',
          category: 'figures',
        },
      ],
      federatedPapers: [buildFederatedCandidate()],
    });

    const editor: CitationActor = { userId: EDITOR_ID, role: 'editor' };
    const result = await service.queryMentions(editor, {
      projectId: PROJECT_ID,
      query: 'a',
      includeFederated: true,
      limitPerGroup: 5,
    });
    expect(result.ok && MentionAutocompleteResponseSchema.safeParse(result.value).success).toBe(
      true,
    );
    if (!result.ok) {
      return;
    }
    expect(result.value.references.length).toBeGreaterThanOrEqual(1);
    expect(result.value.files.length).toBeGreaterThanOrEqual(1);
    expect(result.value.literature.length).toBeGreaterThanOrEqual(1);
  });

  it('auto-saves federated literature to project library and inserts citation attrs in one action while blocking viewers', async () => {
    const servicePath = join(REPO_ROOT, 'apps/api/src/services/mention-autocomplete-service.ts');
    expect(existsSync(servicePath)).toBe(true);

    const loaded: unknown = await import(pathToFileURL(servicePath).href);
    expect(hasFunctionProp(loaded, 'createInMemoryMentionAutocompleteService')).toBe(true);
    if (!hasFunctionProp(loaded, 'createInMemoryMentionAutocompleteService')) {
      return;
    }

    const service = (
      loaded as {
        readonly createInMemoryMentionAutocompleteService: (seed: {
          readonly references: readonly Reference[];
          readonly files: readonly [];
          readonly federatedPapers: readonly FederatedPaperResult[];
        }) => MentionAutocompleteServiceLike;
      }
    ).createInMemoryMentionAutocompleteService({
      references: [buildSeedReference()],
      files: [],
      federatedPapers: [buildFederatedCandidate()],
    });

    const editor: CitationActor = { userId: EDITOR_ID, role: 'editor' };
    const viewer: CitationActor = { userId: VIEWER_ID, role: 'viewer' };
    const paper = buildFederatedCandidate();

    const blocked = await service.saveAndCitePaper(viewer, {
      projectId: PROJECT_ID,
      documentId: DOC_ID,
      paper,
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.code).toBe('FORBIDDEN');
    }

    const saved = await service.saveAndCitePaper(editor, {
      projectId: PROJECT_ID,
      documentId: DOC_ID,
      paper,
    });
    expect(saved.ok && SaveAndCitePaperResponseSchema.safeParse(saved.value).success).toBe(true);
    if (saved.ok) {
      expect(saved.value.created).toBe(true);
      expect(saved.value.citationNodeAttrs.citeKeys).toContain(saved.value.reference.citeKey);
    }
  });

  it('parses raw [@citekey] tokens, syncs document_citations on insert/delete, and flags unresolved keys without crashing', async () => {
    const servicePath = join(REPO_ROOT, 'apps/api/src/services/mention-autocomplete-service.ts');
    expect(existsSync(servicePath)).toBe(true);

    const loaded: unknown = await import(pathToFileURL(servicePath).href);
    expect(hasFunctionProp(loaded, 'createInMemoryMentionAutocompleteService')).toBe(true);
    if (!hasFunctionProp(loaded, 'createInMemoryMentionAutocompleteService')) {
      return;
    }

    const service = (
      loaded as {
        readonly createInMemoryMentionAutocompleteService: (seed: {
          readonly references: readonly Reference[];
          readonly files: readonly [];
          readonly federatedPapers: readonly [];
        }) => MentionAutocompleteServiceLike;
      }
    ).createInMemoryMentionAutocompleteService({
      references: [buildSeedReference()],
      files: [],
      federatedPapers: [],
    });

    const rawDoc: AcademicDocJson = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Evidence [@smith2024] and missing [@missing2025].' }],
        },
      ],
    };

    const parsedDoc = service.parseMarkdownCitationsToDoc(rawDoc);
    const editor: CitationActor = { userId: EDITOR_ID, role: 'editor' };

    const firstSync = await service.syncDocumentCitations(editor, PROJECT_ID, DOC_ID, parsedDoc);
    expect(
      firstSync.ok && DocumentCitationSyncResultSchema.safeParse(firstSync.value).success,
    ).toBe(true);
    if (!firstSync.ok) {
      return;
    }
    expect(firstSync.value.syncedLinks).toHaveLength(1);
    expect(firstSync.value.syncedLinks[0]?.referenceId).toBe(REF_SMITH_ID);
    expect(firstSync.value.unresolvedWarnings).toHaveLength(1);
    expect(firstSync.value.unresolvedWarnings[0]?.citeKey).toBe('missing2025');

    const emptyDoc: AcademicDocJson = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Citations removed.' }] }],
    };
    const afterDelete = await service.syncDocumentCitations(editor, PROJECT_ID, DOC_ID, emptyDoc);
    expect(afterDelete.ok).toBe(true);
    if (afterDelete.ok) {
      expect(afterDelete.value.syncedLinks).toHaveLength(0);
      expect(afterDelete.value.removedReferenceIds).toContain(REF_SMITH_ID);
    }
  });

  it('registers authenticated citation/mention HTTP routes and desktop @ autocomplete state controller', async () => {
    const controllerPath = join(REPO_ROOT, 'apps/api/src/controllers/citation-controller.ts');
    expect(
      existsSync(controllerPath),
      'Missing apps/api/src/controllers/citation-controller.ts',
    ).toBe(true);
    const apiLoaded: unknown = await import(pathToFileURL(controllerPath).href);
    expect(hasFunctionProp(apiLoaded, 'registerCitationRoutes')).toBe(true);

    const statePath = join(
      REPO_ROOT,
      'apps/desktop/src/renderer/editor/mention-autocomplete-state.ts',
    );
    expect(
      existsSync(statePath),
      'Missing apps/desktop/src/renderer/editor/mention-autocomplete-state.ts',
    ).toBe(true);
    const uiLoaded: unknown = await import(pathToFileURL(statePath).href);
    expect(hasFunctionProp(uiLoaded, 'createMentionAutocompleteController')).toBe(true);
    if (!hasFunctionProp(uiLoaded, 'createMentionAutocompleteController')) {
      return;
    }

    const controller = (
      uiLoaded as {
        readonly createMentionAutocompleteController: () => MentionAutocompleteControllerLike;
      }
    ).createMentionAutocompleteController();
    expect(controller.open('smith').isOpen).toBe(true);
    expect(controller.close().isOpen).toBe(false);
  });
});
