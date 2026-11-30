import { plugins } from '@citation-js/core';
import '@citation-js/plugin-csl';
import {
  AcademicDocJsonSchema,
  BibliographyEntrySchema,
  BUILTIN_CSL_STYLES,
  BUILTIN_CSL_STYLE_IDS,
  CslStyleIdSchema,
  CslStyleMetadataSchema,
  err,
  extractDocumentCitationOccurrences,
  FormatDocumentCitationsResponseSchema,
  ok,
  referenceToCslItem,
  RegisterCslStyleInputSchema,
  RenderedBibliographySchema,
  RenderedInlineCitationSchema,
  UnresolvedCitationWarningSchema,
  type AcademicDocJson,
  type BibliographyEntry,
  type CslItemJson,
  type CslStyleMetadata,
  type DocumentCitationOccurrence,
  type FormatDocumentCitationsResponse,
  type Reference,
  type RegisterCslStyleInput,
  type RenderedInlineCitation,
  type Result,
  type UnresolvedCitationWarning,
} from '@sunrise/shared';
import CSL, { type CiteprocCitationItem } from 'citeproc';
import { XMLValidator } from 'fast-xml-parser';

export const DEFAULT_MAX_CUSTOM_CSL_STYLES = 64;

export interface CslFormatterServiceOptions {
  readonly maxCustomStyles?: number;
  readonly engineFactory?: (
    sys: ConstructorParameters<typeof CSL.Engine>[0],
    styleXml: string,
  ) => InstanceType<typeof CSL.Engine>;
}

export interface FormatDocumentRequest {
  readonly styleId: string;
  readonly contentJson: AcademicDocJson;
  readonly references: readonly Reference[];
  readonly projectId?: string;
}

export interface CslFormatterService {
  readonly listStyles: (projectId?: string) => CslStyleMetadata[];
  readonly registerStyle: (
    input: RegisterCslStyleInput,
    projectId?: string,
  ) => Result<CslStyleMetadata>;
  readonly formatDocument: (
    input: FormatDocumentRequest,
  ) => Result<FormatDocumentCitationsResponse>;
}

interface RegisteredCslStyle {
  readonly metadata: CslStyleMetadata;
  readonly xml: string;
}

const DISALLOWED_XML_DECLARATION_REGEX = /<!\s*(?:DOCTYPE|ENTITY)\b/i;

const BUILTIN_ID_SET: ReadonlySet<string> = new Set(BUILTIN_CSL_STYLE_IDS);

const IEEE_CSL_XML = `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0" demote-non-dropping-particle="sort-only">
  <info>
    <title>IEEE</title>
    <id>http://www.zotero.org/styles/ieee</id>
    <category citation-format="numeric"/>
    <updated>2026-11-30T00:00:00+00:00</updated>
  </info>
  <macro name="author">
    <names variable="author">
      <name initialize-with=". " delimiter=", " and="text"/>
    </names>
  </macro>
  <macro name="issued">
    <date variable="issued">
      <date-part name="year"/>
    </date>
  </macro>
  <citation collapse="citation-number">
    <sort>
      <key variable="citation-number"/>
    </sort>
    <layout delimiter=", ">
      <group prefix="[" suffix="]" delimiter=", ">
        <text variable="citation-number"/>
        <text variable="locator"/>
      </group>
    </layout>
  </citation>
  <bibliography entry-spacing="0" second-field-align="flush">
    <layout suffix=".">
      <text variable="citation-number" prefix="[" suffix="] "/>
      <group delimiter=", ">
        <text macro="author"/>
        <text variable="title" quotes="true"/>
        <text variable="container-title" font-style="italic"/>
        <text variable="volume" prefix="vol. "/>
        <text variable="issue" prefix="no. "/>
        <text variable="page" prefix="pp. "/>
        <text macro="issued"/>
      </group>
    </layout>
  </bibliography>
</style>`;

