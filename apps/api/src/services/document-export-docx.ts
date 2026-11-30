import type {
  AcademicDocJson,
  DocumentBlockNode,
  DocumentInlineNode,
  DocumentMark,
  DocumentTableNode,
  FormatDocumentCitationsResponse,
} from '@sunrise/shared';
import {
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  WidthType,
  type FileChild,
} from 'docx';

export interface DocxExportRenderInput {
  readonly title: string;
  readonly contentJson: AcademicDocJson;
  readonly formattedCitations: FormatDocumentCitationsResponse;
  readonly includeTitleHeader: boolean;
  readonly includeBibliography: boolean;
  readonly resolveImageBytes?: (fileId: string) => Promise<Uint8Array | null>;
}

const HEADING_MAP: Readonly<Record<number, (typeof HeadingLevel)[keyof typeof HeadingLevel]>> = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
  4: HeadingLevel.HEADING_4,
  5: HeadingLevel.HEADING_5,
  6: HeadingLevel.HEADING_6,
};

function hasMark(marks: readonly DocumentMark[] | undefined, type: DocumentMark['type']): boolean {
  return marks ? marks.some((mark) => mark.type === type) : false;
}

function buildTextRunForNode(
  node: DocumentInlineNode,
  citationMap: ReadonlyMap<string, string>,
): TextRun {
  if (node.type === 'text') {
    const isCode = hasMark(node.marks, 'code');
    const isUnderline = hasMark(node.marks, 'underline');
    return new TextRun({
      text: node.text,
      bold: hasMark(node.marks, 'bold'),
      italics: hasMark(node.marks, 'italic'),
      strike: hasMark(node.marks, 'strike'),
      ...(isUnderline ? { underline: { type: UnderlineType.SINGLE } } : {}),
      ...(isCode ? { font: 'Courier New' } : {}),
    });
  }
  if (node.type === 'hardBreak') {
    return new TextRun({ break: 1 });
  }
  if (node.type === 'citation') {
    const resolved =
      citationMap.get(node.attrs.citationId) ?? `[@${node.attrs.citeKeys.join('; @')}]`;
    return new TextRun({ text: resolved });
  }
  if (node.type === 'inlineMath') {
    return new TextRun({ text: `$${node.attrs.latex}$`, font: 'Cambria Math' });
  }
  return new TextRun({ text: `@${node.attrs.label}`, italics: true });
}

function buildInlineRuns(
  nodes: ReadonlyArray<DocumentInlineNode> | undefined,
  citationMap: ReadonlyMap<string, string>,
): TextRun[] {
  if (!nodes || nodes.length === 0) {
    return [new TextRun({ text: '' })];
  }
  return nodes.map((node) => buildTextRunForNode(node, citationMap));
}

function buildDocxTable(table: DocumentTableNode, citationMap: ReadonlyMap<string, string>): Table {
  const rows = table.content.map(
    (row) =>
      new TableRow({
        tableHeader: row.content.every((cell) => cell.type === 'tableHeader'),
        children: row.content.map((cell) => {
          const paragraphs = cell.content
            .filter(
              (
                child,
              ): child is Extract<DocumentBlockNode, { readonly type: 'paragraph' | 'heading' }> =>
                child.type === 'paragraph' || child.type === 'heading',
            )
            .map(
              (child) => new Paragraph({ children: buildInlineRuns(child.content, citationMap) }),
            );
          return new TableCell({
            ...(cell.attrs?.colspan ? { columnSpan: cell.attrs.colspan } : {}),
            ...(cell.attrs?.rowspan ? { rowSpan: cell.attrs.rowspan } : {}),
            children: paragraphs.length > 0 ? paragraphs : [new Paragraph({ text: '' })],
          });
        }),
      }),
  );
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows,
  });
}

function detectImageType(bytes: Uint8Array): 'png' | 'jpg' | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpg';
  }
  return null;
}

async function buildDocxImageBlocks(
  block: Extract<DocumentBlockNode, { readonly type: 'image' }>,
  resolveImageBytes?: (fileId: string) => Promise<Uint8Array | null>,
): Promise<FileChild[]> {
  const children: FileChild[] = [];
  const bytes =
    block.attrs.fileId && resolveImageBytes ? await resolveImageBytes(block.attrs.fileId) : null;
  const imgType = bytes ? detectImageType(bytes) : null;
  if (bytes && imgType) {
    const width = Math.min(540, block.attrs.widthPx ?? 420);
    const height = Math.round(width * 0.6);
    children.push(
      new Paragraph({
        children: [
          new ImageRun({
            type: imgType,
            data: bytes,
            transformation: { width, height },
          }),
        ],
      }),
    );
  }
  const caption = block.attrs.caption ?? `[Figure: ${block.attrs.alt || 'Embedded figure'}]`;
  children.push(
    new Paragraph({
      children: [new TextRun({ text: caption, italics: true })],
    }),
  );
  return children;
}

