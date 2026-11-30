import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_CSL_STYLE_IDS,
  CslStyleMetadataSchema,
  FormatDocumentCitationsResponseSchema,
  type AcademicDocJson,
  type CslStyleMetadata,
  type FormatDocumentCitationsResponse,
  type Reference,
  type RegisterCslStyleInput,
  type Result,
} from '@sunrise/shared';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const REF_SMITH_ID = '33333333-3333-4333-8333-333333333333';
const REF_CHEN_ID = '44444444-4444-4444-8444-444444444444';
const SAMPLE_ISO = '2026-11-30T09:00:00.000Z';

interface CslFormatterServiceLike {
  readonly listStyles: () => CslStyleMetadata[];
  readonly registerStyle: (input: RegisterCslStyleInput) => Result<CslStyleMetadata>;
  readonly formatDocument: (input: {
    readonly styleId: string;
    readonly contentJson: AcademicDocJson;
    readonly references: readonly Reference[];
  }) => Result<FormatDocumentCitationsResponse>;
}

function hasFunctionProp(value: unknown, key: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    key in value &&
    typeof (value as Record<string, unknown>)[key] === 'function'
  );
}

function buildReferences(): Reference[] {
  return [
    {
      id: REF_SMITH_ID,
      projectId: PROJECT_ID,
      citeKey: 'smith2024',
      title: 'Structured Academic Authoring Systems',
      authors: [{ family: 'Smith', given: 'Jane', displayName: 'Jane Smith', orcid: null }],
      year: 2024,
      journal: 'Journal of Scholarly Tools',
      published: '2024-06-01',
      doi: '10.1000/smith-2024',
      url: 'https://doi.org/10.1000/smith-2024',
      abstract: null,
      volume: '14',
      issue: '2',
      pages: '100-115',
      citationCount: 50,
      pdfUrl: null,
      localPdfFileId: null,
      tags: [],
      notes: '',
      sourceProvider: 'openalex',
      createdAt: SAMPLE_ISO,
      updatedAt: SAMPLE_ISO,
    },
    {
      id: REF_CHEN_ID,
      projectId: PROJECT_ID,
      citeKey: 'chen2023',
      title: 'Reproducible Citation Graphs in Practice',
      authors: [{ family: 'Chen', given: 'Wei', displayName: 'Wei Chen', orcid: null }],
      year: 2023,
      journal: 'IEEE Transactions on Knowledge',
      published: '2023-03-10',
      doi: '10.1109/tkde.2023.001',
      url: 'https://doi.org/10.1109/tkde.2023.001',
      abstract: null,
      volume: '35',
      issue: '4',
      pages: '200-212',
      citationCount: 72,
      pdfUrl: null,
      localPdfFileId: null,
      tags: [],
      notes: '',
      sourceProvider: 'crossref',
      createdAt: SAMPLE_ISO,
      updatedAt: SAMPLE_ISO,
    },
  ];
}

function buildTwoCitationDoc(firstKey: string, secondKey: string): AcademicDocJson {
  return {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'First claim ' },
          { type: 'citation', attrs: { citationId: 'cit-first', citeKeys: [firstKey] } },
          { type: 'text', text: ' and second claim ' },
          { type: 'citation', attrs: { citationId: 'cit-second', citeKeys: [secondKey] } },
        ],
      },
      { type: 'bibliography', attrs: { styleId: 'apa-7', readOnly: true } },
    ],
  };
}

const MINIMAL_CUSTOM_CSL_XML = `<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
  <info>
    <title>Sunrise Custom Numeric</title>
    <id>http://sunrise.research/styles/custom-numeric</id>
    <updated>2026-11-30T00:00:00+00:00</updated>
  </info>
  <citation>
    <layout prefix="(" suffix=")" delimiter=", ">
      <text variable="citation-number"/>
    </layout>
  </citation>
  <bibliography>
    <layout>
      <text variable="citation-number" suffix=". "/>
      <text variable="title"/>
    </layout>
  </bibliography>
</style>`;

function assertApaStyleOutput(
  service: CslFormatterServiceLike,
  doc: AcademicDocJson,
  refs: readonly Reference[],
): void {
  const apa = service.formatDocument({ styleId: 'apa-7', contentJson: doc, references: refs });
  expect(apa.ok && FormatDocumentCitationsResponseSchema.safeParse(apa.value).success).toBe(true);
  if (apa.ok) {
    const firstInline = apa.value.inlineCitations[0];
    expect(firstInline?.formattedText).toContain('Smith');
    expect(firstInline?.formattedText).toContain('2024');
    expect(apa.value.bibliography.isReadOnly).toBe(true);
    expect(apa.value.bibliography.totalCitedSources).toBe(2);
    expect(apa.value.bibliography.entries[0]?.citeKey).toBe('chen2023');
  }
}

function assertIeeeAndMlaOutputs(
  service: CslFormatterServiceLike,
  doc: AcademicDocJson,
  refs: readonly Reference[],
): void {
  const ieee = service.formatDocument({ styleId: 'ieee', contentJson: doc, references: refs });
  expect(ieee.ok).toBe(true);
  if (ieee.ok) {
    expect(ieee.value.inlineCitations.map((c) => c.formattedText)).toEqual(['[1]', '[2]']);
    expect(ieee.value.bibliography.entries[0]?.citeKey).toBe('smith2024');
    expect(ieee.value.bibliography.entries[0]?.ieeeNumber).toBe(1);
  }

  const mla = service.formatDocument({ styleId: 'mla-9', contentJson: doc, references: refs });
  expect(mla.ok).toBe(true);
  if (mla.ok) {
    expect(mla.value.inlineCitations[0]?.formattedText).toContain('Smith');
    expect(mla.value.bibliography.totalCitedSources).toBe(2);
  }
}

