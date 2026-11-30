import { z } from 'zod';
import { canRolePerform, type ProjectRole, UuidSchema } from '../auth/contracts.js';
import { FileKindSchema } from '../files/contracts.js';
import { CiteKeySchema, HttpUrlSchema } from '../references/contracts.js';
import { err, ok, type Result } from '../result.js';

export const BUILTIN_CSL_STYLE_IDS = ['apa-7', 'ieee', 'mla-9'] as const;

export const BuiltinCslStyleIdSchema = z.enum(BUILTIN_CSL_STYLE_IDS);

export type BuiltinCslStyleId = z.infer<typeof BuiltinCslStyleIdSchema>;

export const DEFAULT_CITATION_STYLE_ID: BuiltinCslStyleId = 'apa-7';

export const CslStyleIdSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]*$/);

export type CslStyleId = z.infer<typeof CslStyleIdSchema>;

export const AUTOSAVE_DEBOUNCE_MS = 1500;
export const AUTOSAVE_MAX_WAIT_MS = 10000;
export const AUTO_SNAPSHOT_MIN_INTERVAL_MS = 300000;
export const MAX_DOCUMENT_TITLE_CHARS = 240;
export const MAX_INLINE_MATH_ATTR_CHARS = 4000;
export const MAX_BLOCK_MATH_ATTR_CHARS = 16000;

export const CitationNodeAttrsSchema = z.object({
  citationId: z.string().trim().min(1).max(128),
  citeKeys: z.array(CiteKeySchema).min(1).max(20),
  prefix: z.string().max(200).nullable().optional(),
  suffix: z.string().max(200).nullable().optional(),
  locator: z.string().max(120).nullable().optional(),
  suppressAuthor: z.boolean().optional(),
  rawToken: z.string().max(500).nullable().optional(),
});

export type CitationNodeAttrs = z.infer<typeof CitationNodeAttrsSchema>;

export const DocumentLinkMarkSchema = z.object({
  type: z.literal('link'),
  attrs: z.object({
    href: HttpUrlSchema,
    title: z.string().max(240).nullable().optional(),
  }),
});

export const DocumentCommentHighlightMarkSchema = z.object({
  type: z.literal('commentHighlight'),
  attrs: z.object({
    commentId: UuidSchema,
  }),
});

export const DocumentMarkSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('bold') }),
  z.object({ type: z.literal('italic') }),
  z.object({ type: z.literal('underline') }),
  z.object({ type: z.literal('code') }),
  z.object({ type: z.literal('strike') }),
  DocumentLinkMarkSchema,
  DocumentCommentHighlightMarkSchema,
]);

export type DocumentMark = z.infer<typeof DocumentMarkSchema>;

export const DocumentTextNodeSchema = z.object({
  type: z.literal('text'),
  text: z.string().min(1).max(100000),
  marks: z.array(DocumentMarkSchema).max(16).optional(),
});

export type DocumentTextNode = z.infer<typeof DocumentTextNodeSchema>;

export const DocumentHardBreakNodeSchema = z.object({
  type: z.literal('hardBreak'),
});

export const DocumentCitationNodeSchema = z.object({
  type: z.literal('citation'),
  attrs: CitationNodeAttrsSchema,
});

export type DocumentCitationNode = z.infer<typeof DocumentCitationNodeSchema>;

export const DocumentInlineMathNodeSchema = z.object({
  type: z.literal('inlineMath'),
  attrs: z.object({
    latex: z.string().max(MAX_INLINE_MATH_ATTR_CHARS),
  }),
});

export type DocumentInlineMathNode = z.infer<typeof DocumentInlineMathNodeSchema>;

export const DocumentFileMentionNodeSchema = z.object({
  type: z.literal('fileMention'),
  attrs: z.object({
    fileId: UuidSchema,
    label: z.string().trim().min(1).max(255),
    kind: FileKindSchema,
  }),
});

