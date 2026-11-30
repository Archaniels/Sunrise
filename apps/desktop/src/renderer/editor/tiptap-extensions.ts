import {
  DEFAULT_CITATION_STYLE_ID,
  type CitationNodeAttrs,
  type CslStyleId,
} from '@sunrise/shared';
import { Extension, Mark, mergeAttributes, Node, type AnyExtension } from '@tiptap/core';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Image from '@tiptap/extension-image';
import { TableKit } from '@tiptap/extension-table';
import { PluginKey } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import Suggestion, { type SuggestionProps } from '@tiptap/suggestion';
import { common, createLowlight } from 'lowlight';

const SUNRISE_FILE_PROTOCOL_REGEX = /^sunrise-file:\/\/[0-9a-f-]{36}$/i;

export function isSafeEditorImageSrc(src: string): boolean {
  const trimmed = src.trim();
  if (SUNRISE_FILE_PROTOCOL_REGEX.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const CitationNode = Node.create({
  name: 'citation',
  group: 'inline',
  inline: true,
  atom: true,

  addAttributes() {
    return {
      citationId: { default: '' },
      citeKeys: { default: [] as string[] },
      prefix: { default: null },
      suffix: { default: null },
      locator: { default: null },
      suppressAuthor: { default: false },
      rawToken: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-sunrise-citation]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const attrs = HTMLAttributes as Partial<CitationNodeAttrs>;
    const keys = Array.isArray(attrs.citeKeys) ? attrs.citeKeys : [];
    const label = attrs.rawToken ?? `[@${keys.join('; @')}]`;
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-sunrise-citation': attrs.citationId ?? '',
        class: 'sunrise-citation-node',
      }),
      label,
    ];
  },
});

export const InlineMathNode = Node.create({
  name: 'inlineMath',
  group: 'inline',
  inline: true,
  atom: true,

  addAttributes() {
    return {
      latex: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-sunrise-inline-math]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const latex = typeof HTMLAttributes['latex'] === 'string' ? HTMLAttributes['latex'] : '';
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-sunrise-inline-math': 'true',
        class: 'sunrise-inline-math',
      }),
      `$${latex}$`,
    ];
  },
});

export const BlockMathNode = Node.create({
  name: 'blockMath',
  group: 'block',
  atom: true,

  addAttributes() {
    return {
      latex: { default: '' },
      label: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-sunrise-block-math]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const latex = typeof HTMLAttributes['latex'] === 'string' ? HTMLAttributes['latex'] : '';
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-sunrise-block-math': 'true',
        class: 'sunrise-block-math',
      }),
      `$$${latex}$$`,
    ];
  },
});

export const BibliographyNode = Node.create({
  name: 'bibliography',
  group: 'block',
  atom: true,
  selectable: false,

  addAttributes() {
    return {
      styleId: { default: DEFAULT_CITATION_STYLE_ID as CslStyleId },
      readOnly: { default: true },
    };
  },

  parseHTML() {
    return [{ tag: 'section[data-sunrise-bibliography]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'section',
      mergeAttributes(HTMLAttributes, {
        'data-sunrise-bibliography': 'true',
        contenteditable: 'false',
        class: 'sunrise-bibliography-block',
      }),
      'References',
    ];
  },
});

export const FileMentionNode = Node.create({
  name: 'fileMention',
  group: 'inline',
  inline: true,
  atom: true,

  addAttributes() {
    return {
      fileId: { default: '' },
      label: { default: '' },
      kind: { default: 'other' },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-sunrise-file-mention]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const label = typeof HTMLAttributes['label'] === 'string' ? HTMLAttributes['label'] : 'file';
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-sunrise-file-mention': 'true',
        class: 'sunrise-file-mention',
      }),
      `@${label}`,
    ];
  },
});

export const CommentHighlightMark = Mark.create({
  name: 'commentHighlight',

  addAttributes() {
    return {
      commentId: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'mark[data-comment-id]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'mark',
      mergeAttributes(HTMLAttributes, {
        'data-comment-id': String(HTMLAttributes['commentId'] ?? ''),
        class: 'sunrise-comment-highlight',
      }),
      0,
    ];
  },
});

export const SafeAcademicImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      fileId: { default: null },
      caption: { default: null },
      widthPx: { default: null },
    };
  },

  renderHTML({ HTMLAttributes }) {
    const rawSrc = typeof HTMLAttributes['src'] === 'string' ? HTMLAttributes['src'] : '';
    const safeSrc = isSafeEditorImageSrc(rawSrc) ? rawSrc : '';
    return ['img', mergeAttributes(HTMLAttributes, { src: safeSrc })];
  },
});

export interface MentionTriggerCallbacks {
  readonly onQueryChange?: (query: string) => void;
  readonly onClose?: () => void;
}

const MENTION_SUGGESTION_KEY = new PluginKey('sunriseMentionSuggestion');

function createMentionTriggerExtension(callbacks?: MentionTriggerCallbacks): Extension {
  return Extension.create({
    name: 'sunriseMentionTrigger',
    addProseMirrorPlugins() {
      return [
        Suggestion({
          editor: this.editor,
          pluginKey: MENTION_SUGGESTION_KEY,
          char: '@',
          allowSpaces: false,
          render: () => ({
            onStart: (props: SuggestionProps) => {
              callbacks?.onQueryChange?.(props.query);
            },
            onUpdate: (props: SuggestionProps) => {
              callbacks?.onQueryChange?.(props.query);
            },
            onExit: () => {
              callbacks?.onClose?.();
            },
          }),
        }),
      ];
    },
  });
}

export function createAcademicEditorExtensions(
  mentionCallbacks?: MentionTriggerCallbacks,
): AnyExtension[] {
  const lowlightInstance = createLowlight(common);
  return [
    StarterKit.configure({
      codeBlock: false,
      link: {
        openOnClick: false,
        autolink: false,
        protocols: ['https'],
      },
    }),
    CodeBlockLowlight.configure({
      lowlight: lowlightInstance,
    }),
    TableKit,
    SafeAcademicImage.configure({
      inline: false,
      allowBase64: false,
    }),
    CitationNode,
    InlineMathNode,
    BlockMathNode,
    BibliographyNode,
    FileMentionNode,
    CommentHighlightMark,
    createMentionTriggerExtension(mentionCallbacks),
  ];
}