const MLA9_CSL_XML = `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0" demote-non-dropping-particle="never">
  <info>
    <title>Modern Language Association 9th edition</title>
    <id>http://www.zotero.org/styles/modern-language-association</id>
    <category citation-format="author"/>
    <updated>2026-11-30T00:00:00+00:00</updated>
  </info>
  <macro name="author">
    <names variable="author">
      <name name-as-sort-order="first" and="text" delimiter=", " delimiter-precedes-last="always"/>
    </names>
  </macro>
  <macro name="author-short">
    <names variable="author">
      <name form="short" and="text" delimiter=", "/>
    </names>
  </macro>
  <macro name="issued">
    <date variable="issued">
      <date-part name="year"/>
    </date>
  </macro>
  <citation et-al-min="3" et-al-use-first="1" disambiguate-add-givenname="true">
    <layout prefix="(" suffix=")" delimiter="; ">
      <group delimiter=" ">
        <text macro="author-short"/>
        <text variable="locator"/>
      </group>
    </layout>
  </citation>
  <bibliography hanging-indent="true" et-al-min="3" et-al-use-first="1">
    <sort>
      <key macro="author"/>
      <key variable="title"/>
    </sort>
    <layout suffix=".">
      <group delimiter=". ">
        <text macro="author"/>
        <text variable="title" quotes="true"/>
        <group delimiter=", ">
          <text variable="container-title" font-style="italic"/>
          <text variable="volume" prefix="vol. "/>
          <text variable="issue" prefix="no. "/>
          <text macro="issued"/>
          <text variable="page" prefix="pp. "/>
        </group>
      </group>
    </layout>
  </bibliography>
</style>`;

const FALLBACK_EN_US_LOCALE = `<?xml version="1.0" encoding="utf-8"?>
<locale xmlns="http://purl.org/net/xbiblio/csl" version="1.0" xml:lang="en-US">
  <terms>
    <term name="and">and</term>
    <term name="et-al">et al.</term>
    <term name="page" form="short"><single>p.</single><multiple>pp.</multiple></term>
  </terms>
</locale>`;

function loadPluginLocaleXml(): string {
  const cslConfig = plugins.config.get('@csl');
  const locale = cslConfig.locales.get('en-US');
  return typeof locale === 'string' && locale.length > 0 ? locale : FALLBACK_EN_US_LOCALE;
}

function loadPluginApaXml(): string {
  const cslConfig = plugins.config.get('@csl');
  const apa = cslConfig.styles.get('apa');
  if (typeof apa === 'string' && apa.length > 0) {
    return apa;
  }
  return MLA9_CSL_XML;
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#38;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function validateCslXmlTemplate(xml: string, localeXml: string): Result<true> {
  if (DISALLOWED_XML_DECLARATION_REGEX.test(xml)) {
    return err({
      code: 'VALIDATION_ERROR',
      message: 'CSL XML must not contain DOCTYPE or ENTITY declarations',
    });
  }
  const validation = XMLValidator.validate(xml);
  if (validation !== true) {
    return err({
      code: 'VALIDATION_ERROR',
      message: validation.err.msg || 'Malformed CSL XML document',
    });
  }
  try {
    const engine = new CSL.Engine(
      {
        retrieveLocale: () => localeXml,
        retrieveItem: () => undefined,
      },
      xml,
    );
    engine.updateItems([]);
    return ok(true);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Invalid CSL template';
    return err({ code: 'VALIDATION_ERROR', message });
  }
}

function buildCiteprocItemForKey(
  occ: DocumentCitationOccurrence,
  key: string,
  index: number,
  total: number,
): CiteprocCitationItem {
  const item: CiteprocCitationItem = { id: key };
  if (index === 0 && occ.prefix) {
    item.prefix = occ.prefix;
  }
  if (index === 0 && occ.suppressAuthor) {
    item['suppress-author'] = true;
  }
  if (index === total - 1 && occ.locator) {
    item.locator = occ.locator;
  }
  if (index === total - 1 && occ.suffix) {
    item.suffix = occ.suffix;
  }
  return item;
}

function buildFallbackCitationResult(
  occ: DocumentCitationOccurrence,
  unresolvedKeys: string[],
): RenderedInlineCitation {
  const fallbackText = unresolvedKeys.map((key) => `[@${key}]`).join('; ');
  return RenderedInlineCitationSchema.parse({
    citationId: occ.citationId,
    citeKeys: occ.citeKeys,
    formattedText: fallbackText,
    formattedHtml: `<span class="sunrise-citation-unresolved">${escapeHtml(fallbackText)}</span>`,
    hasUnresolved: true,
    unresolvedKeys,
  });
}

