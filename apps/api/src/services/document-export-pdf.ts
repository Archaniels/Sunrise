import type {
  AcademicDocJson,
  DocumentBlockNode,
  DocumentInlineNode,
  DocumentTableNode,
  FormatDocumentCitationsResponse,
  PaperSize,
} from '@sunrise/shared';
import { PDFDocument, PageSizes, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';

export interface PdfExportRenderInput {
  readonly title: string;
  readonly contentJson: AcademicDocJson;
  readonly formattedCitations: FormatDocumentCitationsResponse;
  readonly includeTitleHeader: boolean;
  readonly includeBibliography: boolean;
  readonly paperSize: PaperSize;
  readonly resolveImageBytes?: (fileId: string) => Promise<Uint8Array | null>;
  readonly warnings?: string[];
}

interface PdfCursor {
  readonly pdfDoc: PDFDocument;
  readonly pageSize: readonly [number, number];
  readonly regular: PDFFont;
  readonly bold: PDFFont;
  readonly italic: PDFFont;
  readonly mono: PDFFont;
  readonly citationMap: ReadonlyMap<string, string>;
  readonly resolveImageBytes?: (fileId: string) => Promise<Uint8Array | null>;
  readonly warnings: string[];
  page: PDFPage;
  y: number;
}

const MARGIN_X = 54;
const MARGIN_Y = 54;

function sanitizeWinAnsiText(input: string): string {
  const replaced = input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2013/g, '-')
    .replace(/\u2014/g, '--')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ');
  let out = '';
  for (let i = 0; i < replaced.length; i += 1) {
    const code = replaced.charCodeAt(i);
    if ((code >= 32 && code <= 126) || (code >= 160 && code <= 255)) {
      out += replaced[i];
    } else if (code === 10 || code === 9) {
      out += ' ';
    } else {
      out += '?';
    }
  }
  return out;
}

function ensureSpace(cursor: PdfCursor, neededHeight: number): void {
  if (cursor.y - neededHeight >= MARGIN_Y) {
    return;
  }
  cursor.page = cursor.pdfDoc.addPage([cursor.pageSize[0], cursor.pageSize[1]]);
  cursor.y = cursor.pageSize[1] - MARGIN_Y;
}

function wrapTextLines(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const safe = sanitizeWinAnsiText(text).trim();
  if (safe.length === 0) {
    return [];
  }
  const words = safe.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current.length === 0 ? word : `${current} ${word}`;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current.length > 0) {
        lines.push(current);
      }
      current = word;
    }
  }
  if (current.length > 0) {
    lines.push(current);
  }
  return lines;
}

function drawWrappedParagraph(
  cursor: PdfCursor,
  text: string,
  font: PDFFont,
  fontSize: number,
  indentPx: number,
  afterSpacing: number,
): void {
  const maxWidth = cursor.pageSize[0] - MARGIN_X * 2 - indentPx;
  const lineHeight = fontSize * 1.4;
  const lines = wrapTextLines(text, font, fontSize, maxWidth);
  for (const line of lines) {
    ensureSpace(cursor, lineHeight);
    cursor.page.drawText(line, {
      x: MARGIN_X + indentPx,
      y: cursor.y - fontSize,
      size: fontSize,
      font,
      color: rgb(0.1, 0.1, 0.12),
    });
    cursor.y -= lineHeight;
  }
  cursor.y -= afterSpacing;
}

function flattenInlineNodes(
  nodes: ReadonlyArray<DocumentInlineNode> | undefined,
  citationMap: ReadonlyMap<string, string>,
): string {
  if (!nodes) {
    return '';
  }
  const parts: string[] = [];
  for (const node of nodes) {
    if (node.type === 'text') {
      parts.push(node.text);
    } else if (node.type === 'hardBreak') {
      parts.push('\n');
    } else if (node.type === 'citation') {
      parts.push(citationMap.get(node.attrs.citationId) ?? `[@${node.attrs.citeKeys.join('; @')}]`);
    } else if (node.type === 'inlineMath') {
      parts.push(`$${node.attrs.latex}$`);
    } else if (node.type === 'fileMention') {
      parts.push(`@${node.attrs.label}`);
    }
  }
  return parts.join('');
}

function flattenBlockText(
  blocks: ReadonlyArray<DocumentBlockNode>,
  citationMap: ReadonlyMap<string, string>,
): string {
  return blocks
    .map((block) => {
      if (block.type === 'paragraph' || block.type === 'heading') {
        return flattenInlineNodes(block.content, citationMap);
      }
      return '';
    })
    .filter((line) => line.length > 0)
    .join(' ');
}