export type DocumentFileMentionNode = z.infer<typeof DocumentFileMentionNodeSchema>;

export const DocumentInlineNodeSchema = z.discriminatedUnion('type', [
  DocumentTextNodeSchema,
  DocumentHardBreakNodeSchema,
  DocumentCitationNodeSchema,
  DocumentInlineMathNodeSchema,
  DocumentFileMentionNodeSchema,
]);

export type DocumentInlineNode = z.infer<typeof DocumentInlineNodeSchema>;

const SUNRISE_FILE_URL_REGEX = /^sunrise-file:\/\/[0-9a-f-]{36}$/i;

export const DocumentImageSrcSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(
    (value) => HttpUrlSchema.safeParse(value).success || SUNRISE_FILE_URL_REGEX.test(value),
    'Image src must be an http/https URL or sunrise-file://<uuid> reference',
  );

export const DocumentParagraphNodeSchema = z.object({
  type: z.literal('paragraph'),
  content: z.array(DocumentInlineNodeSchema).max(2000).optional(),
});

export type DocumentParagraphNode = z.infer<typeof DocumentParagraphNodeSchema>;

export const DocumentHeadingNodeSchema = z.object({
  type: z.literal('heading'),
  attrs: z.object({
    level: z.number().int().min(1).max(6),
  }),
  content: z.array(DocumentInlineNodeSchema).max(500).optional(),
});

export type DocumentHeadingNode = z.infer<typeof DocumentHeadingNodeSchema>;

export const DocumentCodeBlockNodeSchema = z.object({
  type: z.literal('codeBlock'),
  attrs: z.object({
    language: z.string().trim().max(48).nullable(),
  }),
  content: z.array(DocumentTextNodeSchema).max(500).optional(),
});

export type DocumentCodeBlockNode = z.infer<typeof DocumentCodeBlockNodeSchema>;

export const DocumentHorizontalRuleNodeSchema = z.object({
  type: z.literal('horizontalRule'),
});

export const DocumentImageNodeSchema = z.object({
  type: z.literal('image'),
  attrs: z.object({
    src: DocumentImageSrcSchema,
    fileId: UuidSchema.nullable(),
    alt: z.string().max(500),
    caption: z.string().max(1000).nullable(),
    widthPx: z.number().int().min(16).max(4096).nullable(),
  }),
});

export type DocumentImageNode = z.infer<typeof DocumentImageNodeSchema>;

export const DocumentBlockMathNodeSchema = z.object({
  type: z.literal('blockMath'),
  attrs: z.object({
    latex: z.string().max(MAX_BLOCK_MATH_ATTR_CHARS),
    label: z.string().trim().max(120).nullable(),
  }),
});

export type DocumentBlockMathNode = z.infer<typeof DocumentBlockMathNodeSchema>;

export const DocumentBibliographyNodeSchema = z.object({
  type: z.literal('bibliography'),
  attrs: z.object({
    styleId: CslStyleIdSchema,
    readOnly: z.literal(true),
  }),
});

export type DocumentBibliographyNode = z.infer<typeof DocumentBibliographyNodeSchema>;

export interface DocumentListItemNode {
  readonly type: 'listItem';
  readonly content: ReadonlyArray<DocumentBlockNode>;
}

export interface DocumentBulletListNode {
  readonly type: 'bulletList';
  readonly content: ReadonlyArray<DocumentListItemNode>;
}

export interface DocumentOrderedListNode {
  readonly type: 'orderedList';
  readonly attrs?: { readonly start: number } | undefined;
  readonly content: ReadonlyArray<DocumentListItemNode>;
}

export interface DocumentBlockquoteNode {
  readonly type: 'blockquote';
  readonly content: ReadonlyArray<DocumentBlockNode>;
}

export interface DocumentTableCellNode {
  readonly type: 'tableCell' | 'tableHeader';
  readonly attrs?:
    | {
        readonly colspan?: number | undefined;
        readonly rowspan?: number | undefined;
      }
    | undefined;
  readonly content: ReadonlyArray<DocumentBlockNode>;
}

