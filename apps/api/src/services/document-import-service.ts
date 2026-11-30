import {
  AcademicDocJsonSchema,
  canRoleEditDocuments,
  createEmptyAcademicDoc,
  DocxImportWarningSchema,
  err,
  HttpUrlSchema,
  ImportDocxInputSchema,
  ImportDocxResponseSchema,
  MAX_DOCX_IMPORT_BYTES,
  ok,
  type AcademicDocJson,
  type DocumentBlockNode,
  type DocumentInlineNode,
  type DocumentListItemNode,
  type DocumentMark,
  type DocumentTableCellNode,
  type DocumentTableRowNode,
  type DocxImportWarning,
  type ImportDocxInput,
  type ImportDocxResponse,
  type ProjectRole,
  type Result,
} from '@sunrise/shared';
import mammoth from 'mammoth';
import { HTMLElement, Node, NodeType, parse as parseHtml } from 'node-html-parser';
import { createInMemoryDocumentService, type DocumentService } from './document-service.js';

export interface ImportActor {
  readonly userId: string;
  readonly role: ProjectRole;
}

export interface DocumentImportServiceDeps {
  readonly documentService: DocumentService;
  readonly assertFileInProject?: (projectId: string, fileId: string) => Promise<boolean>;
  readonly readFileBytes?: (projectId: string, fileId: string) => Promise<Uint8Array | null>;
}

export interface DocumentImportService {
  readonly importDocx: (
    actor: ImportActor,
    input: ImportDocxInput,
  ) => Promise<Result<ImportDocxResponse>>;
}

interface HtmlConversionStats {
  headings: number;
  tables: number;
  paragraphs: number;
  readonly warnings: DocxImportWarning[];
}

function hasZipSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function addWarning(
  warnings: DocxImportWarning[],
  code: DocxImportWarning['code'],
  message: string,
): void {
  warnings.push(DocxImportWarningSchema.parse({ code, message: message.slice(0, 400) }));
}

function appendMarkIfMissing(marks: readonly DocumentMark[], next: DocumentMark): DocumentMark[] {
  if (marks.some((mark) => mark.type === next.type)) {
    return [...marks];
  }
  return [...marks, next];
}

const SIMPLE_TAG_MARKS: Readonly<Record<string, DocumentMark>> = {
  strong: { type: 'bold' },
  b: { type: 'bold' },
  em: { type: 'italic' },
  i: { type: 'italic' },
  u: { type: 'underline' },
  code: { type: 'code' },
  s: { type: 'strike' },
  del: { type: 'strike' },
};

function resolveTagMark(el: HTMLElement): DocumentMark | null {
  const tag = el.rawTagName.toLowerCase();
  const simple = SIMPLE_TAG_MARKS[tag];
  if (simple) {
    return simple;
  }
  if (tag === 'a') {
    const href = el.getAttribute('href');
    const validHref = href ? HttpUrlSchema.safeParse(href) : null;
    if (validHref?.success) {
      return { type: 'link', attrs: { href: validHref.data } };
    }
  }
  return null;
}

function collectInlineNodesFromHtml(
  node: Node,
  activeMarks: readonly DocumentMark[],
  output: DocumentInlineNode[],
  warnings: DocxImportWarning[],
): void {
  if (node.nodeType === NodeType.TEXT_NODE) {
    const text = node.text;
    if (text.length > 0) {
      output.push(
        activeMarks.length > 0
          ? { type: 'text', text: text.slice(0, 100000), marks: [...activeMarks] }
          : { type: 'text', text: text.slice(0, 100000) },
      );
    }
    return;
  }
  if (!(node instanceof HTMLElement)) {
    return;
  }
  const tag = node.rawTagName.toLowerCase();
  if (tag === 'br') {
    output.push({ type: 'hardBreak' });
    return;
  }
  if (tag === 'img') {
    addWarning(warnings, 'IMAGE_SKIPPED', 'Skipped embedded DOCX image during import');
    return;
  }
  const tagMark = resolveTagMark(node);
  const nextMarks = tagMark ? appendMarkIfMissing(activeMarks, tagMark) : activeMarks;
  for (const child of node.childNodes) {
    collectInlineNodesFromHtml(child, nextMarks, output, warnings);
  }
}

function buildParagraphFromElement(
  el: HTMLElement,
  stats: HtmlConversionStats,
): DocumentBlockNode | null {
  const inline: DocumentInlineNode[] = [];
  for (const child of el.childNodes) {
    collectInlineNodesFromHtml(child, [], inline, stats.warnings);
  }
  if (inline.length === 0) {
    return null;
  }
  stats.paragraphs += 1;
  return { type: 'paragraph', content: inline };
}

function buildHeadingFromElement(
  el: HTMLElement,
  level: number,
  stats: HtmlConversionStats,
): DocumentBlockNode | null {
  const inline: DocumentInlineNode[] = [];
  for (const child of el.childNodes) {
    collectInlineNodesFromHtml(child, [], inline, stats.warnings);
  }
  if (inline.length === 0) {
    return null;
  }
  stats.headings += 1;
  return { type: 'heading', attrs: { level }, content: inline };
}