function drawPdfTable(cursor: PdfCursor, table: DocumentTableNode): void {
  const usableWidth = cursor.pageSize[0] - MARGIN_X * 2;
  const maxCols = Math.max(1, ...table.content.map((row) => row.content.length));
  const colWidth = usableWidth / maxCols;
  const rowHeight = 20;

  for (const row of table.content) {
    ensureSpace(cursor, rowHeight + 4);
    const topY = cursor.y;
    for (let colIdx = 0; colIdx < row.content.length; colIdx += 1) {
      const cell = row.content[colIdx];
      if (!cell) {
        continue;
      }
      const cellText = sanitizeWinAnsiText(flattenBlockText(cell.content, cursor.citationMap));
      const font = cell.type === 'tableHeader' ? cursor.bold : cursor.regular;
      const x = MARGIN_X + colIdx * colWidth;
      cursor.page.drawRectangle({
        x,
        y: topY - rowHeight,
        width: colWidth,
        height: rowHeight,
        borderColor: rgb(0.75, 0.75, 0.78),
        borderWidth: 0.7,
      });
      const clipped = cellText.slice(0, Math.max(4, Math.floor((colWidth - 8) / 5.5)));
      cursor.page.drawText(clipped, {
        x: x + 4,
        y: topY - 14,
        size: 9.5,
        font,
        color: rgb(0.1, 0.1, 0.12),
      });
    }
    cursor.y -= rowHeight;
  }
  cursor.y -= 10;
}

function isPngBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

function isJpegBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

async function tryEmbedPdfImage(
  cursor: PdfCursor,
  bytes: Uint8Array,
  altLabel: string,
): Promise<Awaited<ReturnType<PDFDocument['embedPng']>> | null> {
  try {
    return isPngBytes(bytes)
      ? await cursor.pdfDoc.embedPng(bytes)
      : await cursor.pdfDoc.embedJpg(bytes);
  } catch {
    cursor.warnings.push(`Could not embed figure "${altLabel.slice(0, 120)}": invalid image data`);
    return null;
  }
}

function paintEmbeddedImage(
  cursor: PdfCursor,
  embedded: Awaited<ReturnType<PDFDocument['embedPng']>>,
  preferredWidthPx: number | null,
): void {
  const maxW = cursor.pageSize[0] - MARGIN_X * 2;
  const targetW = Math.min(maxW, preferredWidthPx ?? embedded.width);
  const scale = targetW / Math.max(1, embedded.width);
  const targetH = Math.min(260, embedded.height * scale);
  ensureSpace(cursor, targetH + 24);
  cursor.page.drawImage(embedded, {
    x: MARGIN_X,
    y: cursor.y - targetH,
    width: targetW,
    height: targetH,
  });
  cursor.y -= targetH + 6;
}

async function drawPdfImageBlock(
  cursor: PdfCursor,
  block: Extract<DocumentBlockNode, { readonly type: 'image' }>,
): Promise<void> {
  const bytes =
    block.attrs.fileId && cursor.resolveImageBytes
      ? await cursor.resolveImageBytes(block.attrs.fileId)
      : null;
  if (bytes && (isPngBytes(bytes) || isJpegBytes(bytes))) {
    const embedded = await tryEmbedPdfImage(cursor, bytes, block.attrs.alt || 'Embedded figure');
    if (embedded) {
      paintEmbeddedImage(cursor, embedded, block.attrs.widthPx);
    }
  }
  const label = block.attrs.caption ?? `[Figure: ${block.attrs.alt || 'Embedded figure'}]`;
  drawWrappedParagraph(cursor, label, cursor.italic, 9.5, 0, 10);
}

async function drawPdfListBlock(
  cursor: PdfCursor,
  block: Extract<DocumentBlockNode, { readonly type: 'bulletList' | 'orderedList' }>,
): Promise<void> {
  const start = block.type === 'orderedList' ? (block.attrs?.start ?? 1) : 1;
  for (let i = 0; i < block.content.length; i += 1) {
    const item = block.content[i];
    if (!item) {
      continue;
    }
    const prefix = block.type === 'orderedList' ? `${start + i}. ` : '- ';
    const itemText = flattenBlockText(item.content, cursor.citationMap);
    drawWrappedParagraph(cursor, `${prefix}${itemText}`, cursor.regular, 11, 16, 4);
  }
  cursor.y -= 4;
}

