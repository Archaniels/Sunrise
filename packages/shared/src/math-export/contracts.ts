import { z } from 'zod';
import { UuidSchema } from '../auth/contracts.js';
import {
  AcademicDocumentSchema,
  CslStyleIdSchema,
  DEFAULT_CITATION_STYLE_ID,
  MAX_BLOCK_MATH_ATTR_CHARS,
  MAX_DOCUMENT_TITLE_CHARS,
  MAX_INLINE_MATH_ATTR_CHARS,
} from '../documents/contracts.js';
import { SafeFileNameSchema } from '../files/contracts.js';

export const LATEX_DISPLAY_MODES = ['inline', 'block'] as const;

export const LatexDisplayModeSchema = z.enum(LATEX_DISPLAY_MODES);

export type LatexDisplayMode = z.infer<typeof LatexDisplayModeSchema>;

export const MAX_INLINE_LATEX_CHARS = MAX_INLINE_MATH_ATTR_CHARS;
export const MAX_BLOCK_LATEX_CHARS = MAX_BLOCK_MATH_ATTR_CHARS;

export const LatexEquationNodeSchema = z
  .object({
    mode: LatexDisplayModeSchema,
    latex: z.string().max(MAX_BLOCK_LATEX_CHARS),
    label: z.string().trim().max(120).nullable().default(null),
  })
  .refine(
    (node) => node.mode !== 'inline' || node.latex.length <= MAX_INLINE_LATEX_CHARS,
    'Inline LaTeX exceeds maximum character limit',
  );

export type LatexEquationNode = z.input<typeof LatexEquationNodeSchema>;

export const LATEX_ERROR_CODES = [
  'LATEX_EMPTY',
  'LATEX_UNBALANCED_DELIMITERS',
  'LATEX_SYNTAX_ERROR',
] as const;

export const LatexErrorCodeSchema = z.enum(LATEX_ERROR_CODES);

export type LatexErrorCode = z.infer<typeof LatexErrorCodeSchema>;

export const LatexSyntaxErrorSchema = z.object({
  code: LatexErrorCodeSchema,
  message: z.string().min(1).max(500),
  position: z.number().int().min(0).nullable(),
  token: z.string().max(120).nullable(),
});

export type LatexSyntaxError = z.infer<typeof LatexSyntaxErrorSchema>;

export const LatexRenderResultSchema = z.discriminatedUnion('valid', [
  z.object({
    valid: z.literal(true),
    mode: LatexDisplayModeSchema,
    latex: z.string().max(MAX_BLOCK_LATEX_CHARS),
    html: z.string().min(1).max(500000),
    plainFallback: z.string().max(MAX_BLOCK_LATEX_CHARS),
  }),
  z.object({
    valid: z.literal(false),
    mode: LatexDisplayModeSchema,
    latex: z.string().max(MAX_BLOCK_LATEX_CHARS),
    error: LatexSyntaxErrorSchema,
    fallbackText: z.string().max(MAX_BLOCK_LATEX_CHARS),
  }),
]);

export type LatexRenderResult = z.infer<typeof LatexRenderResultSchema>;

export const ParsedLatexSegmentSchema = z.object({
  mode: LatexDisplayModeSchema,
  latex: z.string().min(1).max(MAX_BLOCK_LATEX_CHARS),
  startIndex: z.number().int().min(0),
  endIndex: z.number().int().min(1),
});

export type ParsedLatexSegment = z.infer<typeof ParsedLatexSegmentSchema>;

function isEscapedDollar(text: string, index: number): boolean {
  let backslashes = 0;
  let cursor = index - 1;
  while (cursor >= 0 && text[cursor] === '\\') {
    backslashes += 1;
    cursor -= 1;
  }
  return backslashes % 2 === 1;
}

function findNextUnescapedDelimiter(text: string, from: number, delimiter: '$$' | '$'): number {
  let cursor = from;
  while (cursor < text.length) {
    if (text.startsWith(delimiter, cursor) && !isEscapedDollar(text, cursor)) {
      if (delimiter === '$' && text[cursor + 1] === '$') {
        cursor += 2;
        continue;
      }
      return cursor;
    }
    cursor += 1;
  }
  return -1;
}