export interface DocumentTableRowNode {
  readonly type: 'tableRow';
  readonly content: ReadonlyArray<DocumentTableCellNode>;
}

export interface DocumentTableNode {
  readonly type: 'table';
  readonly content: ReadonlyArray<DocumentTableRowNode>;
}

export type DocumentBlockNode =
  | DocumentParagraphNode
  | DocumentHeadingNode
  | DocumentCodeBlockNode
  | z.infer<typeof DocumentHorizontalRuleNodeSchema>
  | DocumentImageNode
  | DocumentBlockMathNode
  | DocumentBibliographyNode
  | DocumentBlockquoteNode
  | DocumentBulletListNode
  | DocumentOrderedListNode
  | DocumentTableNode;

const TableCellAttrsSchema = z.object({
  colspan: z.number().int().min(1).max(32).optional(),
  rowspan: z.number().int().min(1).max(32).optional(),
});

export const DocumentBlockNodeSchema: z.ZodType<DocumentBlockNode> = z.lazy(() =>
  z.discriminatedUnion('type', [
    DocumentParagraphNodeSchema,
    DocumentHeadingNodeSchema,
    DocumentCodeBlockNodeSchema,
    DocumentHorizontalRuleNodeSchema,
    DocumentImageNodeSchema,
    DocumentBlockMathNodeSchema,
    DocumentBibliographyNodeSchema,
    z.object({
      type: z.literal('blockquote'),
      content: z.array(DocumentBlockNodeSchema).min(1).max(200),
    }),
    z.object({
      type: z.literal('bulletList'),
      content: z
        .array(
          z.object({
            type: z.literal('listItem'),
            content: z.array(DocumentBlockNodeSchema).min(1).max(100),
          }),
        )
        .min(1)
        .max(500),
    }),
    z.object({
      type: z.literal('orderedList'),
      attrs: z.object({ start: z.number().int().min(1).max(10000) }).optional(),
      content: z
        .array(
          z.object({
            type: z.literal('listItem'),
            content: z.array(DocumentBlockNodeSchema).min(1).max(100),
          }),
        )
        .min(1)
        .max(500),
    }),
    z.object({
      type: z.literal('table'),
      content: z
        .array(
          z.object({
            type: z.literal('tableRow'),
            content: z
              .array(
                z.discriminatedUnion('type', [
                  z.object({
                    type: z.literal('tableHeader'),
                    attrs: TableCellAttrsSchema.optional(),
                    content: z.array(DocumentBlockNodeSchema).min(1).max(50),
                  }),
                  z.object({
                    type: z.literal('tableCell'),
                    attrs: TableCellAttrsSchema.optional(),
                    content: z.array(DocumentBlockNodeSchema).min(1).max(50),
                  }),
                ]),
              )
              .min(1)
              .max(32),
          }),
        )
        .min(1)
        .max(200),
    }),
  ]),
);

export const AcademicDocJsonSchema = z.object({
  type: z.literal('doc'),
  content: z.array(DocumentBlockNodeSchema).max(5000),
});

export type AcademicDocJson = z.infer<typeof AcademicDocJsonSchema>;

export function createEmptyAcademicDoc(): AcademicDocJson {
  return {
    type: 'doc',
    content: [{ type: 'paragraph' }],
  };
}

function countWordsInInlineNodes(nodes: ReadonlyArray<DocumentInlineNode> | undefined): number {
  if (!nodes) {
    return 0;
  }
  let total = 0;
  for (const node of nodes) {
    if (node.type === 'text') {
      const trimmed = node.text.trim();
      if (trimmed.length > 0) {
        total += trimmed.split(/\s+/).length;
      }
    }
  }
  return total;
}

function countWordsInContainerBlocks(blocks: ReadonlyArray<DocumentBlockNode>): number {
  let total = 0;
  for (const block of blocks) {
    total += countWordsInBlock(block);
  }
  return total;
}

