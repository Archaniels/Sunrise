import { z } from 'zod';
import { UuidSchema } from '../auth/contracts.js';
import {
  AcademicDocJsonSchema,
  BUILTIN_CSL_STYLE_IDS,
  CitationNodeAttrsSchema,
  CslStyleIdSchema,
  type AcademicDocJson,
  type BuiltinCslStyleId,
  type CitationNodeAttrs,
  type DocumentBlockNode,
  type DocumentInlineNode,
} from '../documents/contracts.js';
import {
  ArtifactCategorySchema,
  FileKindSchema,
  SafeVirtualPathSchema,
} from '../files/contracts.js';
import { FederatedPaperResultSchema, ProviderWarningSchema } from '../literature/contracts.js';
import {
  CiteKeySchema,
  DuplicateReferenceResolutionSchema,
  ReferenceSchema,
  type Reference,
} from '../references/contracts.js';

export const MENTION_SOURCES = [
  'project_reference',
  'project_file',
  'federated_literature',
] as const;

export const MentionSourceSchema = z.enum(MENTION_SOURCES);

export type MentionSource = z.infer<typeof MentionSourceSchema>;

export const MentionQuerySchema = z.object({
  projectId: UuidSchema,
  documentId: UuidSchema.optional(),
  query: z.string().trim().max(200),
  includeFederated: z.boolean().default(false),
  limitPerGroup: z.number().int().min(1).max(25).default(8),
});

export type MentionQuery = z.input<typeof MentionQuerySchema>;

export const ProjectReferenceMentionSchema = z.object({
  source: z.literal('project_reference'),
  referenceId: UuidSchema,
  citeKey: CiteKeySchema,
  title: z.string().trim().min(1).max(1000),
  authorsSummary: z.string().trim().min(1).max(320),
  year: z.number().int().min(1450).max(2100).nullable(),
  journal: z.string().trim().max(500).nullable(),
  hasPdf: z.boolean(),
  insertToken: z.string().min(4).max(100),
});

export type ProjectReferenceMention = z.infer<typeof ProjectReferenceMentionSchema>;

export const ProjectFileMentionSchema = z.object({
  source: z.literal('project_file'),
  fileId: UuidSchema,
  name: z.string().trim().min(1).max(255),
  virtualPath: SafeVirtualPathSchema,
  kind: FileKindSchema,
  category: ArtifactCategorySchema,
  isFigure: z.boolean(),
});

export type ProjectFileMention = z.infer<typeof ProjectFileMentionSchema>;

export const FederatedLiteratureMentionSchema = z.object({
  source: z.literal('federated_literature'),
  paper: FederatedPaperResultSchema,
  alreadyInLibrary: z.boolean(),
  existingReferenceId: UuidSchema.nullable(),
});

export type FederatedLiteratureMention = z.infer<typeof FederatedLiteratureMentionSchema>;

export const MentionSuggestionItemSchema = z.discriminatedUnion('source', [
  ProjectReferenceMentionSchema,
  ProjectFileMentionSchema,
  FederatedLiteratureMentionSchema,
]);

export type MentionSuggestionItem = z.infer<typeof MentionSuggestionItemSchema>;

export const MentionAutocompleteResponseSchema = z.object({
  query: z.string().max(200),
  references: z.array(ProjectReferenceMentionSchema),
  files: z.array(ProjectFileMentionSchema),
  literature: z.array(FederatedLiteratureMentionSchema),
  warnings: z.array(ProviderWarningSchema),
});

export type MentionAutocompleteResponse = z.infer<typeof MentionAutocompleteResponseSchema>;

export const SaveAndCitePaperInputSchema = z.object({
  projectId: UuidSchema,
  documentId: UuidSchema,
  paper: FederatedPaperResultSchema,
  onDuplicate: DuplicateReferenceResolutionSchema.default('merge'),
});

export type SaveAndCitePaperInput = z.input<typeof SaveAndCitePaperInputSchema>;

export const SaveAndCitePaperResponseSchema = z.object({
  reference: ReferenceSchema,
  created: z.boolean(),
  citationNodeAttrs: CitationNodeAttrsSchema,
});

export type SaveAndCitePaperResponse = z.infer<typeof SaveAndCitePaperResponseSchema>;

export const ParsedCitationItemSchema = z.object({
  citeKey: CiteKeySchema,
  prefix: z.string().max(200).nullable(),
  suffix: z.string().max(200).nullable(),
  locator: z.string().max(120).nullable(),
  suppressAuthor: z.boolean(),
});

export type ParsedCitationItem = z.infer<typeof ParsedCitationItemSchema>;

export const ParsedCitationTagSchema = z.object({
  raw: z.string().min(4).max(1000),
  startIndex: z.number().int().min(0),
  endIndex: z.number().int().min(1),
  items: z.array(ParsedCitationItemSchema).min(1).max(20),
});