function convertTableCellElement(
  cellEl: HTMLElement,
  tag: 'th' | 'td',
  stats: HtmlConversionStats,
): DocumentTableCellNode {
  const cellBlocks = convertChildElementsToBlocks(cellEl, stats);
  const fallbackText = cellEl.text.trim();
  const content: DocumentBlockNode[] =
    cellBlocks.length > 0
      ? cellBlocks
      : [
          fallbackText.length > 0
            ? { type: 'paragraph', content: [{ type: 'text', text: fallbackText }] }
            : { type: 'paragraph' },
        ];
  return {
    type: tag === 'th' ? 'tableHeader' : 'tableCell',
    content,
  };
}

function convertTableRowElement(
  tr: HTMLElement,
  stats: HtmlConversionStats,
): DocumentTableRowNode | null {
  const cells: DocumentTableCellNode[] = [];
  for (const child of tr.childNodes) {
    if (!(child instanceof HTMLElement)) {
      continue;
    }
    const tag = child.rawTagName.toLowerCase();
    if (tag === 'th' || tag === 'td') {
      cells.push(convertTableCellElement(child, tag, stats));
    }
  }
  return cells.length > 0 ? { type: 'tableRow', content: cells } : null;
}

function convertTableElement(
  tableEl: HTMLElement,
  stats: HtmlConversionStats,
): DocumentBlockNode | null {
  const rows: DocumentTableRowNode[] = [];
  for (const tr of tableEl.querySelectorAll('tr')) {
    const row = convertTableRowElement(tr, stats);
    if (row) {
      rows.push(row);
    }
  }
  if (rows.length === 0) {
    return null;
  }
  stats.tables += 1;
  return { type: 'table', content: rows };
}

function convertListElement(
  listEl: HTMLElement,
  ordered: boolean,
  stats: HtmlConversionStats,
): DocumentBlockNode | null {
  const items: DocumentListItemNode[] = [];
  for (const child of listEl.childNodes) {
    if (!(child instanceof HTMLElement) || child.rawTagName.toLowerCase() !== 'li') {
      continue;
    }
    const blocks = convertChildElementsToBlocks(child, stats);
    if (blocks.length > 0) {
      items.push({ type: 'listItem', content: blocks });
    }
  }
  if (items.length === 0) {
    return null;
  }
  return ordered ? { type: 'orderedList', content: items } : { type: 'bulletList', content: items };
}

function convertStructuredContainerElement(
  el: HTMLElement,
  tag: string,
  stats: HtmlConversionStats,
): DocumentBlockNode | null | undefined {
  if (tag === 'table') {
    return convertTableElement(el, stats);
  }
  if (tag === 'ul') {
    return convertListElement(el, false, stats);
  }
  if (tag === 'ol') {
    return convertListElement(el, true, stats);
  }
  if (tag === 'blockquote') {
    const inner = convertChildElementsToBlocks(el, stats);
    return inner.length > 0 ? { type: 'blockquote', content: inner } : null;
  }
  return undefined;
}

function convertElementToBlock(
  el: HTMLElement,
  stats: HtmlConversionStats,
): DocumentBlockNode | null {
  const tag = el.rawTagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) {
    return buildHeadingFromElement(el, Number(tag.slice(1)), stats);
  }
  if (tag === 'p') {
    return buildParagraphFromElement(el, stats);
  }
  const container = convertStructuredContainerElement(el, tag, stats);
  if (container !== undefined) {
    return container;
  }
  if (tag === 'pre') {
    const text = el.text;
    return {
      type: 'codeBlock',
      attrs: { language: null },
      ...(text.length > 0 ? { content: [{ type: 'text', text }] } : {}),
    };
  }
  if (tag === 'hr') {
    return { type: 'horizontalRule' };
  }
  if (tag === 'img') {
    addWarning(stats.warnings, 'IMAGE_SKIPPED', 'Skipped embedded DOCX image during import');
    return null;
  }
  return buildParagraphFromElement(el, stats);
}

function convertChildElementsToBlocks(
  parent: HTMLElement,
  stats: HtmlConversionStats,
): DocumentBlockNode[] {
  const blocks: DocumentBlockNode[] = [];
  for (const child of parent.childNodes) {
    if (child instanceof HTMLElement) {
      const block = convertElementToBlock(child, stats);
      if (block) {
        blocks.push(block);
      }
    } else if (child.nodeType === NodeType.TEXT_NODE) {
      const trimmed = child.text.trim();
      if (trimmed.length > 0) {
        stats.paragraphs += 1;
        blocks.push({ type: 'paragraph', content: [{ type: 'text', text: trimmed }] });
      }
    }
  }
  return blocks;
}

function convertHtmlToAcademicDoc(html: string): {
  readonly doc: AcademicDocJson;
  readonly stats: HtmlConversionStats;
} {
  const root = parseHtml(html);
  const stats: HtmlConversionStats = {
    headings: 0,
    tables: 0,
    paragraphs: 0,
    warnings: [],
  };
  const blocks = convertChildElementsToBlocks(root, stats);
  const doc =
    blocks.length > 0
      ? AcademicDocJsonSchema.parse({ type: 'doc', content: blocks })
      : createEmptyAcademicDoc();
  return { doc, stats };
}