function buildListParagraphs(
  block: Extract<DocumentBlockNode, { readonly type: 'bulletList' | 'orderedList' }>,
  citationMap: ReadonlyMap<string, string>,
): Paragraph[] {
  const start = block.type === 'orderedList' ? (block.attrs?.start ?? 1) : 1;
  return block.content.map((item, idx) => {
    const prefix = block.type === 'orderedList' ? `${start + idx}. ` : '- ';
    const runs: TextRun[] = [new TextRun({ text: prefix })];
    for (const child of item.content) {
      if (child.type === 'paragraph' || child.type === 'heading') {
        runs.push(...buildInlineRuns(child.content, citationMap));
      }
    }
    return new Paragraph({ children: runs });
  });
}

function convertSimpleBlockToDocx(
  block: DocumentBlockNode,
  citationMap: ReadonlyMap<string, string>,
): FileChild[] | null {
  if (block.type === 'heading') {
    const heading = HEADING_MAP[block.attrs.level] ?? HeadingLevel.HEADING_1;
    return [new Paragraph({ heading, children: buildInlineRuns(block.content, citationMap) })];
  }
  if (block.type === 'paragraph') {
    return [new Paragraph({ children: buildInlineRuns(block.content, citationMap) })];
  }
  if (block.type === 'blockMath') {
    const suffix = block.attrs.label ? ` (${block.attrs.label})` : '';
    return [
      new Paragraph({
        children: [
          new TextRun({ text: `$$${block.attrs.latex}$$${suffix}`, font: 'Cambria Math' }),
        ],
      }),
    ];
  }
  if (block.type === 'codeBlock') {
    const code = (block.content ?? []).map((node) => node.text).join('');
    return [new Paragraph({ children: [new TextRun({ text: code, font: 'Courier New' })] })];
  }
  if (block.type === 'horizontalRule') {
    return [new Paragraph({ text: '---' })];
  }
  return null;
}

async function convertBlockToDocxChildren(
  block: DocumentBlockNode,
  citationMap: ReadonlyMap<string, string>,
  resolveImageBytes?: (fileId: string) => Promise<Uint8Array | null>,
): Promise<FileChild[]> {
  const simple = convertSimpleBlockToDocx(block, citationMap);
  if (simple !== null) {
    return simple;
  }
  if (block.type === 'blockquote') {
    const nested: FileChild[] = [];
    for (const child of block.content) {
      nested.push(...(await convertBlockToDocxChildren(child, citationMap, resolveImageBytes)));
    }
    return nested;
  }
  if (block.type === 'bulletList' || block.type === 'orderedList') {
    return buildListParagraphs(block, citationMap);
  }
  if (block.type === 'table') {
    return [buildDocxTable(block, citationMap)];
  }
  if (block.type === 'image') {
    return buildDocxImageBlocks(block, resolveImageBytes);
  }
  return [];
}

export async function renderDocumentToDocxBuffer(input: DocxExportRenderInput): Promise<Buffer> {
  const citationMap = new Map<string, string>();
  for (const item of input.formattedCitations.inlineCitations) {
    citationMap.set(item.citationId, item.formattedText);
  }

  const children: FileChild[] = [];
  if (input.includeTitleHeader) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.TITLE,
        children: [new TextRun({ text: input.title, bold: true })],
      }),
    );
  }

  for (const block of input.contentJson.content) {
    if (block.type === 'bibliography') {
      continue;
    }
    children.push(
      ...(await convertBlockToDocxChildren(block, citationMap, input.resolveImageBytes)),
    );
  }

  if (input.includeBibliography && input.formattedCitations.bibliography.entries.length > 0) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        children: [
          new TextRun({ text: input.formattedCitations.bibliography.heading, bold: true }),
        ],
      }),
    );
    for (const entry of input.formattedCitations.bibliography.entries) {
      children.push(new Paragraph({ children: [new TextRun({ text: entry.formattedText })] }));
    }
  }

  const doc = new Document({
    sections: [{ children }],
  });
  return Packer.toBuffer(doc);
}