export type ParsedCitationTag = z.infer<typeof ParsedCitationTagSchema>;

const RAW_BRACKET_CITATION_REGEX = /\[([^\[\]\n]{3,600})\]/g;
const SINGLE_CITATION_PART_REGEX = /^(.*?)(-?)@([A-Za-z][A-Za-z0-9_.:-]{1,79})(?:,\s*([^;]+))?$/;
const LOCATOR_PREFIX_REGEX = /^(?:pp?\.|ch\.|sec\.|fig\.|eq\.|vol\.)\s*\S+/i;

function splitLocatorAndSuffix(trailing: string | undefined): {
  readonly locator: string | null;
  readonly suffix: string | null;
} {
  if (!trailing) {
    return { locator: null, suffix: null };
  }
  const trimmed = trailing.trim();
  if (trimmed.length === 0) {
    return { locator: null, suffix: null };
  }
  if (LOCATOR_PREFIX_REGEX.test(trimmed)) {
    return { locator: trimmed.slice(0, 120), suffix: null };
  }
  return { locator: null, suffix: trimmed.slice(0, 200) };
}

function parseSingleCitationSegment(segment: string): ParsedCitationItem | null {
  const trimmed = segment.trim();
  const match = SINGLE_CITATION_PART_REGEX.exec(trimmed);
  if (!match) {
    return null;
  }
  const rawPrefix = match[1]?.trim() ?? '';
  const suppressAuthor = match[2] === '-';
  const rawCiteKey = match[3] ?? '';
  const validKey = CiteKeySchema.safeParse(rawCiteKey);
  if (!validKey.success) {
    return null;
  }
  const { locator, suffix } = splitLocatorAndSuffix(match[4]);
  return {
    citeKey: validKey.data,
    prefix: rawPrefix.length > 0 ? rawPrefix.slice(0, 200) : null,
    suffix,
    locator,
    suppressAuthor,
  };
}

function parseBracketCitationItems(inner: string): ParsedCitationItem[] | null {
  if (!inner.includes('@')) {
    return null;
  }
  const parts = inner.split(';');
  if (parts.length === 0 || parts.length > 20) {
    return null;
  }
  const parsedItems: ParsedCitationItem[] = [];
  for (const part of parts) {
    const item = parseSingleCitationSegment(part);
    if (item === null) {
      return null;
    }
    parsedItems.push(item);
  }
  return parsedItems;
}

export function parseRawCitationTags(text: string): ParsedCitationTag[] {
  const results: ParsedCitationTag[] = [];
  const regex = new RegExp(RAW_BRACKET_CITATION_REGEX.source, 'g');
  let match = regex.exec(text);
  while (match !== null) {
    const inner = match[1];
    const items = inner !== undefined ? parseBracketCitationItems(inner) : null;
    if (items !== null && items.length > 0) {
      results.push({
        raw: match[0],
        startIndex: match.index,
        endIndex: match.index + match[0].length,
        items,
      });
    }
    match = regex.exec(text);
  }
  return results;
}

export function serializeCitationAttrsToMarkdown(attrs: CitationNodeAttrs): string {
  const suppressPrefix = attrs.suppressAuthor === true ? '-' : '';
  const prefix = attrs.prefix ? `${attrs.prefix.trim()} ` : '';
  const locator = attrs.locator ? `, ${attrs.locator.trim()}` : '';
  const suffix = attrs.suffix ? `, ${attrs.suffix.trim()}` : '';
  const tokens = attrs.citeKeys.map((key, index) => {
    const lead = index === 0 ? `${prefix}${suppressPrefix}@${key}` : `@${key}`;
    const tail = index === attrs.citeKeys.length - 1 ? `${locator}${suffix}` : '';
    return `${lead}${tail}`;
  });
  return `[${tokens.join('; ')}]`;
}

export const DocumentCitationOccurrenceSchema = z.object({
  citationId: z.string().trim().min(1).max(128),
  citeKeys: z.array(CiteKeySchema).min(1).max(20),
  orderIndex: z.number().int().min(1),
  prefix: z.string().max(200).nullable(),
  suffix: z.string().max(200).nullable(),
  locator: z.string().max(120).nullable(),
  suppressAuthor: z.boolean(),
});

export type DocumentCitationOccurrence = z.infer<typeof DocumentCitationOccurrenceSchema>;

