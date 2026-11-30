import {
  createEmptyAcademicDoc,
  DEFAULT_CITATION_STYLE_ID,
  DEFAULT_COLUMN_WIDTHS,
  type AcademicDocument,
  type DocumentAutosaveState,
  type WorkspaceLayoutState,
} from '@sunrise/shared';
import { StrictMode, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { SunriseShell } from './App.js';
import { AcademicEditorPane } from './editor/AcademicEditorPane.js';
import { configureLocalPdfWorker } from './pdf-viewer/pdf-worker-setup.js';
import { PdfViewerPane } from './pdf-viewer/PdfViewerPane.js';
import { ReferenceManagerView } from './references/ReferenceManagerView.js';

const PLACEHOLDER_UUID = '00000000-0000-4000-8000-000000000000';
const BOOTSTRAP_ISO = '2026-11-30T00:00:00.000Z';

const INITIAL_LAYOUT: WorkspaceLayoutState = {
  projectId: PLACEHOLDER_UUID,
  activeCategory: 'reports',
  tabs: [],
  activeTabId: null,
  columns: DEFAULT_COLUMN_WIDTHS,
};

const INITIAL_DOCUMENT: AcademicDocument = {
  id: PLACEHOLDER_UUID,
  projectId: PLACEHOLDER_UUID,
  fileId: null,
  title: 'Untitled Manuscript',
  contentJson: createEmptyAcademicDoc(),
  citationStyleId: DEFAULT_CITATION_STYLE_ID,
  version: 1,
  wordCount: 0,
  createdBy: PLACEHOLDER_UUID,
  updatedBy: PLACEHOLDER_UUID,
  createdAt: BOOTSTRAP_ISO,
  updatedAt: BOOTSTRAP_ISO,
};

const INITIAL_AUTOSAVE: DocumentAutosaveState = {
  projectId: PLACEHOLDER_UUID,
  documentId: PLACEHOLDER_UUID,
  serverVersion: 1,
  dirty: false,
  saveStatus: 'idle',
  lastSavedAt: BOOTSTRAP_ISO,
  pendingOfflineDraftId: null,
  conflict: null,
  isReadOnly: false,
};

export function DesktopBootstrapRoot(): ReactElement {
  configureLocalPdfWorker();
  return (
    <main>
      <SunriseShell version="0.1.0" layout={INITIAL_LAYOUT} />
      <AcademicEditorPane
        document={INITIAL_DOCUMENT}
        role="owner"
        autosaveState={INITIAL_AUTOSAVE}
      />
      <ReferenceManagerView
        references={[]}
        availableTags={[]}
        viewState={{
          projectId: PLACEHOLDER_UUID,
          selectedReferenceId: null,
          activeTag: null,
          searchQuery: '',
          sortBy: 'updatedAt',
          sortOrder: 'desc',
          isReadOnly: false,
        }}
        onSelectReference={() => undefined}
        onChangeTag={() => undefined}
        onChangeSearch={() => undefined}
      />
      <PdfViewerPane
        state={{
          projectId: PLACEHOLDER_UUID,
          fileId: PLACEHOLDER_UUID,
          referenceId: null,
          currentPage: 1,
          totalPages: 1,
          zoom: 1,
          thumbnailsOpen: false,
          searchQuery: '',
          searchMatches: [],
          activeMatchIndex: -1,
          isReadOnly: false,
        }}
        annotations={[]}
        activeSelection={null}
        onZoomChange={() => undefined}
        onPageChange={() => undefined}
        onToggleThumbnails={() => undefined}
        onSearchQueryChange={() => undefined}
        onSelectionAction={() => undefined}
      />
    </main>
  );
}

const rootElement = document.getElementById('root');
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <DesktopBootstrapRoot />
    </StrictMode>,
  );
}