export function parseLatexDelimiters(text: string): {
  readonly segments: ParsedLatexSegment[];
  readonly hasUnclosedDelimiter: boolean;
} {
  const segments: ParsedLatexSegment[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    if (text[cursor] !== '$' || isEscapedDollar(text, cursor)) {
      cursor += 1;
      continue;
    }
    const isBlock = text[cursor + 1] === '$';
    const delimiter: '$$' | '$' = isBlock ? '$$' : '$';
    const contentStart = cursor + delimiter.length;
    const closingIndex = findNextUnescapedDelimiter(text, contentStart, delimiter);
    if (closingIndex === -1) {
      return { segments, hasUnclosedDelimiter: true };
    }
    const rawLatex = text.slice(contentStart, closingIndex).trim();
    if (rawLatex.length > 0) {
      segments.push({
        mode: isBlock ? 'block' : 'inline',
        latex: rawLatex,
        startIndex: cursor,
        endIndex: closingIndex + delimiter.length,
      });
    }
    cursor = closingIndex + delimiter.length;
  }
  return { segments, hasUnclosedDelimiter: false };
}

function checkBalancedBraces(latex: string): LatexSyntaxError | null {
  let depth = 0;
  let lastOpenPos = 0;
  for (let i = 0; i < latex.length; i += 1) {
    const ch = latex[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '{') {
      depth += 1;
      lastOpenPos = i;
    } else if (ch === '}') {
      depth -= 1;
      if (depth < 0) {
        return {
          code: 'LATEX_UNBALANCED_DELIMITERS',
          message: 'Unexpected closing brace "}" in LaTeX expression',
          position: i,
          token: '}',
        };
      }
    }
  }
  if (depth > 0) {
    return {
      code: 'LATEX_UNBALANCED_DELIMITERS',
      message: 'Unclosed opening brace "{" in LaTeX expression',
      position: lastOpenPos,
      token: '{',
    };
  }
  return null;
}

const BEGIN_END_REGEX = /\\(begin|end)\{([a-zA-Z*]+)\}/g;

function checkBalancedEnvironments(latex: string): LatexSyntaxError | null {
  const stack: Array<{ readonly env: string; readonly pos: number }> = [];
  const regex = new RegExp(BEGIN_END_REGEX.source, 'g');
  let match = regex.exec(latex);
  while (match !== null) {
    const kind = match[1];
    const env = match[2] ?? '';
    if (kind === 'begin') {
      stack.push({ env, pos: match.index });
    } else {
      const top = stack.pop();
      if (!top || top.env !== env) {
        return {
          code: 'LATEX_UNBALANCED_DELIMITERS',
          message: `Mismatched \\end{${env}} environment in LaTeX expression`,
          position: match.index,
          token: `\\end{${env}}`,
        };
      }
    }
    match = regex.exec(latex);
  }
  const unclosed = stack.pop();
  if (unclosed) {
    return {
      code: 'LATEX_UNBALANCED_DELIMITERS',
      message: `Unclosed \\begin{${unclosed.env}} environment in LaTeX expression`,
      position: unclosed.pos,
      token: `\\begin{${unclosed.env}}`,
    };
  }
  return null;
}

export function validateLatexSyntaxBasics(latex: string): LatexSyntaxError | null {
  if (latex.trim().length === 0) {
    return {
      code: 'LATEX_EMPTY',
      message: 'LaTeX expression cannot be empty',
      position: 0,
      token: null,
    };
  }
  const braceError = checkBalancedBraces(latex);
  if (braceError !== null) {
    return braceError;
  }
  return checkBalancedEnvironments(latex);
}

export const MAX_DOCX_IMPORT_BYTES = 25 * 1024 * 1024;
export const MAX_DOCX_IMPORT_BASE64_CHARS = Math.ceil((MAX_DOCX_IMPORT_BYTES * 4) / 3) + 4;

export const ImportDocxInputSchema = z
  .object({
    projectId: UuidSchema,
    title: z.string().trim().min(1).max(MAX_DOCUMENT_TITLE_CHARS).optional(),
    sourceFileId: UuidSchema.optional(),
    docxBase64: z.string().min(4).max(MAX_DOCX_IMPORT_BASE64_CHARS).optional(),
    citationStyleId: CslStyleIdSchema.default(DEFAULT_CITATION_STYLE_ID),
  })
  .refine(
    (input) => input.sourceFileId !== undefined || input.docxBase64 !== undefined,
    'Either sourceFileId or docxBase64 must be provided for DOCX import',
  );

export type ImportDocxInput = z.input<typeof ImportDocxInputSchema>;

export const DOCX_IMPORT_WARNING_CODES = [
  'UNSUPPORTED_ELEMENT',
  'IMAGE_SKIPPED',
  'TABLE_SIMPLIFIED',
  'STYLE_FALLBACK',
] as const;