function collectInlineCitations(
  nodes: ReadonlyArray<DocumentInlineNode> | undefined,
  occurrences: DocumentCitationOccurrence[],
): void {
  if (!nodes) {
    return;
  }
  for (const node of nodes) {
    if (node.type === 'citation') {
      occurrences.push({
        citationId: node.attrs.citationId,
        citeKeys: [...node.attrs.citeKeys],
        orderIndex: occurrences.length + 1,
        prefix: node.attrs.prefix ?? null,
        suffix: node.attrs.suffix ?? null,
        locator: node.attrs.locator ?? null,
        suppressAuthor: node.attrs.suppressAuthor ?? false,
      });
    }
  }
}

function collectBlockCitations(
  blocks: ReadonlyArray<DocumentBlockNode>,
  occurrences: DocumentCitationOccurrence[],
): void {
  for (const block of blocks) {
    visitBlockForCitations(block, occurrences);
  }
}

function visitBlockForCitations(
  block: DocumentBlockNode,
  occurrences: DocumentCitationOccurrence[],
): void {
  if (block.type === 'paragraph' || block.type === 'heading') {
    collectInlineCitations(block.content, occurrences);
    return;
  }
  if (block.type === 'blockquote') {
    collectBlockCitations(block.content, occurrences);
    return;
  }
  if (block.type === 'bulletList' || block.type === 'orderedList') {
    for (const item of block.content) {
      collectBlockCitations(item.content, occurrences);
    }
    return;
  }
  if (block.type === 'table') {
    for (const row of block.content) {
      for (const cell of row.content) {
        collectBlockCitations(cell.content, occurrences);
      }
    }
  }
}

export function extractDocumentCitationOccurrences(
  doc: AcademicDocJson,
): DocumentCitationOccurrence[] {
  const occurrences: DocumentCitationOccurrence[] = [];
  collectBlockCitations(doc.content, occurrences);
  return occurrences;
}

export function extractUniqueDocumentCiteKeys(doc: AcademicDocJson): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const occurrence of extractDocumentCitationOccurrences(doc)) {
    for (const key of occurrence.citeKeys) {
      const lowered = key.toLowerCase();
      if (!seen.has(lowered)) {
        seen.add(lowered);
        ordered.push(key);
      }
    }
  }
  return ordered;
}

export const DocumentCitationLinkSchema = z.object({
  id: UuidSchema,
  projectId: UuidSchema,
  documentId: UuidSchema,
  referenceId: UuidSchema,
  citeKey: CiteKeySchema,
  firstAppearanceOrder: z.number().int().min(1),
  occurrenceCount: z.number().int().min(1),
  updatedAt: z.string().datetime(),
});

export type DocumentCitationLink = z.infer<typeof DocumentCitationLinkSchema>;

export const UnresolvedCitationWarningSchema = z.object({
  citationId: z.string().trim().min(1).max(128),
  citeKey: CiteKeySchema,
  code: z.literal('UNRESOLVED_CITEKEY'),
  message: z.string().min(1).max(400),
  fallbackDisplay: z.string().min(3).max(100),
});

export type UnresolvedCitationWarning = z.infer<typeof UnresolvedCitationWarningSchema>;

export const DocumentCitationSyncResultSchema = z.object({
  documentId: UuidSchema,
  syncedLinks: z.array(DocumentCitationLinkSchema),
  addedReferenceIds: z.array(UuidSchema),
  removedReferenceIds: z.array(UuidSchema),
  unresolvedWarnings: z.array(UnresolvedCitationWarningSchema),
});

export type DocumentCitationSyncResult = z.infer<typeof DocumentCitationSyncResultSchema>;

export const CSL_STYLE_CATEGORIES = ['author-date', 'numeric', 'note'] as const;

export const CslStyleCategorySchema = z.enum(CSL_STYLE_CATEGORIES);

export type CslStyleCategory = z.infer<typeof CslStyleCategorySchema>;

export const CslStyleMetadataSchema = z.object({
  id: CslStyleIdSchema,
  name: z.string().trim().min(1).max(160),
  shortLabel: z.string().trim().min(1).max(32),
  category: CslStyleCategorySchema,
  isBuiltIn: z.boolean(),
  cslVersion: z.string().trim().min(1).max(32),
});

export type CslStyleMetadata = z.infer<typeof CslStyleMetadataSchema>;

export const BUILTIN_CSL_STYLES: Readonly<Record<BuiltinCslStyleId, CslStyleMetadata>> = {
  'apa-7': {
    id: BUILTIN_CSL_STYLE_IDS[0],
    name: 'American Psychological Association 7th Edition',
    shortLabel: 'APA 7th',
    category: 'author-date',
    isBuiltIn: true,
    cslVersion: '1.0.2',
  },
  ieee: {
    id: BUILTIN_CSL_STYLE_IDS[1],
    name: 'IEEE',
    shortLabel: 'IEEE',
    category: 'numeric',
    isBuiltIn: true,
    cslVersion: '1.0.2',
  },
  'mla-9': {
    id: BUILTIN_CSL_STYLE_IDS[2],
    name: 'Modern Language Association 9th Edition',
    shortLabel: 'MLA 9th',
    category: 'author-date',
    isBuiltIn: true,
    cslVersion: '1.0.2',
  },
};

