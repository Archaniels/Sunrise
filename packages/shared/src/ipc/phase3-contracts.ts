import {
  EditorPreferencesSchema,
  GetEditorPreferencesInputSchema,
  type EditorPreferences,
  type GetEditorPreferencesInput,
} from '../documents/contracts.js';
import {
  SaveExportBundleInputSchema,
  SaveExportBundleOutputSchema,
  type SaveExportBundleInput,
  type SaveExportBundleOutput,
} from '../math-export/contracts.js';
import {
  OfflineDraftRecordSchema,
  SaveOfflineDraftInputSchema,
  type OfflineDraftRecord,
  type SaveOfflineDraftInput,
} from '../quick-open/contracts.js';
import { createResultSchema, type Result } from '../result.js';
import {
  PHASE2_IPC_CHANNELS,
  PHASE2_IPC_EVENT_CHANNELS,
  PHASE2_PRELOAD_EXPOSED_KEYS,
  Phase2IpcChannelContracts,
  Phase2IpcEventContracts,
  type Phase2SunrisePreloadApi,
} from './phase2-contracts.js';

export const PHASE3_IPC_CHANNELS = {
  ...PHASE2_IPC_CHANNELS,
  EDITOR_GET_PREFERENCES: 'editor:getPreferences',
  EDITOR_SAVE_PREFERENCES: 'editor:savePreferences',
  EDITOR_SAVE_EXPORT_BUNDLE: 'editor:saveExportBundle',
  EDITOR_SYNC_OFFLINE_DRAFT: 'editor:syncOfflineDraft',
} as const;

export type Phase3IpcChannelName = (typeof PHASE3_IPC_CHANNELS)[keyof typeof PHASE3_IPC_CHANNELS];

export const PHASE3_IPC_EVENT_CHANNELS = {
  ...PHASE2_IPC_EVENT_CHANNELS,
} as const;

export type Phase3IpcEventChannelName =
  (typeof PHASE3_IPC_EVENT_CHANNELS)[keyof typeof PHASE3_IPC_EVENT_CHANNELS];

export const PHASE3_PRELOAD_EXPOSED_KEYS = [...PHASE2_PRELOAD_EXPOSED_KEYS, 'editor'] as const;

export const Phase3IpcChannelContracts = {
  ...Phase2IpcChannelContracts,
  [PHASE3_IPC_CHANNELS.EDITOR_GET_PREFERENCES]: {
    input: GetEditorPreferencesInputSchema,
    output: createResultSchema(EditorPreferencesSchema.nullable()),
  },
  [PHASE3_IPC_CHANNELS.EDITOR_SAVE_PREFERENCES]: {
    input: EditorPreferencesSchema,
    output: createResultSchema(EditorPreferencesSchema),
  },
  [PHASE3_IPC_CHANNELS.EDITOR_SAVE_EXPORT_BUNDLE]: {
    input: SaveExportBundleInputSchema,
    output: createResultSchema(SaveExportBundleOutputSchema),
  },
  [PHASE3_IPC_CHANNELS.EDITOR_SYNC_OFFLINE_DRAFT]: {
    input: SaveOfflineDraftInputSchema,
    output: createResultSchema(OfflineDraftRecordSchema),
  },
} as const;

export const Phase3IpcEventContracts = {
  ...Phase2IpcEventContracts,
} as const;

export interface Phase3SunrisePreloadApi extends Phase2SunrisePreloadApi {
  readonly editor: {
    readonly getPreferences: (
      input: GetEditorPreferencesInput,
    ) => Promise<Result<EditorPreferences | null>>;
    readonly savePreferences: (
      preferences: EditorPreferences,
    ) => Promise<Result<EditorPreferences>>;
    readonly saveExportBundle: (
      input: SaveExportBundleInput,
    ) => Promise<Result<SaveExportBundleOutput>>;
    readonly syncOfflineDraft: (
      input: SaveOfflineDraftInput,
    ) => Promise<Result<OfflineDraftRecord>>;
  };
}
