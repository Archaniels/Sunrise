declare module 'citeproc' {
  export interface CiteprocSys {
    retrieveLocale: (lang: string) => string;
    retrieveItem: (id: string) => Record<string, unknown> | undefined;
  }

  export interface CiteprocCitationItem {
    id: string;
    locator?: string;
    label?: string;
    prefix?: string;
    suffix?: string;
    'suppress-author'?: boolean;
  }

  export interface CiteprocCitationCluster {
    citationID?: string;
    citationItems: CiteprocCitationItem[];
    properties: {
      noteIndex: number;
    };
  }

  export interface CiteprocBibliographyMetadata {
    bibstart: string;
    bibend: string;
    entry_ids: string[][];
    bibliography_errors?: unknown[];
  }

  export class CiteprocEngine {
    constructor(sys: CiteprocSys, style: string, lang?: string, forceLang?: boolean);
    updateItems(ids: string[], nosort?: boolean): void;
    processCitationCluster(
      citation: CiteprocCitationCluster,
      citationsPre: Array<[string, number]>,
      citationsPost: Array<[string, number]>,
    ): [Record<string, unknown>, Array<[number, string, string]>];
    makeBibliography(): [CiteprocBibliographyMetadata, string[]] | false;
  }

  interface CiteprocNamespace {
    Engine: typeof CiteprocEngine;
  }

  const citeproc: CiteprocNamespace;
  export default citeproc;
}