function runInlineClusters(
  engine: InstanceType<typeof CSL.Engine>,
  occurrences: readonly DocumentCitationOccurrence[],
  refsByLowerKey: ReadonlyMap<string, Reference>,
): {
  readonly inlineCitations: RenderedInlineCitation[];
  readonly unresolvedWarnings: UnresolvedCitationWarning[];
  readonly citedCanonicalKeys: Set<string>;
} {
  const unresolvedWarnings: UnresolvedCitationWarning[] = [];
  const citedCanonicalKeys = new Set<string>();
  const clusterRows: Array<{
    readonly occ: DocumentCitationOccurrence;
    readonly resolvedKeys: string[];
    readonly unresolvedKeys: string[];
    clusterId: string | null;
  }> = [];

  for (const occ of occurrences) {
    const resolvedKeys: string[] = [];
    const unresolvedKeys: string[] = [];
    for (const key of occ.citeKeys) {
      const ref = refsByLowerKey.get(key.toLowerCase());
      if (ref) {
        resolvedKeys.push(ref.citeKey);
        citedCanonicalKeys.add(ref.citeKey);
      } else {
        unresolvedKeys.push(key);
        unresolvedWarnings.push(
          UnresolvedCitationWarningSchema.parse({
            citationId: occ.citationId,
            citeKey: key,
            code: 'UNRESOLVED_CITEKEY',
            message: `Reference with citeKey "${key}" was not found`,
            fallbackDisplay: `[@${key}]`,
          }),
        );
      }
    }
    clusterRows.push({ occ, resolvedKeys, unresolvedKeys, clusterId: null });
  }

  const citationsPre: Array<[string, number]> = [];
  const renderedHtmlByClusterId = new Map<string, string>();
  for (const row of clusterRows) {
    if (row.resolvedKeys.length === 0) {
      continue;
    }
    const clusterId = row.occ.citationId;
    row.clusterId = clusterId;
    const citationItems = row.resolvedKeys.map((key, idx) =>
      buildCiteprocItemForKey(row.occ, key, idx, row.resolvedKeys.length),
    );
    const [, updates] = engine.processCitationCluster(
      { citationID: clusterId, citationItems, properties: { noteIndex: 0 } },
      citationsPre,
      [],
    );
    for (const [, html, updatedId] of updates) {
      renderedHtmlByClusterId.set(updatedId, html);
    }
    citationsPre.push([clusterId, 0]);
  }

  const inlineCitations = clusterRows.map((row) => {
    if (row.clusterId === null) {
      return buildFallbackCitationResult(row.occ, row.unresolvedKeys);
    }
    const baseHtml = renderedHtmlByClusterId.get(row.clusterId) ?? '';
    const baseText = stripHtmlTags(baseHtml);
    const unresolvedSuffix =
      row.unresolvedKeys.length > 0
        ? ` ${row.unresolvedKeys.map((key) => `[@${key}]`).join('; ')}`
        : '';
    const formattedText = `${baseText}${unresolvedSuffix}`.trim();
    const formattedHtml =
      row.unresolvedKeys.length > 0
        ? `${baseHtml}<span class="sunrise-citation-unresolved">${escapeHtml(unresolvedSuffix)}</span>`
        : baseHtml.length > 0
          ? baseHtml
          : `<span>${escapeHtml(formattedText)}</span>`;
    return RenderedInlineCitationSchema.parse({
      citationId: row.occ.citationId,
      citeKeys: row.occ.citeKeys,
      formattedText:
        formattedText.length > 0 ? formattedText : `[@${row.occ.citeKeys[0] ?? 'ref'}]`,
      formattedHtml:
        formattedHtml.length > 0 ? formattedHtml : `<span>${escapeHtml(formattedText)}</span>`,
      hasUnresolved: row.unresolvedKeys.length > 0,
      unresolvedKeys: row.unresolvedKeys,
    });
  });

  return { inlineCitations, unresolvedWarnings, citedCanonicalKeys };
}