function validateDocxBuffer(bytes: Uint8Array, label: string): Result<Buffer> {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_DOCX_IMPORT_BYTES) {
    return err({ code: 'VALIDATION_ERROR', message: `${label} size is out of bounds` });
  }
  if (!hasZipSignature(bytes)) {
    return err({ code: 'VALIDATION_ERROR', message: `${label} is not a valid DOCX archive` });
  }
  return ok(Buffer.from(bytes));
}

async function resolveDocxBytes(
  deps: DocumentImportServiceDeps,
  projectId: string,
  sourceFileId: string | undefined,
  docxBase64: string | undefined,
): Promise<Result<Buffer>> {
  if (docxBase64 !== undefined) {
    return validateDocxBuffer(Buffer.from(docxBase64, 'base64'), 'Uploaded file');
  }
  if (!sourceFileId || !deps.readFileBytes) {
    return err({ code: 'NOT_FOUND', message: 'Source DOCX file not found in this project' });
  }
  const stored = await deps.readFileBytes(projectId, sourceFileId);
  if (!stored) {
    return err({ code: 'NOT_FOUND', message: 'Source DOCX file not found in this project' });
  }
  return validateDocxBuffer(stored, 'Stored file');
}

async function convertDocxBufferToHtml(
  buffer: Buffer,
): Promise<Result<{ readonly html: string; readonly warnings: DocxImportWarning[] }>> {
  const warnings: DocxImportWarning[] = [];
  try {
    const converted = await mammoth.convertToHtml({ buffer });
    for (const msg of converted.messages) {
      if (msg.type === 'warning' && msg.message.trim().length > 0) {
        addWarning(warnings, 'STYLE_FALLBACK', msg.message);
      }
    }
    return ok({ html: converted.value, warnings });
  } catch {
    return err({
      code: 'VALIDATION_ERROR',
      message: 'Corrupt or unreadable DOCX archive',
    });
  }
}

async function verifyOptionalSourceFileOwnership(
  deps: DocumentImportServiceDeps,
  projectId: string,
  sourceFileId: string | undefined,
): Promise<Result<true>> {
  if (!sourceFileId) {
    return ok(true);
  }
  if (!deps.assertFileInProject) {
    return err({ code: 'NOT_FOUND', message: 'Source DOCX file not found in this project' });
  }
  const owned = await deps.assertFileInProject(projectId, sourceFileId);
  if (!owned) {
    return err({ code: 'NOT_FOUND', message: 'Source DOCX file not found in this project' });
  }
  return ok(true);
}

function validateImportRequest(
  actor: ImportActor,
  input: ImportDocxInput,
): Result<ReturnType<typeof ImportDocxInputSchema.parse>> {
  if (!canRoleEditDocuments(actor.role)) {
    return err({ code: 'FORBIDDEN', message: 'Insufficient role to import DOCX documents' });
  }
  const parsed = ImportDocxInputSchema.safeParse(input);
  if (!parsed.success) {
    return err({
      code: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Invalid DOCX import payload',
    });
  }
  return ok(parsed.data);
}

export function createDocumentImportService(
  deps: DocumentImportServiceDeps,
): DocumentImportService {
  return {
    importDocx: async (actor, input): Promise<Result<ImportDocxResponse>> => {
      const validated = validateImportRequest(actor, input);
      if (!validated.ok) {
        return validated;
      }
      const sourceCheck = await verifyOptionalSourceFileOwnership(
        deps,
        validated.value.projectId,
        validated.value.sourceFileId,
      );
      if (!sourceCheck.ok) {
        return sourceCheck;
      }
      const bytesResult = await resolveDocxBytes(
        deps,
        validated.value.projectId,
        validated.value.sourceFileId,
        validated.value.docxBase64,
      );
      if (!bytesResult.ok) {
        return bytesResult;
      }

      const htmlResult = await convertDocxBufferToHtml(bytesResult.value);
      if (!htmlResult.ok) {
        return htmlResult;
      }

      const { doc, stats } = convertHtmlToAcademicDoc(htmlResult.value.html);
      const created = await deps.documentService.createDocument(actor, {
        projectId: validated.value.projectId,
        title: validated.value.title ?? 'Imported Document',
        contentJson: doc,
        citationStyleId: validated.value.citationStyleId,
        fileId: validated.value.sourceFileId ?? null,
      });
      if (!created.ok) {
        return created;
      }

      return ok(
        ImportDocxResponseSchema.parse({
          document: created.value,
          warnings: [...htmlResult.value.warnings, ...stats.warnings],
          importedHeadingCount: stats.headings,
          importedTableCount: stats.tables,
          importedParagraphCount: stats.paragraphs,
        }),
      );
    },
  };
}

export function createInMemoryDocumentImportService(): DocumentImportService {
  return createDocumentImportService({
    documentService: createInMemoryDocumentService(),
  });
}