describe('Phase 3.3 CSL citation formatter (citeproc) and auto-updating bibliography acceptance', () => {
  it('supports APA 7th, IEEE, and MLA 9th out of the box and switches inline + bibliography formatting instantaneously', async () => {
    const servicePath = join(REPO_ROOT, 'apps/api/src/services/csl-formatter-service.ts');
    expect(existsSync(servicePath), 'Missing apps/api/src/services/csl-formatter-service.ts').toBe(
      true,
    );

    const loaded: unknown = await import(pathToFileURL(servicePath).href);
    expect(hasFunctionProp(loaded, 'createCslFormatterService')).toBe(true);
    if (!hasFunctionProp(loaded, 'createCslFormatterService')) {
      return;
    }

    const service = (
      loaded as { readonly createCslFormatterService: () => CslFormatterServiceLike }
    ).createCslFormatterService();

    const styleIds = service.listStyles().map((s) => s.id);
    for (const requiredId of BUILTIN_CSL_STYLE_IDS) {
      expect(styleIds).toContain(requiredId);
    }

    const doc = buildTwoCitationDoc('smith2024', 'chen2023');
    const refs = buildReferences();
    assertApaStyleOutput(service, doc, refs);
    assertIeeeAndMlaOutputs(service, doc, refs);
  });

  it('renumbers IEEE citations sequentially on reorder and removes sources from bibliography when their last citation is deleted', async () => {
    const servicePath = join(REPO_ROOT, 'apps/api/src/services/csl-formatter-service.ts');
    expect(existsSync(servicePath)).toBe(true);

    const loaded: unknown = await import(pathToFileURL(servicePath).href);
    expect(hasFunctionProp(loaded, 'createCslFormatterService')).toBe(true);
    if (!hasFunctionProp(loaded, 'createCslFormatterService')) {
      return;
    }

    const service = (
      loaded as { readonly createCslFormatterService: () => CslFormatterServiceLike }
    ).createCslFormatterService();
    const refs = buildReferences();

    const reorderedDoc = buildTwoCitationDoc('chen2023', 'smith2024');
    const reorderedIeee = service.formatDocument({
      styleId: 'ieee',
      contentJson: reorderedDoc,
      references: refs,
    });
    expect(reorderedIeee.ok).toBe(true);
    if (reorderedIeee.ok) {
      expect(reorderedIeee.value.bibliography.entries[0]?.citeKey).toBe('chen2023');
      expect(reorderedIeee.value.bibliography.entries[0]?.ieeeNumber).toBe(1);
      expect(reorderedIeee.value.bibliography.entries[1]?.citeKey).toBe('smith2024');
      expect(reorderedIeee.value.bibliography.entries[1]?.ieeeNumber).toBe(2);
    }

    const singleCitationDoc: AcademicDocJson = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'citation', attrs: { citationId: 'cit-only', citeKeys: ['smith2024'] } },
          ],
        },
      ],
    };
    const afterDeletion = service.formatDocument({
      styleId: 'apa-7',
      contentJson: singleCitationDoc,
      references: refs,
    });
    expect(afterDeletion.ok).toBe(true);
    if (afterDeletion.ok) {
      expect(afterDeletion.value.bibliography.totalCitedSources).toBe(1);
      expect(afterDeletion.value.bibliography.entries.map((e) => e.citeKey)).toEqual(['smith2024']);
    }
  });

  it('supports registering custom CSL XML styles and gracefully degrades unresolved citekeys without crashing', async () => {
    const servicePath = join(REPO_ROOT, 'apps/api/src/services/csl-formatter-service.ts');
    expect(existsSync(servicePath)).toBe(true);

    const loaded: unknown = await import(pathToFileURL(servicePath).href);
    expect(hasFunctionProp(loaded, 'createCslFormatterService')).toBe(true);
    if (!hasFunctionProp(loaded, 'createCslFormatterService')) {
      return;
    }

    const service = (
      loaded as { readonly createCslFormatterService: () => CslFormatterServiceLike }
    ).createCslFormatterService();

    const registered = service.registerStyle({
      id: 'sunrise-custom-numeric',
      name: 'Sunrise Custom Numeric',
      shortLabel: 'Custom',
      category: 'numeric',
      xml: MINIMAL_CUSTOM_CSL_XML,
    });
    expect(registered.ok && CslStyleMetadataSchema.safeParse(registered.value).success).toBe(true);

    const invalidXml = service.registerStyle({
      id: 'broken-style',
      name: 'Broken',
      shortLabel: 'Broken',
      category: 'numeric',
      xml: '<style><unclosed></style>',
    });
    expect(invalidXml.ok).toBe(false);

    const docWithMissing: AcademicDocJson = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'citation', attrs: { citationId: 'cit-ok', citeKeys: ['smith2024'] } },
            { type: 'citation', attrs: { citationId: 'cit-missing', citeKeys: ['missing2025'] } },
          ],
        },
      ],
    };

    const formatted = service.formatDocument({
      styleId: 'sunrise-custom-numeric',
      contentJson: docWithMissing,
      references: buildReferences(),
    });
    expect(formatted.ok).toBe(true);
    if (formatted.ok) {
      expect(formatted.value.unresolvedWarnings).toHaveLength(1);
      expect(formatted.value.unresolvedWarnings[0]?.citeKey).toBe('missing2025');
      expect(formatted.value.inlineCitations[1]?.hasUnresolved).toBe(true);
    }
  });
});
