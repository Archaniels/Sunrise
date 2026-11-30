import {
  LatexRenderResultSchema,
  validateLatexSyntaxBasics,
  type LatexDisplayMode,
  type LatexRenderResult,
} from '@sunrise/shared';
import katex from 'katex';

function extractKatexErrorDetails(error: unknown): {
  readonly message: string;
  readonly position: number | null;
  readonly token: string | null;
} {
  if (error instanceof katex.ParseError) {
    const pos = typeof error.position === 'number' && error.position >= 0 ? error.position : null;
    const rawMsg = error.message.trim();
    return {
      message: rawMsg.length > 0 ? rawMsg.slice(0, 500) : 'Invalid LaTeX syntax',
      position: pos,
      token: null,
    };
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return {
      message: error.message.trim().slice(0, 500),
      position: null,
      token: null,
    };
  }
  return {
    message: 'Failed to render LaTeX expression',
    position: null,
    token: null,
  };
}

export function renderLatexEquation(latex: string, mode: LatexDisplayMode): LatexRenderResult {
  const basicError = validateLatexSyntaxBasics(latex);
  if (basicError !== null) {
    return LatexRenderResultSchema.parse({
      valid: false,
      mode,
      latex,
      error: basicError,
      fallbackText: latex,
    });
  }

  try {
    const html = katex.renderToString(latex, {
      displayMode: mode === 'block',
      throwOnError: true,
      strict: 'ignore',
      trust: false,
    });
    return LatexRenderResultSchema.parse({
      valid: true,
      mode,
      latex,
      html,
      plainFallback: latex,
    });
  } catch (error: unknown) {
    const details = extractKatexErrorDetails(error);
    return LatexRenderResultSchema.parse({
      valid: false,
      mode,
      latex,
      error: {
        code: 'LATEX_SYNTAX_ERROR',
        message: details.message,
        position: details.position,
        token: details.token,
      },
      fallbackText: latex,
    });
  }
}

export function renderLatexSafeHtml(latex: string, mode: LatexDisplayMode): string {
  return katex.renderToString(latex, {
    displayMode: mode === 'block',
    throwOnError: false,
    strict: 'ignore',
    trust: false,
  });
}
