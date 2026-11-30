import {
  buildSafeExportBaseName,
  err,
  ExportDocumentInputSchema,
  ExportDocumentResponseSchema,
  ExportedFileArtifactSchema,
  ExportPreservedCountsSchema,
  extractUniqueDocumentCiteKeys,
  getExportFileExtension,
  getExportMimeType,
  ok,
  type AcademicDocJson,
  type AcademicDocument,
  type DocumentBlockNode,
  type DocumentInlineNode,
  type DocumentMark,
  type DocumentTableNode,
  type ExportDocumentInput,
  type ExportDocumentResponse,
  type ExportedFileArtifact,
  type ExportPreservedCounts,
  type FormatDocumentCitationsResponse,
  type ProjectRole,
  type Reference,
  type Result,
} from '@sunrise/shared';
import { createCslFormatterService, type CslFormatterService } from './csl-formatter-service.js';
import { renderDocumentToDocxBuffer } from './document-export-docx.js';
import { renderDocumentToPdfBytes } from './document-export-pdf.js';

export interface IoActor {
  readonly userId: string;
  readonly role: ProjectRole;
}

export interface DocumentExportServiceDeps {
  readonly getDocument: (projectId: string, documentId: string) => Promise<AcademicDocument | null>;
  readonly listProjectReferences: (projectId: string) => Promise<readonly Reference[]>;
  readonly readFileBytes?: (projectId: string, fileId: string) => Promise<Uint8Array | null>;
  readonly cslFormatter?: CslFormatterService;
}

export interface DocumentExportService {
  readonly exportDocument: (
    actor: IoActor,
    input: ExportDocumentInput,
  ) => Promise<Result<ExportDocumentResponse>>;
}

export interface InMemoryDocumentExportSeed {
  readonly documents: readonly AcademicDocument[];
  readonly references: readonly Reference[];
}

interface CountAccumulator {
  headings: number;
  tables: number;
  equations: number;
  figures: number;
}

function countInlineEquations(nodes: ReadonlyArray<DocumentInlineNode> | undefined): number {
  if (!nodes) {
    return 0;
  }
  return nodes.filter((node) => node.type === 'inlineMath').length;
}

function accumulateTableCounts(table: DocumentTableNode, acc: CountAccumulator): void {
  acc.tables += 1;
  for (const row of table.content) {
    for (const cell of row.content) {
      accumulateBlockCounts(cell.content, acc);
    }
  }
}

function accumulateSingleBlockCounts(block: DocumentBlockNode, acc: CountAccumulator): void {
  if (block.type === 'heading') {
    acc.headings += 1;
    acc.equations += countInlineEquations(block.content);
  } else if (block.type === 'paragraph') {
    acc.equations += countInlineEquations(block.content);
  } else if (block.type === 'blockMath') {
    acc.equations += 1;
  } else if (block.type === 'image') {
    acc.figures += 1;
  } else if (block.type === 'table') {
    accumulateTableCounts(block, acc);
  } else if (block.type === 'blockquote') {
    accumulateBlockCounts(block.content, acc);
  } else if (block.type === 'bulletList' || block.type === 'orderedList') {
    for (const item of block.content) {
      accumulateBlockCounts(item.content, acc);
    }
  }
}

function accumulateBlockCounts(
  blocks: ReadonlyArray<DocumentBlockNode>,
  acc: CountAccumulator,
): void {
  for (const block of blocks) {
    accumulateSingleBlockCounts(block, acc);
  }
}

function computePreservedCounts(
  doc: AcademicDocJson,
  formatted: FormatDocumentCitationsResponse,
  includeBibliography: boolean,
): ExportPreservedCounts {
  const acc: CountAccumulator = { headings: 0, tables: 0, equations: 0, figures: 0 };
  accumulateBlockCounts(doc.content, acc);
  const resolvedCitations = formatted.inlineCitations.filter((item) => !item.hasUnresolved).length;
  return ExportPreservedCountsSchema.parse({
    headings: acc.headings,
    tables: acc.tables,
    resolvedCitations,
    unresolvedCitations: formatted.unresolvedWarnings.length,
    bibliographyEntries: includeBibliography ? formatted.bibliography.entries.length : 0,
    equations: acc.equations,
    figures: acc.figures,
  });
}