function toBibliographyEntry(
  ref: Reference,
  rawHtml: string,
  orderIndex: number,
  isNumeric: boolean,
): BibliographyEntry {
  const html = rawHtml.trim();
  const text = stripHtmlTags(html);
  return BibliographyEntrySchema.parse({
    referenceId: ref.id,
    citeKey: ref.citeKey,
    orderIndex,
    ieeeNumber: isNumeric ? orderIndex : null,
    formattedText: text.length > 0 ? text : ref.title,
    formattedHtml: html.length > 0 ? html : `<div>${escapeHtml(ref.title)}</div>`,
  });
}

function buildBibliographyEntries(
  engine: InstanceType<typeof CSL.Engine>,
  style: CslStyleMetadata,
  refsByCanonicalKey: ReadonlyMap<string, Reference>,
  citedCanonicalKeys: ReadonlySet<string>,
): BibliographyEntry[] {
  if (citedCanonicalKeys.size === 0) {
    return [];
  }
  const rawBib = engine.makeBibliography();
  if (!rawBib) {
    return [];
  }
  const [meta, htmlEntries] = rawBib;
  const isNumeric = style.category === 'numeric';
  const entries: BibliographyEntry[] = [];
  for (let i = 0; i < meta.entry_ids.length; i += 1) {
    const citeKey = meta.entry_ids[i]?.[0];
    const ref =
      citeKey && citedCanonicalKeys.has(citeKey) ? refsByCanonicalKey.get(citeKey) : undefined;
    if (ref) {
      entries.push(toBibliographyEntry(ref, htmlEntries[i] ?? '', entries.length + 1, isNumeric));
    }
  }
  return entries;
}

function formatWithEngine(
  styleEntry: RegisteredCslStyle,
  doc: AcademicDocJson,
  references: readonly Reference[],
  localeXml: string,
  engineFactory: NonNullable<CslFormatterServiceOptions['engineFactory']>,
): Result<FormatDocumentCitationsResponse> {
  const refsByLowerKey = new Map<string, Reference>();
  const refsByCanonicalKey = new Map<string, Reference>();
  const cslItemsByKey = new Map<string, CslItemJson>();
  for (const ref of references) {
    refsByLowerKey.set(ref.citeKey.toLowerCase(), ref);
    refsByCanonicalKey.set(ref.citeKey, ref);
    cslItemsByKey.set(ref.citeKey, referenceToCslItem(ref));
  }
  try {
    const engine = engineFactory(
      {
        retrieveLocale: () => localeXml,
        retrieveItem: (id: string) => {
          const item = cslItemsByKey.get(id);
          return item ? { ...item } : undefined;
        },
      },
      styleEntry.xml,
    );
    const occurrences = extractDocumentCitationOccurrences(doc);
    const { inlineCitations, unresolvedWarnings, citedCanonicalKeys } = runInlineClusters(
      engine,
      occurrences,
      refsByLowerKey,
    );
    const entries = buildBibliographyEntries(
      engine,
      styleEntry.metadata,
      refsByCanonicalKey,
      citedCanonicalKeys,
    );
    const bibliography = RenderedBibliographySchema.parse({
      styleId: styleEntry.metadata.id,
      heading: styleEntry.metadata.id === 'mla-9' ? 'Works Cited' : 'References',
      entries,
      isReadOnly: true,
      totalCitedSources: entries.length,
    });
    return ok(
      FormatDocumentCitationsResponseSchema.parse({
        styleId: styleEntry.metadata.id,
        inlineCitations,
        bibliography,
        unresolvedWarnings,
      }),
    );
  } catch (error: unknown) {
    const message =
      error instanceof Error && error.message.trim().length > 0
        ? error.message.trim().slice(0, 400)
        : 'CSL formatting engine failed to render citations';
    return err({ code: 'VALIDATION_ERROR', message });
  }
}

