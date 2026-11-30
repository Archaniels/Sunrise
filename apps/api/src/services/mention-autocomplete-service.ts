import { randomUUID } from 'node:crypto';
import {
  AcademicDocJsonSchema,
  canRoleEditDocuments,
  CitationNodeAttrsSchema,
  DocumentCitationLinkSchema,
  DocumentCitationSyncResultSchema,
  err,
  extractDocumentCitationOccurrences,
  MentionAutocompleteResponseSchema,
  MentionQuerySchema,
  normalizeDoi,
  ok,
  parseRawCitationTags,
  SaveAndCitePaperInputSchema,
  SaveAndCitePaperResponseSchema,
  UnresolvedCitationWarningSchema,
  UuidSchema,
  type AcademicDocJson,
  type ArtifactCategory,
  type DocumentBlockNode,
  type DocumentCitationLink,
  type DocumentCitationSyncResult,
  type DocumentInlineNode,
  type FederatedLiteratureMention,
  type FederatedPaperResult,
  type FileKind,
  type MentionAutocompleteResponse,
  type MentionQuery,
  type ProjectFileMention,
  type ProjectReferenceMention,
  type ProjectRole,
  type ProviderWarning,
  type Reference,
  type Result,
  type SaveAndCitePaperInput,
  type SaveAndCitePaperResponse,
  type UnresolvedCitationWarning,
} from '@sunrise/shared';
import {
  createInMemoryReferenceRepository,
  createReferenceService,
  type ReferenceService,
} from './reference-service.js';

export interface CitationActor {
  readonly userId: string;
  readonly role: ProjectRole;
}

export interface MentionFileItem {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly virtualPath: string;
  readonly kind: FileKind;
  readonly category: ArtifactCategory;
}

export interface DocumentCitationRepository {
  readonly listByDocument: (
    projectId: string,
    documentId: string,
  ) => Promise<DocumentCitationLink[]>;
  readonly replaceForDocument: (
    projectId: string,
    documentId: string,
    links: readonly DocumentCitationLink[],
  ) => Promise<DocumentCitationLink[]>;
  readonly runInTransaction?: <T>(
    fn: (txRepo: DocumentCitationRepository) => Promise<T>,
  ) => Promise<T>;
}

export interface MentionAutocompleteServiceDeps {
  readonly listProjectReferences: (projectId: string) => Promise<readonly Reference[]>;
  readonly listProjectFiles: (projectId: string) => Promise<readonly MentionFileItem[]>;
  readonly assertDocumentInProject?: (projectId: string, documentId: string) => Promise<boolean>;
  readonly searchFederatedLiterature?: (
    query: string,
    limit: number,
  ) => Promise<{
    readonly papers: readonly FederatedPaperResult[];
    readonly warnings: readonly ProviderWarning[];
  }>;
  readonly referenceService: ReferenceService;
  readonly citationRepository: DocumentCitationRepository;
  readonly now?: () => Date;
}

