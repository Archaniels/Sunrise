import {
  CslStyleIdSchema,
  DEFAULT_CITATION_STYLE_ID,
  type AcademicDocJson,
  type CslStyleId,
  type DocumentBlockNode,
  type DocumentInlineNode,
  type DocumentMark,
} from '@sunrise/shared';
import {
  Extension,
  Mark,
  mergeAttributes,
  Node,
  type AnyExtension,
  type JSONContent,
} from '@tiptap/core';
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

export function isAllowedEditorLinkUri(uri: string): boolean {
  const trimmed = uri.trim();
  if (SUNRISE_FILE_PROTOCOL_REGEX.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function readStringAttr(attrs: Readonly<Record<string, unknown>>, key: string): string {
  const value = attrs[key];
  return typeof value === 'string' ? value : '';
}

function readStringArrayAttr(attrs: Readonly<Record<string, unknown>>, key: string): string[] {
  const value = attrs[key];
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function emptyStringList(): string[] {
  return [];
}

export const CitationNode = Node.create({
  name: 'citation',
  group: 'inline',
  inline: true,
  atom: true,

  addAttributes() {
    return {
      citationId: { default: '' },
      citeKeys: { default: emptyStringList() },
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
    const citationId = readStringAttr(HTMLAttributes, 'citationId');
    const keys = readStringArrayAttr(HTMLAttributes, 'citeKeys');
    const rawToken = readStringAttr(HTMLAttributes, 'rawToken');
    const label = rawToken.length > 0 ? rawToken : `[@${keys.join('; @')}]`;
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-sunrise-citation': citationId,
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
    const latex = readStringAttr(HTMLAttributes, 'latex');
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
    const latex = readStringAttr(HTMLAttributes, 'latex');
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
      styleId: { default: DEFAULT_CITATION_STYLE_ID },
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
    const rawLabel = readStringAttr(HTMLAttributes, 'label');
    const label = rawLabel.length > 0 ? rawLabel : 'file';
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
        'data-comment-id': readStringAttr(HTMLAttributes, 'commentId'),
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
    const rawSrc = readStringAttr(HTMLAttributes, 'src');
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

function convertMarkToTipTap(mark: DocumentMark): {
  readonly type: string;
  readonly attrs?: Record<string, unknown>;
} {
  if (mark.type === 'link') {
    const attrs: Record<string, unknown> = { href: mark.attrs.href };
    if (mark.attrs.title !== undefined) {
      attrs['title'] = mark.attrs.title;
    }
    return { type: 'link', attrs };
  }
  if (mark.type === 'commentHighlight') {
    return { type: 'commentHighlight', attrs: { commentId: mark.attrs.commentId } };
  }
  return { type: mark.type };
}

function convertInlineNodeToTipTap(node: DocumentInlineNode): JSONContent {
  if (node.type === 'text') {
    const out: JSONContent = { type: 'text', text: node.text };
    if (node.marks !== undefined) {
      out.marks = node.marks.map(convertMarkToTipTap);
    }
    return out;
  }
  if (node.type === 'hardBreak') {
    return { type: 'hardBreak' };
  }
  if (node.type === 'citation') {
    return { type: 'citation', attrs: { ...node.attrs } };
  }
  if (node.type === 'inlineMath') {
    return { type: 'inlineMath', attrs: { latex: node.attrs.latex } };
  }
  return { type: 'fileMention', attrs: { ...node.attrs } };
}

function attachInlineContent(
  node: JSONContent,
  inline: ReadonlyArray<DocumentInlineNode> | undefined,
): JSONContent {
  if (inline !== undefined) {
    node.content = inline.map(convertInlineNodeToTipTap);
  }
  return node;
}

function convertSimpleBlockToTipTap(block: DocumentBlockNode): JSONContent | null {
  if (block.type === 'paragraph') {
    return attachInlineContent({ type: 'paragraph' }, block.content);
  }
  if (block.type === 'heading') {
    return attachInlineContent(
      { type: 'heading', attrs: { level: block.attrs.level } },
      block.content,
    );
  }
  if (block.type === 'codeBlock') {
    return attachInlineContent(
      { type: 'codeBlock', attrs: { language: block.attrs.language } },
      block.content,
    );
  }
  if (block.type === 'horizontalRule') {
    return { type: 'horizontalRule' };
  }
  if (block.type === 'image' || block.type === 'blockMath' || block.type === 'bibliography') {
    return { type: block.type, attrs: { ...block.attrs } };
  }
  return null;
}

function convertBlockNodeToTipTap(block: DocumentBlockNode): JSONContent {
  const simple = convertSimpleBlockToTipTap(block);
  if (simple !== null) {
    return simple;
  }
  if (block.type === 'blockquote') {
    return { type: 'blockquote', content: block.content.map(convertBlockNodeToTipTap) };
  }
  if (block.type === 'bulletList') {
    return {
      type: 'bulletList',
      content: block.content.map((item) => ({
        type: 'listItem',
        content: item.content.map(convertBlockNodeToTipTap),
      })),
    };
  }
  if (block.type === 'orderedList') {
    const out: JSONContent = {
      type: 'orderedList',
      content: block.content.map((item) => ({
        type: 'listItem',
        content: item.content.map(convertBlockNodeToTipTap),
      })),
    };
    if (block.attrs !== undefined) {
      out.attrs = { start: block.attrs.start };
    }
    return out;
  }
  if (block.type === 'table') {
    return {
      type: 'table',
      content: block.content.map((row) => ({
        type: 'tableRow',
        content: row.content.map((cell) => {
          const cellJson: JSONContent = {
            type: cell.type,
            content: cell.content.map(convertBlockNodeToTipTap),
          };
          if (cell.attrs !== undefined) {
            cellJson.attrs = { ...cell.attrs };
          }
          return cellJson;
        }),
      })),
    };
  }
  return { type: 'paragraph' };
}

export function academicDocToTipTapContent(doc: AcademicDocJson): JSONContent {
  return {
    type: 'doc',
    content: doc.content.map(convertBlockNodeToTipTap),
  };
}

export function parseSelectedCitationStyleId(rawValue: string): CslStyleId | null {
  const parsed = CslStyleIdSchema.safeParse(rawValue);
  return parsed.success ? parsed.data : null;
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
        protocols: ['https', 'http', 'sunrise-file'],
        isAllowedUri: (url: string) => isAllowedEditorLinkUri(url),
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