export function createCslFormatterService(
  options: CslFormatterServiceOptions = {},
): CslFormatterService {
  const localeXml = loadPluginLocaleXml();
  const maxCustomStyles = Math.max(1, options.maxCustomStyles ?? DEFAULT_MAX_CUSTOM_CSL_STYLES);
  const engineFactory: NonNullable<CslFormatterServiceOptions['engineFactory']> =
    options.engineFactory ?? ((sys, xml) => new CSL.Engine(sys, xml));
  const builtInRegistry = new Map<string, RegisteredCslStyle>([
    ['apa-7', { metadata: BUILTIN_CSL_STYLES['apa-7'], xml: loadPluginApaXml() }],
    ['ieee', { metadata: BUILTIN_CSL_STYLES.ieee, xml: IEEE_CSL_XML }],
    ['mla-9', { metadata: BUILTIN_CSL_STYLES['mla-9'], xml: MLA9_CSL_XML }],
  ]);
  const customRegistriesByScope = new Map<string, Map<string, RegisteredCslStyle>>();

  const getScopeMap = (projectId: string | undefined): Map<string, RegisteredCslStyle> => {
    const scopeKey = projectId ?? '__default__';
    const existing = customRegistriesByScope.get(scopeKey);
    if (existing) {
      return existing;
    }
    const created = new Map<string, RegisteredCslStyle>();
    customRegistriesByScope.set(scopeKey, created);
    return created;
  };

  const resolveStyleEntry = (
    styleId: string,
    projectId: string | undefined,
  ): RegisteredCslStyle | undefined => {
    const builtIn = builtInRegistry.get(styleId);
    if (builtIn) {
      return builtIn;
    }
    if (projectId !== undefined) {
      return customRegistriesByScope.get(projectId)?.get(styleId);
    }
    return customRegistriesByScope.get('__default__')?.get(styleId);
  };

  return {
    listStyles: (projectId?: string): CslStyleMetadata[] => {
      const builtIns = Array.from(builtInRegistry.values()).map((entry) => entry.metadata);
      const customScope =
        projectId !== undefined
          ? customRegistriesByScope.get(projectId)
          : customRegistriesByScope.get('__default__');
      const customs = customScope
        ? Array.from(customScope.values()).map((entry) => entry.metadata)
        : [];
      return [...builtIns, ...customs];
    },

    registerStyle: (input: RegisterCslStyleInput, projectId?: string): Result<CslStyleMetadata> => {
      const parsed = RegisterCslStyleInputSchema.safeParse(input);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid CSL style registration payload',
        });
      }
      if (BUILTIN_ID_SET.has(parsed.data.id) || builtInRegistry.has(parsed.data.id)) {
        return err({
          code: 'FORBIDDEN',
          message: `Built-in CSL style "${parsed.data.id}" cannot be overwritten`,
        });
      }
      const scopeMap = getScopeMap(projectId);
      if (scopeMap.has(parsed.data.id)) {
        return err({
          code: 'CONFLICT',
          message: `CSL style "${parsed.data.id}" is already registered`,
        });
      }
      if (scopeMap.size >= maxCustomStyles) {
        return err({
          code: 'CONFLICT',
          message: `Custom CSL style registry limit (${maxCustomStyles}) reached`,
        });
      }
      const xmlCheck = validateCslXmlTemplate(parsed.data.xml, localeXml);
      if (!xmlCheck.ok) {
        return xmlCheck;
      }
      const metadata = CslStyleMetadataSchema.parse({
        id: parsed.data.id,
        name: parsed.data.name,
        shortLabel: parsed.data.shortLabel,
        category: parsed.data.category,
        isBuiltIn: false,
        cslVersion: '1.0.2',
      });
      scopeMap.set(metadata.id, { metadata, xml: parsed.data.xml });
      return ok(metadata);
    },

    formatDocument: (input: FormatDocumentRequest): Result<FormatDocumentCitationsResponse> => {
      const parsedStyleId = CslStyleIdSchema.safeParse(input.styleId);
      if (!parsedStyleId.success) {
        return err({ code: 'VALIDATION_ERROR', message: 'Invalid citation styleId' });
      }
      const styleEntry = resolveStyleEntry(parsedStyleId.data, input.projectId);
      if (!styleEntry) {
        return err({
          code: 'NOT_FOUND',
          message: `CSL style "${parsedStyleId.data}" is not registered`,
        });
      }
      const parsedDoc = AcademicDocJsonSchema.safeParse(input.contentJson);
      if (!parsedDoc.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsedDoc.error.issues[0]?.message ?? 'Invalid document JSON',
        });
      }
      return formatWithEngine(
        styleEntry,
        parsedDoc.data,
        input.references,
        localeXml,
        engineFactory,
      );
    },
  };
}