export interface MentionAutocompleteService {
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

export interface InMemoryMentionSeed {
  readonly references: readonly Reference[];
  readonly files: readonly MentionFileItem[];
  readonly federatedPapers: readonly FederatedPaperResult[];
}

function makeDocKey(projectId: string, documentId: string): string {
  return `${projectId}:${documentId}`;
}

export function createInMemoryDocumentCitationRepository(): DocumentCitationRepository {
  const store = new Map<string, DocumentCitationLink[]>();

  return {
    listByDocument: async (projectId, documentId) => [
      ...(store.get(makeDocKey(projectId, documentId)) ?? []),
    ],
    replaceForDocument: async (projectId, documentId, links) => {
      const copied = links.map((link) => ({ ...link }));
      store.set(makeDocKey(projectId, documentId), copied);
      return copied;
    },
  };
}

function formatAuthorsSummary(ref: Reference): string {
  const first = ref.authors[0];
  if (!first) {
    return 'Unknown Author';
  }
  if (ref.authors.length === 1) {
    return first.displayName;
  }
  if (ref.authors.length === 2) {
    const second = ref.authors[1];
    return second ? `${first.family} & ${second.family}` : first.family;
  }
  return `${first.family} et al.`;
}

function matchesReferenceQuery(ref: Reference, needle: string): boolean {
  if (needle.length === 0) {
    return true;
  }
  const fields = [
    ref.citeKey,
    ref.title,
    ref.journal ?? '',
    ref.doi ?? '',
    ref.year !== null ? String(ref.year) : '',
    ...ref.authors.map((a) => `${a.displayName} ${a.family}`),
  ];
  return fields.some((field) => field.toLowerCase().includes(needle));
}

function matchesFileQuery(file: MentionFileItem, needle: string): boolean {
  if (needle.length === 0) {
    return true;
  }
  return (
    file.name.toLowerCase().includes(needle) ||
    file.virtualPath.toLowerCase().includes(needle) ||
    file.category.toLowerCase().includes(needle)
  );
}

function matchesPaperQuery(paper: FederatedPaperResult, needle: string): boolean {
  if (needle.length === 0) {
    return true;
  }
  const fields = [
    paper.title,
    paper.journal ?? '',
    paper.doi ?? '',
    ...paper.authors.map((a) => `${a.displayName} ${a.family}`),
  ];
  return fields.some((field) => field.toLowerCase().includes(needle));
}

function mapProjectReferenceMention(ref: Reference): ProjectReferenceMention {
  return {
    source: 'project_reference',
    referenceId: ref.id,
    citeKey: ref.citeKey,
    title: ref.title,
    authorsSummary: formatAuthorsSummary(ref).slice(0, 320),
    year: ref.year,
    journal: ref.journal,
    hasPdf: ref.localPdfFileId !== null || ref.pdfUrl !== null,
    insertToken: `[@${ref.citeKey}]`,
  };
}

function mapProjectFileMention(file: MentionFileItem): ProjectFileMention {
  return {
    source: 'project_file',
    fileId: file.id,
    name: file.name,
    virtualPath: file.virtualPath,
    kind: file.kind,
    category: file.category,
    isFigure: file.kind === 'image' || file.category === 'figures',
  };
}

function findMatchingReferenceForPaper(
  paper: FederatedPaperResult,
  references: readonly Reference[],
): Reference | null {
  const normalizedPaperDoi = paper.doi ? normalizeDoi(paper.doi) : null;
  if (normalizedPaperDoi) {
    const byDoi = references.find((ref) => ref.doi === normalizedPaperDoi);
    if (byDoi) {
      return byDoi;
    }
  }
  const loweredTitle = paper.title.trim().toLowerCase();
  return (
    references.find(
      (ref) => ref.title.trim().toLowerCase() === loweredTitle && ref.year === paper.year,
    ) ?? null
  );
}

function buildFederatedMentions(
  papers: readonly FederatedPaperResult[],
  references: readonly Reference[],
  limit: number,
): FederatedLiteratureMention[] {
  return papers.slice(0, limit).map((paper) => {
    const existing = findMatchingReferenceForPaper(paper, references);
    return {
      source: 'federated_literature',
      paper,
      alreadyInLibrary: existing !== null,
      existingReferenceId: existing ? existing.id : null,
    };
  });
}

function pushTextSegment(
  output: DocumentInlineNode[],
  text: string,
  marks: Extract<DocumentInlineNode, { readonly type: 'text' }>['marks'],
): void {
  if (text.length === 0) {
    return;
  }
  output.push(marks ? { type: 'text', text, marks } : { type: 'text', text });
}

function buildCitationNodeFromTag(
  tag: ReturnType<typeof parseRawCitationTags>[number],
  citationId: string,
): Extract<DocumentInlineNode, { readonly type: 'citation' }> {
  const firstItem = tag.items[0];
  const lastItem = tag.items[tag.items.length - 1];
  return {
    type: 'citation',
    attrs: CitationNodeAttrsSchema.parse({
      citationId,
      citeKeys: tag.items.map((item) => item.citeKey),
      prefix: firstItem?.prefix ?? null,
      suffix: lastItem?.suffix ?? null,
      locator: lastItem?.locator ?? null,
      suppressAuthor: firstItem?.suppressAuthor ?? false,
      rawToken: tag.raw,
    }),
  };
}

function splitTextNodeWithRawCitations(
  node: Extract<DocumentInlineNode, { readonly type: 'text' }>,
  counter: { value: number },
): DocumentInlineNode[] {
  const tags = parseRawCitationTags(node.text);
  if (tags.length === 0) {
    return [node];
  }
  const output: DocumentInlineNode[] = [];
  let cursor = 0;
  for (const tag of tags) {
    if (tag.startIndex > cursor) {
      pushTextSegment(output, node.text.slice(cursor, tag.startIndex), node.marks);
    }
    counter.value += 1;
    output.push(buildCitationNodeFromTag(tag, `cit-${counter.value}`));
    cursor = tag.endIndex;
  }
  pushTextSegment(output, node.text.slice(cursor), node.marks);
  return output;
}

function transformInlineNodes(
  nodes: ReadonlyArray<DocumentInlineNode> | undefined,
  counter: { value: number },
): DocumentInlineNode[] | undefined {
  if (!nodes) {
    return undefined;
  }
  const transformed: DocumentInlineNode[] = [];
  for (const node of nodes) {
    if (node.type === 'text') {
      transformed.push(...splitTextNodeWithRawCitations(node, counter));
    } else {
      transformed.push(node);
    }
  }
  return transformed;
}

function transformBlockNode(
  block: DocumentBlockNode,
  counter: { value: number },
): DocumentBlockNode {
  if (block.type === 'paragraph') {
    const content = transformInlineNodes(block.content, counter);
    return content !== undefined ? { type: 'paragraph', content } : { type: 'paragraph' };
  }
  if (block.type === 'heading') {
    const content = transformInlineNodes(block.content, counter);
    return content !== undefined
      ? { type: 'heading', attrs: block.attrs, content }
      : { type: 'heading', attrs: block.attrs };
  }
  if (block.type === 'blockquote') {
    return {
      type: 'blockquote',
      content: block.content.map((child) => transformBlockNode(child, counter)),
    };
  }
  if (block.type === 'bulletList') {
    return {
      type: 'bulletList',
      content: block.content.map((item) => ({
        type: 'listItem',
        content: item.content.map((child) => transformBlockNode(child, counter)),
      })),
    };
  }
  if (block.type === 'orderedList') {
    return {
      type: 'orderedList',
      ...(block.attrs !== undefined ? { attrs: block.attrs } : {}),
      content: block.content.map((item) => ({
        type: 'listItem',
        content: item.content.map((child) => transformBlockNode(child, counter)),
      })),
    };
  }
  if (block.type === 'table') {
    return {
      type: 'table',
      content: block.content.map((row) => ({
        type: 'tableRow',
        content: row.content.map((cell) => ({
          type: cell.type,
          ...(cell.attrs !== undefined ? { attrs: cell.attrs } : {}),
          content: cell.content.map((child) => transformBlockNode(child, counter)),
        })),
      })),
    };
  }
  return block;
}

export function parseMarkdownCitationsToDoc(doc: AcademicDocJson): AcademicDocJson {
  const counter = { value: 0 };
  return AcademicDocJsonSchema.parse({
    type: 'doc',
    content: doc.content.map((block) => transformBlockNode(block, counter)),
  });
}

function resolveSyncedLinksAndWarnings(
  projectId: string,
  documentId: string,
  doc: AcademicDocJson,
  references: readonly Reference[],
  nowIso: string,
): {
  readonly links: DocumentCitationLink[];
  readonly unresolvedWarnings: UnresolvedCitationWarning[];
} {
  const byCiteKey = new Map<string, Reference>();
  for (const ref of references) {
    byCiteKey.set(ref.citeKey.toLowerCase(), ref);
  }
  const occurrences = extractDocumentCitationOccurrences(doc);
  const resolvedOrder = new Map<
    string,
    { readonly reference: Reference; readonly firstOrder: number; count: number }
  >();
  const unresolvedWarnings: UnresolvedCitationWarning[] = [];
  let appearanceCounter = 0;

  for (const occ of occurrences) {
    for (const key of occ.citeKeys) {
      const ref = byCiteKey.get(key.toLowerCase());
      if (!ref) {
        unresolvedWarnings.push(
          UnresolvedCitationWarningSchema.parse({
            citationId: occ.citationId,
            citeKey: key,
            code: 'UNRESOLVED_CITEKEY',
            message: `Reference with citeKey "${key}" was not found in project library`,
            fallbackDisplay: `[@${key}]`,
          }),
        );
        continue;
      }
      const existing = resolvedOrder.get(ref.id);
      if (existing) {
        existing.count += 1;
      } else {
        appearanceCounter += 1;
        resolvedOrder.set(ref.id, {
          reference: ref,
          firstOrder: appearanceCounter,
          count: 1,
        });
      }
    }
  }

  const links = Array.from(resolvedOrder.values())
    .sort((a, b) => a.firstOrder - b.firstOrder)
    .map((entry) =>
      DocumentCitationLinkSchema.parse({
        id: randomUUID(),
        projectId,
        documentId,
        referenceId: entry.reference.id,
        citeKey: entry.reference.citeKey,
        firstAppearanceOrder: entry.firstOrder,
        occurrenceCount: entry.count,
        updatedAt: nowIso,
      }),
    );

  return { links, unresolvedWarnings };
}

function executeInCitationTransaction<T>(
  repo: DocumentCitationRepository,
  fn: (txRepo: DocumentCitationRepository) => Promise<T>,
): Promise<T> {
  if (repo.runInTransaction) {
    return repo.runInTransaction(fn);
  }
  return fn(repo);
}

async function verifyDocumentOwnership(
  assertDocumentInProject: MentionAutocompleteServiceDeps['assertDocumentInProject'],
  projectId: string,
  documentId: string,
): Promise<Result<true>> {
  if (!assertDocumentInProject) {
    return err({ code: 'NOT_FOUND', message: 'Document not found in this project' });
  }
  const owned = await assertDocumentInProject(projectId, documentId);
  if (!owned) {
    return err({ code: 'NOT_FOUND', message: 'Document not found in this project' });
  }
  return ok(true);
}

function createInMemoryDocumentOwnershipBinder(): (
  projectId: string,
  documentId: string,
) => Promise<boolean> {
  const owners = new Map<string, string>();
  return async (projectId: string, documentId: string): Promise<boolean> => {
    const existing = owners.get(documentId);
    if (existing === undefined) {
      owners.set(documentId, projectId);
      return true;
    }
    return existing === projectId;
  };
}

export function createMentionAutocompleteService(
  deps: MentionAutocompleteServiceDeps,
): MentionAutocompleteService {
  const now = deps.now ?? (() => new Date());

  return {
    queryMentions: async (_actor, query): Promise<Result<MentionAutocompleteResponse>> => {
      const parsed = MentionQuerySchema.safeParse(query);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid mention autocomplete query',
        });
      }
      const needle = parsed.data.query.toLowerCase();
      const [projectRefs, projectFiles] = await Promise.all([
        deps.listProjectReferences(parsed.data.projectId),
        deps.listProjectFiles(parsed.data.projectId),
      ]);