export const DocxImportWarningCodeSchema = z.enum(DOCX_IMPORT_WARNING_CODES);

export type DocxImportWarningCode = z.infer<typeof DocxImportWarningCodeSchema>;

export const DocxImportWarningSchema = z.object({
  code: DocxImportWarningCodeSchema,
  message: z.string().min(1).max(400),
});

export type DocxImportWarning = z.infer<typeof DocxImportWarningSchema>;

export const ImportDocxResponseSchema = z.object({
  document: AcademicDocumentSchema,
  warnings: z.array(DocxImportWarningSchema),
  importedHeadingCount: z.number().int().min(0),
  importedTableCount: z.number().int().min(0),
  importedParagraphCount: z.number().int().min(0),
});

export type ImportDocxResponse = z.infer<typeof ImportDocxResponseSchema>;

export const DOCUMENT_EXPORT_FORMATS = ['pdf', 'docx', 'markdown', 'latex'] as const;

export const DocumentExportFormatSchema = z.enum(DOCUMENT_EXPORT_FORMATS);

export type DocumentExportFormat = z.infer<typeof DocumentExportFormatSchema>;

export const PAPER_SIZES = ['letter', 'a4'] as const;

export const PaperSizeSchema = z.enum(PAPER_SIZES);

export type PaperSize = z.infer<typeof PaperSizeSchema>;

export const ExportDocumentInputSchema = z.object({
  projectId: UuidSchema,
  documentId: UuidSchema,
  format: DocumentExportFormatSchema,
  styleId: CslStyleIdSchema.optional(),
  includeBibliography: z.boolean().default(true),
  includeTitleHeader: z.boolean().default(true),
  paperSize: PaperSizeSchema.default('letter'),
});

export type ExportDocumentInput = z.input<typeof ExportDocumentInputSchema>;

export const ExportedFileArtifactSchema = z.object({
  fileName: SafeFileNameSchema,
  mimeType: z.string().min(1).max(160),
  encoding: z.enum(['utf8', 'base64']),
  content: z.string().min(1),
  sizeBytes: z.number().int().min(1),
});

export type ExportedFileArtifact = z.infer<typeof ExportedFileArtifactSchema>;

export const ExportPreservedCountsSchema = z.object({
  headings: z.number().int().min(0),
  tables: z.number().int().min(0),
  resolvedCitations: z.number().int().min(0),
  unresolvedCitations: z.number().int().min(0),
  bibliographyEntries: z.number().int().min(0),
  equations: z.number().int().min(0),
  figures: z.number().int().min(0),
});

export type ExportPreservedCounts = z.infer<typeof ExportPreservedCountsSchema>;

export const ExportDocumentResponseSchema = z.object({
  documentId: UuidSchema,
  documentVersion: z.number().int().min(1),
  format: DocumentExportFormatSchema,
  styleId: CslStyleIdSchema,
  primaryFile: ExportedFileArtifactSchema,
  companionFiles: z.array(ExportedFileArtifactSchema).max(4),
  preservedCounts: ExportPreservedCountsSchema,
  warnings: z.array(z.string().min(1).max(400)),
});

export type ExportDocumentResponse = z.infer<typeof ExportDocumentResponseSchema>;

export const SaveExportBundleInputSchema = z.object({
  primaryFile: ExportedFileArtifactSchema,
  companionFiles: z.array(ExportedFileArtifactSchema).max(4).default([]),
});

export type SaveExportBundleInput = z.input<typeof SaveExportBundleInputSchema>;

export const SaveExportBundleOutputSchema = z.object({
  saved: z.boolean(),
  canceled: z.boolean(),
  savedFileNames: z.array(SafeFileNameSchema).max(5),
});

export type SaveExportBundleOutput = z.infer<typeof SaveExportBundleOutputSchema>;

const EXPORT_MIME_MAP: Readonly<Record<DocumentExportFormat, string>> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  markdown: 'text/markdown',
  latex: 'application/x-tex',
};

const EXPORT_EXT_MAP: Readonly<Record<DocumentExportFormat, string>> = {
  pdf: 'pdf',
  docx: 'docx',
  markdown: 'md',
  latex: 'tex',
};

export function getExportMimeType(format: DocumentExportFormat): string {
  return EXPORT_MIME_MAP[format];
}

export function getExportFileExtension(format: DocumentExportFormat): string {
  return EXPORT_EXT_MAP[format];
}

export function buildSafeExportBaseName(title: string): string {
  const cleaned = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : 'sunrise-document';
}