function applyMarkdownMarks(text: string, marks: readonly DocumentMark[] | undefined): string {
  if (!marks || marks.length === 0) {
    return text;
  }
  let output = text;
  for (const mark of marks) {
    if (mark.type === 'code') {
      output = `\`${output}\``;
    } else if (mark.type === 'bold') {
      output = `**${output}**`;
    } else if (mark.type === 'italic') {
      output = `*${output}*`;
    } else if (mark.type === 'strike') {
      output = `~~${output}~~`;
    } else if (mark.type === 'link') {
      output = `[${output}](${mark.attrs.href})`;
    }
  }
  return output;
}

function renderInlineMarkdown(
  nodes: ReadonlyArray<DocumentInlineNode> | undefined,
  citationMap: ReadonlyMap<string, string>,
): string {
  if (!nodes) {
    return '';
  }
  return nodes
    .map((node) => {
      if (node.type === 'text') {
        return applyMarkdownMarks(node.text, node.marks);
      }
      if (node.type === 'hardBreak') {
        return '  \n';
      }
      if (node.type === 'citation') {
        return citationMap.get(node.attrs.citationId) ?? `[@${node.attrs.citeKeys.join('; @')}]`;
      }
      if (node.type === 'inlineMath') {
        return `$${node.attrs.latex}$`;
      }
      return `@${node.attrs.label}`;
    })
    .join('');
}

function renderMarkdownTable(
  table: DocumentTableNode,
  citationMap: ReadonlyMap<string, string>,
): string {
  const lines: string[] = [];
  for (let rowIdx = 0; rowIdx < table.content.length; rowIdx += 1) {
    const row = table.content[rowIdx];
    if (!row) {
      continue;
    }
    const cells = row.content.map((cell) =>
      cell.content
        .map((child) =>
          child.type === 'paragraph' || child.type === 'heading'
            ? renderInlineMarkdown(child.content, citationMap)
            : '',
        )
        .join(' ')
        .replace(/\|/g, '\\|')
        .trim(),
    );
    lines.push(`| ${cells.join(' | ')} |`);
    if (rowIdx === 0) {
      lines.push(`| ${cells.map(() => '---').join(' | ')} |`);
    }
  }
  return lines.join('\n');
}

function renderSimpleMarkdownBlock(
  block: DocumentBlockNode,
  citationMap: ReadonlyMap<string, string>,
): string | null {
  if (block.type === 'heading') {
    return `${'#'.repeat(block.attrs.level)} ${renderInlineMarkdown(block.content, citationMap)}`;
  }
  if (block.type === 'paragraph') {
    return renderInlineMarkdown(block.content, citationMap);
  }
  if (block.type === 'blockMath') {
    return `$$\n${block.attrs.latex}\n$$`;
  }
  if (block.type === 'codeBlock') {
    const lang = block.attrs.language ?? '';
    const code = (block.content ?? []).map((node) => node.text).join('');
    return `\`\`\`${lang}\n${code}\n\`\`\``;
  }
  if (block.type === 'horizontalRule') {
    return '---';
  }
  return null;
}

function renderMarkdownList(
  block: Extract<DocumentBlockNode, { readonly type: 'bulletList' | 'orderedList' }>,
  citationMap: ReadonlyMap<string, string>,
): string {
  const start = block.type === 'orderedList' ? (block.attrs?.start ?? 1) : 1;
  return block.content
    .map((item, idx) => {
      const prefix = block.type === 'orderedList' ? `${start + idx}. ` : '- ';
      const text = item.content.map((child) => renderMarkdownBlock(child, citationMap)).join(' ');
      return `${prefix}${text}`;
    })
    .join('\n');
}

function renderMarkdownBlock(
  block: DocumentBlockNode,
  citationMap: ReadonlyMap<string, string>,
): string {
  const simple = renderSimpleMarkdownBlock(block, citationMap);
  if (simple !== null) {
    return simple;
  }
  if (block.type === 'blockquote') {
    return block.content.map((child) => `> ${renderMarkdownBlock(child, citationMap)}`).join('\n');
  }
  if (block.type === 'bulletList' || block.type === 'orderedList') {
    return renderMarkdownList(block, citationMap);
  }
  if (block.type === 'table') {
    return renderMarkdownTable(block, citationMap);
  }
  if (block.type === 'image') {
    const captionLine = block.attrs.caption ? `\n*${block.attrs.caption}*` : '';
    return `![${block.attrs.alt}](${block.attrs.src})${captionLine}`;
  }
  return '';
}