function countWordsInTable(table: DocumentTableNode): number {
  let total = 0;
  for (const row of table.content) {
    for (const cell of row.content) {
      total += countWordsInContainerBlocks(cell.content);
    }
  }
  return total;
}

function countWordsInList(list: DocumentBulletListNode | DocumentOrderedListNode): number {
  let total = 0;
  for (const item of list.content) {
    total += countWordsInContainerBlocks(item.content);
  }
  return total;
}

function countWordsInBlock(block: DocumentBlockNode): number {
  if (block.type === 'paragraph' || block.type === 'heading') {
    return countWordsInInlineNodes(block.content);
  }
  if (block.type === 'blockquote') {
    return countWordsInContainerBlocks(block.content);
  }
  if (block.type === 'bulletList' || block.type === 'orderedList') {
    return countWordsInList(block);
  }
  if (block.type === 'table') {
    return countWordsInTable(block);
  }
  return 0;
}

export function countDocumentWords(doc: AcademicDocJson): number {
  return countWordsInContainerBlocks(doc.content);
}

export const AcademicDocumentSchema = z.object({
  id: UuidSchema,
  projectId: UuidSchema,
  fileId: UuidSchema.nullable(),
  title: z.string().trim().min(1).max(MAX_DOCUMENT_TITLE_CHARS),
  contentJson: AcademicDocJsonSchema,
  citationStyleId: CslStyleIdSchema,
  version: z.number().int().min(1),
  wordCount: z.number().int().min(0),
  createdBy: UuidSchema,
  updatedBy: UuidSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type AcademicDocument = z.infer<typeof AcademicDocumentSchema>;

export const DOCUMENT_SAVE_REASONS = [
  'autosave',
  'manual',
  'style_change',
  'import',
  'restore',
] as const;

export const DocumentSaveReasonSchema = z.enum(DOCUMENT_SAVE_REASONS);

export type DocumentSaveReason = z.infer<typeof DocumentSaveReasonSchema>;

export const CreateDocumentInputSchema = z.object({
  projectId: UuidSchema,
  title: z.string().trim().min(1).max(MAX_DOCUMENT_TITLE_CHARS),
  contentJson: AcademicDocJsonSchema.optional(),
  citationStyleId: CslStyleIdSchema.default(DEFAULT_CITATION_STYLE_ID),
  fileId: UuidSchema.nullable().default(null),
});

export type CreateDocumentInput = z.input<typeof CreateDocumentInputSchema>;

export const UpdateDocumentInputSchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    title: z.string().trim().min(1).max(MAX_DOCUMENT_TITLE_CHARS).optional(),
    contentJson: AcademicDocJsonSchema.optional(),
    citationStyleId: CslStyleIdSchema.optional(),
    saveReason: DocumentSaveReasonSchema.default('autosave'),
  })
  .refine(
    (input) =>
      input.title !== undefined ||
      input.contentJson !== undefined ||
      input.citationStyleId !== undefined,
    'At least one of title, contentJson, or citationStyleId must be provided',
  );

export type UpdateDocumentInput = z.input<typeof UpdateDocumentInputSchema>;

export const DocumentVersionConflictSchema = z.object({
  code: z.literal('DOCUMENT_VERSION_CONFLICT'),
  documentId: UuidSchema,
  expectedVersion: z.number().int().min(1),
  currentVersion: z.number().int().min(1),
  serverDocument: AcademicDocumentSchema,
  serverUpdatedAt: z.string().datetime(),
  serverUpdatedBy: UuidSchema,
});

export type DocumentVersionConflict = z.infer<typeof DocumentVersionConflictSchema>;

export const UpdateDocumentOutcomeSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('updated'),
    document: AcademicDocumentSchema,
  }),
  z.object({
    status: z.literal('conflict'),
    conflict: DocumentVersionConflictSchema,
  }),
]);

