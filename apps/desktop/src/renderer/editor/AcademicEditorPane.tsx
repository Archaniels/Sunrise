import 'katex/dist/katex.min.css';
import {
  AcademicDocJsonSchema,
  BUILTIN_CSL_STYLE_IDS,
  countDocumentWords,
  type AcademicDocJson,
  type AcademicDocument,
  type CslStyleId,
  type DocumentAutosaveState,
  type DocumentComment,
  type FormatDocumentCitationsResponse,
  type LatexDisplayMode,
  type MentionAutocompleteResponse,
  type ProjectRole,
} from '@sunrise/shared';
import type { JSONContent } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/react';
import katex from 'katex';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { renderLatexEquation } from './katex-renderer.js';
import {
  createMentionAutocompleteController,
  flattenMentionSuggestions,
} from './mention-autocomplete-state.js';
import { createAcademicEditorExtensions } from './tiptap-extensions.js';

function toTipTapJsonContent(doc: AcademicDocJson): JSONContent {
  const parsed: unknown = JSON.parse(JSON.stringify(doc));
  return typeof parsed === 'object' && parsed !== null ? (parsed as JSONContent) : { type: 'doc' };
}

export interface AcademicEditorPaneProps {
  readonly document: AcademicDocument;
  readonly role: ProjectRole;
  readonly autosaveState: DocumentAutosaveState;
  readonly formattedCitations?: FormatDocumentCitationsResponse | null;
  readonly comments?: readonly DocumentComment[];
  readonly mentionResults?: MentionAutocompleteResponse | null;
  readonly onContentChange?: (contentJson: AcademicDocJson) => void;
  readonly onStyleChange?: (styleId: CslStyleId) => void;
  readonly onMentionQuery?: (query: string) => void;
  readonly onReloadConflict?: (serverDoc: AcademicDocument) => void;
}

export interface LatexPreviewProps {
  readonly latex: string;
  readonly mode: LatexDisplayMode;
}

export function LatexEquationPreview({ latex, mode }: LatexPreviewProps): ReactElement {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const validation = useMemo(() => renderLatexEquation(latex, mode), [latex, mode]);

  useEffect(() => {
    const target = containerRef.current;
    if (!target || !validation.valid) {
      return;
    }
    katex.render(latex, target, {
      displayMode: mode === 'block',
      throwOnError: false,
      strict: 'ignore',
      trust: false,
    });
  }, [latex, mode, validation.valid]);

  if (!validation.valid) {
    return (
      <span
        role="alert"
        data-latex-error={validation.error.code}
        className="sunrise-latex-error text-xs text-red-600"
      >
        {validation.fallbackText} ({validation.error.message})
      </span>
    );
  }

  return <span ref={containerRef} data-latex-mode={mode} className="sunrise-latex-preview" />;
}

export function AcademicEditorPane({
  document,
  autosaveState,
  formattedCitations,
  comments = [],
  mentionResults = null,
  onContentChange,
  onStyleChange,
  onMentionQuery,
  onReloadConflict,
}: AcademicEditorPaneProps): ReactElement {
  const mentionController = useMemo(() => createMentionAutocompleteController(), []);
  const [mentionOpen, setMentionOpen] = useState(false);

  const extensions = useMemo(
    () =>
      createAcademicEditorExtensions({
        onQueryChange: (query) => {
          mentionController.open(query);
          setMentionOpen(true);
          onMentionQuery?.(query);
        },
        onClose: () => {
          mentionController.close();
          setMentionOpen(false);
        },
      }),
    [mentionController, onMentionQuery],
  );

  const editor = useEditor({
    extensions,
    content: toTipTapJsonContent(document.contentJson),
    editable: !autosaveState.isReadOnly,
    onUpdate: ({ editor: instance }) => {
      const parsed = AcademicDocJsonSchema.safeParse(instance.getJSON());
      if (parsed.success) {
        onContentChange?.(parsed.data);
      }
    },
  });

  const suggestionItems = useMemo(
    () => flattenMentionSuggestions(mentionResults),
    [mentionResults],
  );
  const wordCount = countDocumentWords(document.contentJson);
  const activeConflict = autosaveState.conflict;

  return (
    <section className="flex h-full flex-col gap-3 p-4" data-document-id={document.id}>
      <header className="flex items-center justify-between border-b pb-2">
        <div>
          <h1 className="text-lg font-semibold">{document.title}</h1>
          <span className="text-xs text-slate-500">
            v{autosaveState.serverVersion} · {wordCount} words · {autosaveState.saveStatus}
          </span>
        </div>
        <select
          aria-label="Citation style"
          value={document.citationStyleId}
          disabled={autosaveState.isReadOnly}
          onChange={(event) => onStyleChange?.(event.target.value as CslStyleId)}
        >
          {BUILTIN_CSL_STYLE_IDS.map((styleId) => (
            <option key={styleId} value={styleId}>
              {styleId.toUpperCase()}
            </option>
          ))}
        </select>
      </header>

      {activeConflict && (
        <div role="alert" className="rounded border border-amber-400 bg-amber-50 p-2 text-xs">
          <span>Version conflict: server is at v{activeConflict.currentVersion}.</span>
          <button
            type="button"
            className="ml-2 underline"
            onClick={() => onReloadConflict?.(activeConflict.serverDocument)}
          >
            Reload latest
          </button>
        </div>
      )}

      <div className="flex-1 overflow-auto">
        <EditorContent editor={editor} />
      </div>

      {mentionOpen && suggestionItems.length > 0 && (
        <ul role="listbox" aria-label="Mention suggestions" className="rounded border bg-white p-2">
          {suggestionItems.map((item, idx) => (
            <li key={`${item.source}-${idx}`} className="py-1 text-xs">
              {item.source === 'project_reference'
                ? `${item.citeKey} — ${item.title}`
                : item.source === 'project_file'
                  ? `${item.name} (${item.virtualPath})`
                  : `${item.paper.title} (${item.paper.year ?? 'n.d.'})`}
            </li>
          ))}
        </ul>
      )}

      {formattedCitations && formattedCitations.bibliography.entries.length > 0 && (
        <aside aria-label="Auto-generated bibliography" className="border-t pt-3">
          <h2 className="text-sm font-semibold">{formattedCitations.bibliography.heading}</h2>
          <ol className="mt-1 space-y-1 text-xs">
            {formattedCitations.bibliography.entries.map((entry) => (
              <li key={entry.referenceId}>{entry.formattedText}</li>
            ))}
          </ol>
        </aside>
      )}

      {comments.length > 0 && (
        <aside aria-label="Document comments" className="border-t pt-2 text-xs">
          <h2 className="font-semibold">Comments ({comments.length})</h2>
          <ul className="mt-1 space-y-1">
            {comments.map((comment) => (
              <li key={comment.id}>
                <strong>{comment.status}</strong>: {comment.body} ({comment.replies.length} replies)
              </li>
            ))}
          </ul>
        </aside>
      )}
    </section>
  );
}