function renderDocumentToMarkdown(
  doc: AcademicDocument,
  formatted: FormatDocumentCitationsResponse,
  includeTitleHeader: boolean,
  includeBibliography: boolean,
): string {
  const citationMap = new Map<string, string>();
  for (const item of formatted.inlineCitations) {
    citationMap.set(item.citationId, item.formattedText);
  }
  const sections: string[] = [];
  if (includeTitleHeader) {
    sections.push(`# ${doc.title}`);
  }
  for (const block of doc.contentJson.content) {
    const rendered = renderMarkdownBlock(block, citationMap);
    if (rendered.length > 0) {
      sections.push(rendered);
    }
  }
  if (includeBibliography && formatted.bibliography.entries.length > 0) {
    const bibLines = formatted.bibliography.entries.map((entry) => `- ${entry.formattedText}`);
    sections.push(`## ${formatted.bibliography.heading}\n\n${bibLines.join('\n')}`);
  }
  return `${sections.join('\n\n')}\n`;
}

function escapeLatexText(text: string): string {
  return text
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([#$%&_{}])/g, '\\$1')
    .replace(/\^/g, '\\textasciicircum{}')
    .replace(/~/g, '\\textasciitilde{}');
}

function renderLatexTextNode(node: Extract<DocumentInlineNode, { readonly type: 'text' }>): string {
  let content = escapeLatexText(node.text);
  if (node.marks?.some((m) => m.type === 'bold')) {
    content = `\\textbf{${content}}`;
  }
  if (node.marks?.some((m) => m.type === 'italic')) {
    content = `\\textit{${content}}`;
  }
  if (node.marks?.some((m) => m.type === 'code')) {
    content = `\\texttt{${content}}`;
  }
  return content;
}

function renderInlineLatex(nodes: ReadonlyArray<DocumentInlineNode> | undefined): string {
  if (!nodes) {
    return '';
  }
  return nodes
    .map((node) => {
      if (node.type === 'text') {
        return renderLatexTextNode(node);
      }
      if (node.type === 'hardBreak') {
        return '\\\\\n';
      }
      if (node.type === 'citation') {
        return `\\cite{${node.attrs.citeKeys.join(',')}}`;
      }
      if (node.type === 'inlineMath') {
        return `$${node.attrs.latex}$`;
      }
      return escapeLatexText(`@${node.attrs.label}`);
    })
    .join('');
}

const LATEX_HEADINGS = [
  '\\section',
  '\\subsection',
  '\\subsubsection',
  '\\paragraph',
  '\\subparagraph',
  '\\subparagraph',
];

function renderLatexTable(table: DocumentTableNode): string {
  const maxCols = Math.max(1, ...table.content.map((row) => row.content.length));
  const spec = 'l'.repeat(maxCols);
  const rows = table.content.map((row) =>
    row.content
      .map((cell) =>
        cell.content
          .map((child) =>
            child.type === 'paragraph' || child.type === 'heading'
              ? renderInlineLatex(child.content)
              : '',
          )
          .join(' '),
      )
      .join(' & '),
  );
  return `\\begin{tabular}{${spec}}\n${rows.join(' \\\\\n')} \\\\\n\\end{tabular}`;
}

function renderSimpleLatexBlock(block: DocumentBlockNode): string | null {
  if (block.type === 'heading') {
    const cmd = LATEX_HEADINGS[block.attrs.level - 1] ?? '\\section';
    return `${cmd}{${renderInlineLatex(block.content)}}`;
  }
  if (block.type === 'paragraph') {
    return renderInlineLatex(block.content);
  }
  if (block.type === 'blockMath') {
    const labelLine = block.attrs.label ? `\n\\label{${block.attrs.label}}` : '';
    return `\\begin{equation}${labelLine}\n${block.attrs.latex}\n\\end{equation}`;
  }
  if (block.type === 'codeBlock') {
    const code = (block.content ?? []).map((node) => node.text).join('');
    return `\\begin{verbatim}\n${code}\n\\end{verbatim}`;
  }
  if (block.type === 'horizontalRule') {
    return '\\hrulefill';
  }
  return null;
}

function renderLatexBlock(block: DocumentBlockNode): string {
  const simple = renderSimpleLatexBlock(block);
  if (simple !== null) {
    return simple;
  }
  if (block.type === 'blockquote') {
    const body = block.content.map(renderLatexBlock).join('\n\n');
    return `\\begin{quote}\n${body}\n\\end{quote}`;
  }
  if (block.type === 'bulletList' || block.type === 'orderedList') {
    const env = block.type === 'orderedList' ? 'enumerate' : 'itemize';
    const items = block.content
      .map((item) => `\\item ${item.content.map(renderLatexBlock).join(' ')}`)
      .join('\n');
    return `\\begin{${env}}\n${items}\n\\end{${env}}`;
  }
  if (block.type === 'table') {
    return renderLatexTable(block);
  }
  if (block.type === 'image') {
    const caption = escapeLatexText(block.attrs.caption ?? block.attrs.alt);
    return `\\begin{figure}[htbp]\n\\centering\n\\caption{${caption}}\n\\end{figure}`;
  }
  return '';
}

function serializeReferenceToBibtex(ref: Reference): string {
  const entryType = ref.journal ? 'article' : 'misc';
  const authorStr = ref.authors
    .map((a) => (a.given.trim().length > 0 ? `${a.family}, ${a.given}` : a.family))
    .join(' and ');
  const fields: string[] = [`  title = {${ref.title}}`];
  if (authorStr.length > 0) {
    fields.push(`  author = {${authorStr}}`);
  }
  if (ref.year !== null) {
    fields.push(`  year = {${ref.year}}`);
  }
  if (ref.journal) {
    fields.push(`  journal = {${ref.journal}}`);
  }
  if (ref.volume) {
    fields.push(`  volume = {${ref.volume}}`);
  }
  if (ref.issue) {
    fields.push(`  number = {${ref.issue}}`);
  }
  if (ref.pages) {
    fields.push(`  pages = {${ref.pages}}`);
  }
  if (ref.doi) {
    fields.push(`  doi = {${ref.doi}}`);
  }
  return `@${entryType}{${ref.citeKey},\n${fields.join(',\n')}\n}`;
}

function renderDocumentToLatexBundle(
  doc: AcademicDocument,
  references: readonly Reference[],
  includeTitleHeader: boolean,
  includeBibliography: boolean,
): { readonly tex: string; readonly bib: string } {
  const preamble = [
    '\\documentclass{article}',
    '\\usepackage{amsmath,amssymb,graphicx}',
    ...(includeTitleHeader ? [`\\title{${escapeLatexText(doc.title)}}`] : []),
    '\\begin{document}',
    ...(includeTitleHeader ? ['\\maketitle'] : []),
  ];
  const bodyBlocks = doc.contentJson.content.map(renderLatexBlock).filter((s) => s.length > 0);
  const footer = includeBibliography
    ? ['\\bibliographystyle{plain}', '\\bibliography{references}', '\\end{document}']
    : ['\\end{document}'];

  const citedLower = new Set(
    extractUniqueDocumentCiteKeys(doc.contentJson).map((key) => key.toLowerCase()),
  );
  const citedRefs = references.filter((ref) => citedLower.has(ref.citeKey.toLowerCase()));
  const bibContent =
    citedRefs.length > 0
      ? `${citedRefs.map(serializeReferenceToBibtex).join('\n\n')}\n`
      : '% No cited references in manuscript\n';

  return {
    tex: `${[...preamble, ...bodyBlocks, ...footer].join('\n\n')}\n`,
    bib: bibContent,
  };
}

function buildUtf8Artifact(
  fileName: string,
  mimeType: string,
  content: string,
): ExportedFileArtifact {
  return ExportedFileArtifactSchema.parse({
    fileName,
    mimeType,
    encoding: 'utf8',
    content,
    sizeBytes: Buffer.byteLength(content, 'utf8'),
  });
}

function buildBase64Artifact(
  fileName: string,
  mimeType: string,
  bytes: Uint8Array,
): ExportedFileArtifact {
  const content = Buffer.from(bytes).toString('base64');
  return ExportedFileArtifactSchema.parse({
    fileName,
    mimeType,
    encoding: 'base64',
    content,
    sizeBytes: bytes.byteLength,
  });
}

async function buildExportArtifacts(params: {
  readonly parsed: ReturnType<typeof ExportDocumentInputSchema.parse>;
  readonly document: AcademicDocument;
  readonly references: readonly Reference[];
  readonly formatted: FormatDocumentCitationsResponse;
  readonly resolveImageBytes?: (fileId: string) => Promise<Uint8Array | null>;
}): Promise<{
  readonly primaryFile: ExportedFileArtifact;
  readonly companionFiles: ExportedFileArtifact[];
  readonly extraWarnings: string[];
}> {
  const { parsed, document, references, formatted, resolveImageBytes } = params;
  const baseName = buildSafeExportBaseName(document.title);
  const primaryFileName = `${baseName}.${getExportFileExtension(parsed.format)}`;
  const mimeType = getExportMimeType(parsed.format);

  if (parsed.format === 'markdown') {
    const md = renderDocumentToMarkdown(
      document,
      formatted,
      parsed.includeTitleHeader,
      parsed.includeBibliography,
    );
    return {
      primaryFile: buildUtf8Artifact(primaryFileName, mimeType, md),
      companionFiles: [],
      extraWarnings: [],
    };
  }
  if (parsed.format === 'latex') {
    const bundle = renderDocumentToLatexBundle(
      document,
      references,
      parsed.includeTitleHeader,
      parsed.includeBibliography,
    );
    return {
      primaryFile: buildUtf8Artifact(primaryFileName, mimeType, bundle.tex),
      companionFiles: [buildUtf8Artifact('references.bib', 'application/x-bibtex', bundle.bib)],
      extraWarnings: [],
    };
  }
  if (parsed.format === 'docx') {
    const docxBuffer = await renderDocumentToDocxBuffer({
      title: document.title,
      contentJson: document.contentJson,
      formattedCitations: formatted,
      includeTitleHeader: parsed.includeTitleHeader,
      includeBibliography: parsed.includeBibliography,
      ...(resolveImageBytes ? { resolveImageBytes } : {}),
    });
    return {
      primaryFile: buildBase64Artifact(primaryFileName, mimeType, docxBuffer),
      companionFiles: [],
      extraWarnings: [],
    };
  }
  const pdfWarnings: string[] = [];
  const pdfBytes = await renderDocumentToPdfBytes({
    title: document.title,
    contentJson: document.contentJson,
    formattedCitations: formatted,
    includeTitleHeader: parsed.includeTitleHeader,
    includeBibliography: parsed.includeBibliography,
    paperSize: parsed.paperSize,
    ...(resolveImageBytes ? { resolveImageBytes } : {}),
    warnings: pdfWarnings,
  });
  return {
    primaryFile: buildBase64Artifact(primaryFileName, mimeType, pdfBytes),
    companionFiles: [],
    extraWarnings: pdfWarnings,
  };
}

export function createDocumentExportService(
  deps: DocumentExportServiceDeps,
): DocumentExportService {
  const cslFormatter = deps.cslFormatter ?? createCslFormatterService();

  return {
    exportDocument: async (_actor, input): Promise<Result<ExportDocumentResponse>> => {
      const parsed = ExportDocumentInputSchema.safeParse(input);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid document export payload',
        });
      }

      const document = await deps.getDocument(parsed.data.projectId, parsed.data.documentId);
      if (!document || document.projectId !== parsed.data.projectId) {
        return err({ code: 'NOT_FOUND', message: 'Document not found' });
      }

      const references = await deps.listProjectReferences(parsed.data.projectId);
      const effectiveStyleId = parsed.data.styleId ?? document.citationStyleId;
      const formattedResult = cslFormatter.formatDocument({
        styleId: effectiveStyleId,
        contentJson: document.contentJson,
        references,
      });
      if (!formattedResult.ok) {
        return formattedResult;
      }

      const resolveImageBytes = deps.readFileBytes
        ? (fileId: string) =>
            deps.readFileBytes?.(parsed.data.projectId, fileId) ?? Promise.resolve(null)
        : undefined;
      const { primaryFile, companionFiles, extraWarnings } = await buildExportArtifacts({
        parsed: parsed.data,
        document,
        references,
        formatted: formattedResult.value,
        ...(resolveImageBytes ? { resolveImageBytes } : {}),
      });

      return ok(
        ExportDocumentResponseSchema.parse({
          documentId: document.id,
          documentVersion: document.version,
          format: parsed.data.format,
          styleId: effectiveStyleId,
          primaryFile,
          companionFiles,
          preservedCounts: computePreservedCounts(
            document.contentJson,
            formattedResult.value,
            parsed.data.includeBibliography,
          ),
          warnings: [
            ...formattedResult.value.unresolvedWarnings.map((warning) => warning.message),
            ...extraWarnings,
          ],
        }),
      );
    },
  };
}

export function createInMemoryDocumentExportService(
  seed: InMemoryDocumentExportSeed,
): DocumentExportService {
  const byId = new Map<string, AcademicDocument>();
  for (const doc of seed.documents) {
    byId.set(doc.id, doc);
  }
  return createDocumentExportService({
    getDocument: async (projectId, documentId) => {
      const found = byId.get(documentId);
      return found && found.projectId === projectId ? found : null;
    },
    listProjectReferences: async (projectId) =>
      seed.references.filter((ref) => ref.projectId === projectId),
  });
}