export type UpdateDocumentOutcome = z.infer<typeof UpdateDocumentOutcomeSchema>;

export const ListDocumentsQuerySchema = z.object({
  projectId: UuidSchema,
  search: z.string().trim().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

export type ListDocumentsQuery = z.input<typeof ListDocumentsQuerySchema>;

export const SNAPSHOT_TRIGGERS = ['auto', 'manual', 'pre_restore', 'pre_import'] as const;

export const SnapshotTriggerSchema = z.enum(SNAPSHOT_TRIGGERS);

export type SnapshotTrigger = z.infer<typeof SnapshotTriggerSchema>;

export const DocumentSnapshotSchema = z.object({
  id: UuidSchema,
  projectId: UuidSchema,
  documentId: UuidSchema,
  version: z.number().int().min(1),
  label: z.string().trim().min(1).max(160).nullable(),
  trigger: SnapshotTriggerSchema,
  contentJson: AcademicDocJsonSchema,
  citationStyleId: CslStyleIdSchema,
  wordCount: z.number().int().min(0),
  createdBy: UuidSchema,
  createdAt: z.string().datetime(),
});

export type DocumentSnapshot = z.infer<typeof DocumentSnapshotSchema>;

export const CreateDocumentSnapshotInputSchema = z.object({
  projectId: UuidSchema,
  documentId: UuidSchema,
  label: z.string().trim().min(1).max(160).nullable().optional(),
  trigger: SnapshotTriggerSchema.default('manual'),
});

export type CreateDocumentSnapshotInput = z.input<typeof CreateDocumentSnapshotInputSchema>;

export const RestoreDocumentSnapshotInputSchema = z.object({
  projectId: UuidSchema,
  documentId: UuidSchema,
  snapshotId: UuidSchema,
  expectedVersion: z.number().int().min(1),
});

export type RestoreDocumentSnapshotInput = z.infer<typeof RestoreDocumentSnapshotInputSchema>;

export const DOCUMENT_COMMENT_STATUSES = ['open', 'resolved'] as const;

export const DocumentCommentStatusSchema = z.enum(DOCUMENT_COMMENT_STATUSES);

export type DocumentCommentStatus = z.infer<typeof DocumentCommentStatusSchema>;

export const DocumentCommentAnchorSchema = z
  .object({
    from: z.number().int().min(0),
    to: z.number().int().min(0),
    quotedText: z.string().trim().min(1).max(1000),
  })
  .refine((anchor) => anchor.to >= anchor.from, 'Comment anchor end must be >= start');

export type DocumentCommentAnchor = z.infer<typeof DocumentCommentAnchorSchema>;

export const DocumentCommentReplySchema = z.object({
  id: UuidSchema,
  commentId: UuidSchema,
  authorId: UuidSchema,
  body: z.string().trim().min(1).max(4000),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type DocumentCommentReply = z.infer<typeof DocumentCommentReplySchema>;

export const DocumentCommentSchema = z.object({
  id: UuidSchema,
  projectId: UuidSchema,
  documentId: UuidSchema,
  authorId: UuidSchema,
  anchor: DocumentCommentAnchorSchema,
  body: z.string().trim().min(1).max(4000),
  status: DocumentCommentStatusSchema,
  resolvedBy: UuidSchema.nullable(),
  resolvedAt: z.string().datetime().nullable(),
  replies: z.array(DocumentCommentReplySchema).max(500),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type DocumentComment = z.infer<typeof DocumentCommentSchema>;

export const CreateDocumentCommentInputSchema = z.object({
  projectId: UuidSchema,
  documentId: UuidSchema,
  anchor: DocumentCommentAnchorSchema,
  body: z.string().trim().min(1).max(4000),
});

export type CreateDocumentCommentInput = z.infer<typeof CreateDocumentCommentInputSchema>;

export const ReplyDocumentCommentInputSchema = z.object({
  projectId: UuidSchema,
  documentId: UuidSchema,
  commentId: UuidSchema,
  body: z.string().trim().min(1).max(4000),
});

export type ReplyDocumentCommentInput = z.infer<typeof ReplyDocumentCommentInputSchema>;

export const ResolveDocumentCommentInputSchema = z.object({
  projectId: UuidSchema,
  documentId: UuidSchema,
  commentId: UuidSchema,
  resolved: z.boolean(),
});

export type ResolveDocumentCommentInput = z.infer<typeof ResolveDocumentCommentInputSchema>;

export const ListDocumentCommentsQuerySchema = z.object({
  projectId: UuidSchema,
  documentId: UuidSchema,
  status: DocumentCommentStatusSchema.optional(),
});

export type ListDocumentCommentsQuery = z.infer<typeof ListDocumentCommentsQuerySchema>;

export const DOCUMENT_SAVE_STATUSES = [
  'idle',
  'saving',
  'saved',
  'offline_queued',
  'conflict',
  'error',
] as const;

export const DocumentSaveStatusSchema = z.enum(DOCUMENT_SAVE_STATUSES);

export type DocumentSaveStatus = z.infer<typeof DocumentSaveStatusSchema>;

export const DocumentAutosaveStateSchema = z.object({
  projectId: UuidSchema,
  documentId: UuidSchema,
  serverVersion: z.number().int().min(1),
  dirty: z.boolean(),
  saveStatus: DocumentSaveStatusSchema,
  lastSavedAt: z.string().datetime().nullable(),
  pendingOfflineDraftId: UuidSchema.nullable(),
  conflict: DocumentVersionConflictSchema.nullable(),
  isReadOnly: z.boolean(),
});

export type DocumentAutosaveState = z.infer<typeof DocumentAutosaveStateSchema>;

export const DocumentOfflineDraftPayloadSchema = z.object({
  schemaVersion: z.literal(1),
  title: z.string().trim().min(1).max(MAX_DOCUMENT_TITLE_CHARS),
  citationStyleId: CslStyleIdSchema,
  contentJson: AcademicDocJsonSchema,
  savedOfflineAt: z.string().datetime(),
});

export type DocumentOfflineDraftPayload = z.infer<typeof DocumentOfflineDraftPayloadSchema>;

export function buildDocumentOfflineDraftPayload(
  title: string,
  citationStyleId: CslStyleId,
  contentJson: AcademicDocJson,
  savedOfflineAt: string,
): Result<string> {
  const parsed = DocumentOfflineDraftPayloadSchema.safeParse({
    schemaVersion: 1,
    title,
    citationStyleId,
    contentJson,
    savedOfflineAt,
  });
  if (!parsed.success) {
    return err({
      code: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Invalid offline draft payload',
    });
  }
  return ok(JSON.stringify(parsed.data));
}

export function parseDocumentOfflineDraftPayload(
  payloadJson: string,
): Result<DocumentOfflineDraftPayload> {
  let raw: unknown;
  try {
    raw = JSON.parse(payloadJson);
  } catch {
    return err({
      code: 'VALIDATION_ERROR',
      message: 'Offline draft payload is not valid JSON',
    });
  }
  const parsed = DocumentOfflineDraftPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    return err({
      code: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Offline draft payload does not match schema',
    });
  }
  return ok(parsed.data);
}

export const EditorPreferencesSchema = z.object({
  projectId: UuidSchema,
  defaultCitationStyleId: CslStyleIdSchema,
  showOutlinePanel: z.boolean(),
  showCommentsPanel: z.boolean(),
  fontScalePercent: z.number().int().min(75).max(175),
});

export type EditorPreferences = z.infer<typeof EditorPreferencesSchema>;

export const GetEditorPreferencesInputSchema = z.object({
  projectId: UuidSchema,
});

export type GetEditorPreferencesInput = z.infer<typeof GetEditorPreferencesInputSchema>;

export function canRoleEditDocuments(role: ProjectRole): boolean {
  return canRolePerform(role, 'edit_documents');
}