function drawSimplePdfBlock(cursor: PdfCursor, block: DocumentBlockNode): boolean {
  if (block.type === 'heading') {
    const size = Math.max(12, 20 - block.attrs.level * 1.5);
    const text = flattenInlineNodes(block.content, cursor.citationMap);
    drawWrappedParagraph(cursor, text, cursor.bold, size, 0, 8);
    return true;
  }
  if (block.type === 'paragraph') {
    const text = flattenInlineNodes(block.content, cursor.citationMap);
    drawWrappedParagraph(cursor, text, cursor.regular, 11, 0, 8);
    return true;
  }
  if (block.type === 'blockMath') {
    const suffix = block.attrs.label ? `   (${block.attrs.label})` : '';
    drawWrappedParagraph(cursor, `$$ ${block.attrs.latex} $$${suffix}`, cursor.mono, 10, 18, 10);
    return true;
  }
  if (block.type === 'codeBlock') {
    const codeText = (block.content ?? []).map((node) => node.text).join('');
    drawWrappedParagraph(cursor, codeText, cursor.mono, 9.5, 14, 10);
    return true;
  }
  if (block.type === 'horizontalRule') {
    ensureSpace(cursor, 14);
    cursor.page.drawLine({
      start: { x: MARGIN_X, y: cursor.y - 4 },
      end: { x: cursor.pageSize[0] - MARGIN_X, y: cursor.y - 4 },
      thickness: 0.7,
      color: rgb(0.7, 0.7, 0.72),
    });
    cursor.y -= 14;
    return true;
  }
  return false;
}

async function drawPdfBlock(cursor: PdfCursor, block: DocumentBlockNode): Promise<void> {
  if (drawSimplePdfBlock(cursor, block)) {
    return;
  }
  if (block.type === 'blockquote') {
    const text = flattenBlockText(block.content, cursor.citationMap);
    drawWrappedParagraph(cursor, text, cursor.italic, 10.5, 20, 8);
    return;
  }
  if (block.type === 'bulletList' || block.type === 'orderedList') {
    await drawPdfListBlock(cursor, block);
    return;
  }
  if (block.type === 'table') {
    drawPdfTable(cursor, block);
    return;
  }
  if (block.type === 'image') {
    await drawPdfImageBlock(cursor, block);
  }
}

function drawPdfBibliographySection(
  cursor: PdfCursor,
  formattedCitations: FormatDocumentCitationsResponse,
  includeBibliography: boolean,
): void {
  if (!includeBibliography || formattedCitations.bibliography.entries.length === 0) {
    return;
  }
  drawWrappedParagraph(cursor, formattedCitations.bibliography.heading, cursor.bold, 14, 0, 8);
  for (const entry of formattedCitations.bibliography.entries) {
    drawWrappedParagraph(cursor, entry.formattedText, cursor.regular, 10, 12, 6);
  }
}

export async function renderDocumentToPdfBytes(input: PdfExportRenderInput): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sanitizeWinAnsiText(input.title));
  pdfDoc.setCreator('Sunrise Academic Research Workspace');

  const pageSize = input.paperSize === 'a4' ? PageSizes.A4 : PageSizes.Letter;
  const page = pdfDoc.addPage([pageSize[0], pageSize[1]]);
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);
  const mono = await pdfDoc.embedFont(StandardFonts.Courier);

  const citationMap = new Map<string, string>();
  for (const item of input.formattedCitations.inlineCitations) {
    citationMap.set(item.citationId, item.formattedText);
  }

  const cursor: PdfCursor = {
    pdfDoc,
    pageSize,
    regular,
    bold,
    italic,
    mono,
    citationMap,
    ...(input.resolveImageBytes ? { resolveImageBytes: input.resolveImageBytes } : {}),
    warnings: input.warnings ?? [],
    page,
    y: pageSize[1] - MARGIN_Y,
  };

  if (input.includeTitleHeader) {
    drawWrappedParagraph(cursor, input.title, bold, 20, 0, 14);
  }

  for (const block of input.contentJson.content) {
    if (block.type !== 'bibliography') {
      await drawPdfBlock(cursor, block);
    }
  }

  drawPdfBibliographySection(cursor, input.formattedCitations, input.includeBibliography);
  return pdfDoc.save();
}