      const references = projectRefs
        .filter((ref) => matchesReferenceQuery(ref, needle))
        .slice(0, parsed.data.limitPerGroup)
        .map(mapProjectReferenceMention);

      const files = projectFiles
        .filter((file) => matchesFileQuery(file, needle))
        .slice(0, parsed.data.limitPerGroup)
        .map(mapProjectFileMention);

      let literature: FederatedLiteratureMention[] = [];
      let warnings: ProviderWarning[] = [];
      if (parsed.data.includeFederated && deps.searchFederatedLiterature) {
        const fed = await deps.searchFederatedLiterature(
          parsed.data.query,
          parsed.data.limitPerGroup,
        );
        literature = buildFederatedMentions(fed.papers, projectRefs, parsed.data.limitPerGroup);
        warnings = [...fed.warnings];
      }

      return ok(
        MentionAutocompleteResponseSchema.parse({
          query: parsed.data.query,
          references,
          files,
          literature,
          warnings,
        }),
      );
    },

    saveAndCitePaper: async (actor, input): Promise<Result<SaveAndCitePaperResponse>> => {
      if (!canRoleEditDocuments(actor.role)) {
        return err({ code: 'FORBIDDEN', message: 'Insufficient role to save and cite papers' });
      }
      const parsed = SaveAndCitePaperInputSchema.safeParse(input);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid save-and-cite payload',
        });
      }
      const docOwnership = await verifyDocumentOwnership(
        deps.assertDocumentInProject,
        parsed.data.projectId,
        parsed.data.documentId,
      );
      if (!docOwnership.ok) {
        return docOwnership;
      }
      const paper = parsed.data.paper;
      const createOutcome = await deps.referenceService.createReference(actor, {
        projectId: parsed.data.projectId,
        title: paper.title,
        authors: paper.authors,
        year: paper.year,
        journal: paper.journal,
        published: paper.published,
        doi: paper.doi,
        url: paper.url,
        abstract: paper.abstract,
        volume: paper.volume,
        issue: paper.issue,
        pages: paper.pages,
        citationCount: paper.citationCount,
        pdfUrl: paper.pdfUrl,
        sourceProvider: paper.primaryProvider,
        onDuplicate: parsed.data.onDuplicate,
      });
      if (!createOutcome.ok) {
        return createOutcome;
      }
      const reference =
        createOutcome.value.status === 'conflict'
          ? createOutcome.value.conflict.existingReference
          : createOutcome.value.reference;
      const citationNodeAttrs = CitationNodeAttrsSchema.parse({
        citationId: `cit-${randomUUID().slice(0, 8)}`,
        citeKeys: [reference.citeKey],
        rawToken: `[@${reference.citeKey}]`,
      });
      return ok(
        SaveAndCitePaperResponseSchema.parse({
          reference,
          created: createOutcome.value.status === 'created',
          citationNodeAttrs,
        }),
      );
    },

    parseMarkdownCitationsToDoc,

    syncDocumentCitations: async (
      actor,
      projectId,
      documentId,
      doc,
    ): Promise<Result<DocumentCitationSyncResult>> => {
      if (!canRoleEditDocuments(actor.role)) {
        return err({ code: 'FORBIDDEN', message: 'Insufficient role to sync document citations' });
      }
      if (!UuidSchema.safeParse(projectId).success || !UuidSchema.safeParse(documentId).success) {
        return err({ code: 'VALIDATION_ERROR', message: 'Invalid projectId or documentId' });
      }
      const parsedDoc = AcademicDocJsonSchema.safeParse(doc);
      if (!parsedDoc.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsedDoc.error.issues[0]?.message ?? 'Invalid AcademicDocJson payload',
        });
      }
      const docOwnership = await verifyDocumentOwnership(
        deps.assertDocumentInProject,
        projectId,
        documentId,
      );
      if (!docOwnership.ok) {
        return docOwnership;
      }
      const projectRefs = await deps.listProjectReferences(projectId);
      const { links, unresolvedWarnings } = resolveSyncedLinksAndWarnings(
        projectId,
        documentId,
        parsedDoc.data,
        projectRefs,
        now().toISOString(),
      );

      return executeInCitationTransaction(deps.citationRepository, async (txRepo) => {
        const previous = await txRepo.listByDocument(projectId, documentId);
        const prevRefIds = new Set(previous.map((item) => item.referenceId));
        const nextRefIds = new Set(links.map((item) => item.referenceId));
        const addedReferenceIds = links
          .filter((item) => !prevRefIds.has(item.referenceId))
          .map((item) => item.referenceId);
        const removedReferenceIds = previous
          .filter((item) => !nextRefIds.has(item.referenceId))
          .map((item) => item.referenceId);

        const syncedLinks = await txRepo.replaceForDocument(projectId, documentId, links);
        return ok(
          DocumentCitationSyncResultSchema.parse({
            documentId,
            syncedLinks,
            addedReferenceIds,
            removedReferenceIds,
            unresolvedWarnings,
          }),
        );
      });
    },
  };
}

export function createInMemoryMentionAutocompleteService(
  seed: InMemoryMentionSeed,
): MentionAutocompleteService {
  const refRepo = createInMemoryReferenceRepository();
  const refService = createReferenceService(refRepo);
  const citationRepo = createInMemoryDocumentCitationRepository();
  const initialized = Promise.all(seed.references.map((ref) => refRepo.save(ref)));

  return createMentionAutocompleteService({
    listProjectReferences: async (projectId) => {
      await initialized;
      return refRepo.listByProject(projectId);
    },
    listProjectFiles: async (projectId) =>
      seed.files.filter((file) => file.projectId === projectId),
    assertDocumentInProject: createInMemoryDocumentOwnershipBinder(),
    searchFederatedLiterature: async (query, limit) => {
      const needle = query.trim().toLowerCase();
      const matched = seed.federatedPapers
        .filter((paper) => matchesPaperQuery(paper, needle))
        .slice(0, limit);
      return { papers: matched, warnings: [] };
    },
    referenceService: refService,
    citationRepository: citationRepo,
  });
}