export const MAX_CSL_XML_CHARS = 500000;

export const RegisterCslStyleInputSchema = z.object({
  id: CslStyleIdSchema,
  name: z.string().trim().min(1).max(160),
  shortLabel: z.string().trim().min(1).max(32),
  category: CslStyleCategorySchema,
  xml: z
    .string()
    .trim()
    .min(50)
    .max(MAX_CSL_XML_CHARS)
    .refine(
      (xml) => xml.includes('<style') && xml.includes('</style>'),
      'CSL template must be a valid XML <style> document',
    ),
});

export type RegisterCslStyleInput = z.infer<typeof RegisterCslStyleInputSchema>;

export const CslNameSchema = z.object({
  family: z.string().min(1).max(160),
  given: z.string().max(160).optional(),
});

export type CslName = z.infer<typeof CslNameSchema>;

export const CslDatePartsSchema = z.object({
  'date-parts': z.array(z.array(z.number().int())).min(1).max(2),
});

export const CslItemJsonSchema = z.object({
  id: CiteKeySchema,
  type: z.enum(['article-journal', 'paper-conference', 'book', 'webpage', 'document']),
  title: z.string().min(1).max(1000),
  author: z.array(CslNameSchema).max(200),
  issued: CslDatePartsSchema.optional(),
  'container-title': z.string().max(500).optional(),
  DOI: z.string().max(256).optional(),
  URL: z.string().max(2048).optional(),
  volume: z.string().max(64).optional(),
  issue: z.string().max(64).optional(),
  page: z.string().max(64).optional(),
});

export type CslItemJson = z.infer<typeof CslItemJsonSchema>;

export function referenceToCslItem(reference: Reference): CslItemJson {
  const item: CslItemJson = {
    id: reference.citeKey,
    type: reference.journal ? 'article-journal' : 'document',
    title: reference.title,
    author: reference.authors.map((author) =>
      author.given.trim().length > 0
        ? { family: author.family, given: author.given }
        : { family: author.family },
    ),
  };
  if (reference.year !== null) {
    item.issued = { 'date-parts': [[reference.year]] };
  }
  if (reference.journal) {
    item['container-title'] = reference.journal;
  }
  if (reference.doi) {
    item.DOI = reference.doi;
  }
  if (reference.url) {
    item.URL = reference.url;
  }
  if (reference.volume) {
    item.volume = reference.volume;
  }
  if (reference.issue) {
    item.issue = reference.issue;
  }
  if (reference.pages) {
    item.page = reference.pages;
  }
  return item;
}

export const FormatDocumentCitationsInputSchema = z.object({
  projectId: UuidSchema,
  documentId: UuidSchema.optional(),
  styleId: CslStyleIdSchema,
  contentJson: AcademicDocJsonSchema,
});

export type FormatDocumentCitationsInput = z.infer<typeof FormatDocumentCitationsInputSchema>;

export const RenderedInlineCitationSchema = z.object({
  citationId: z.string().trim().min(1).max(128),
  citeKeys: z.array(CiteKeySchema).min(1).max(20),
  formattedText: z.string().min(1).max(1000),
  formattedHtml: z.string().min(1).max(4000),
  hasUnresolved: z.boolean(),
  unresolvedKeys: z.array(CiteKeySchema),
});

export type RenderedInlineCitation = z.infer<typeof RenderedInlineCitationSchema>;

export const BibliographyEntrySchema = z.object({
  referenceId: UuidSchema,
  citeKey: CiteKeySchema,
  orderIndex: z.number().int().min(1),
  ieeeNumber: z.number().int().min(1).nullable(),
  formattedText: z.string().min(1).max(4000),
  formattedHtml: z.string().min(1).max(8000),
});

export type BibliographyEntry = z.infer<typeof BibliographyEntrySchema>;

export const RenderedBibliographySchema = z.object({
  styleId: CslStyleIdSchema,
  heading: z.string().trim().min(1).max(120),
  entries: z.array(BibliographyEntrySchema),
  isReadOnly: z.literal(true),
  totalCitedSources: z.number().int().min(0),
});

export type RenderedBibliography = z.infer<typeof RenderedBibliographySchema>;

export const FormatDocumentCitationsResponseSchema = z.object({
  styleId: CslStyleIdSchema,
  inlineCitations: z.array(RenderedInlineCitationSchema),
  bibliography: RenderedBibliographySchema,
  unresolvedWarnings: z.array(UnresolvedCitationWarningSchema),
});

export type FormatDocumentCitationsResponse = z.infer<typeof FormatDocumentCitationsResponseSchema>;
