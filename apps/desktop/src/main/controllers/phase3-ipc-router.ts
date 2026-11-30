import {
  err,
  PHASE3_IPC_CHANNELS,
  Phase3IpcChannelContracts,
  type EditorPreferences,
  type GetEditorPreferencesInput,
  type OfflineDraftRecord,
  type Result,
  type SaveExportBundleInput,
  type SaveExportBundleOutput,
  type SaveOfflineDraftInput,
} from '@sunrise/shared';
import type { z } from 'zod';

export interface Phase3IpcRouterServices {
  readonly getPreferences: (
    input: GetEditorPreferencesInput,
  ) => Promise<Result<EditorPreferences | null>>;
  readonly savePreferences: (prefs: EditorPreferences) => Promise<Result<EditorPreferences>>;
  readonly saveExportBundle: (
    input: SaveExportBundleInput,
  ) => Promise<Result<SaveExportBundleOutput>>;
  readonly syncOfflineDraft: (input: SaveOfflineDraftInput) => Promise<Result<OfflineDraftRecord>>;
}

export type Phase3IpcHandlerFn<TOutput> = (payload?: unknown) => Promise<Result<TOutput>>;

export type Phase3OnlyChannelName =
  | typeof PHASE3_IPC_CHANNELS.EDITOR_GET_PREFERENCES
  | typeof PHASE3_IPC_CHANNELS.EDITOR_SAVE_PREFERENCES
  | typeof PHASE3_IPC_CHANNELS.EDITOR_SAVE_EXPORT_BUNDLE
  | typeof PHASE3_IPC_CHANNELS.EDITOR_SYNC_OFFLINE_DRAFT;

export type Phase3IpcHandlerMap = {
  readonly [PHASE3_IPC_CHANNELS.EDITOR_GET_PREFERENCES]: Phase3IpcHandlerFn<EditorPreferences | null>;
  readonly [PHASE3_IPC_CHANNELS.EDITOR_SAVE_PREFERENCES]: Phase3IpcHandlerFn<EditorPreferences>;
  readonly [PHASE3_IPC_CHANNELS.EDITOR_SAVE_EXPORT_BUNDLE]: Phase3IpcHandlerFn<SaveExportBundleOutput>;
  readonly [PHASE3_IPC_CHANNELS.EDITOR_SYNC_OFFLINE_DRAFT]: Phase3IpcHandlerFn<OfflineDraftRecord>;
};

export interface Phase3IpcRegistrar {
  readonly handle: (
    channel: Phase3OnlyChannelName,
    listener: (event: unknown, payload?: unknown) => Promise<unknown>,
  ) => void;
  readonly removeHandler?: (channel: Phase3OnlyChannelName) => void;
}

const PHASE3_CHANNELS: ReadonlyArray<Phase3OnlyChannelName> = [
  PHASE3_IPC_CHANNELS.EDITOR_GET_PREFERENCES,
  PHASE3_IPC_CHANNELS.EDITOR_SAVE_PREFERENCES,
  PHASE3_IPC_CHANNELS.EDITOR_SAVE_EXPORT_BUNDLE,
  PHASE3_IPC_CHANNELS.EDITOR_SYNC_OFFLINE_DRAFT,
];

function createPhase3ValidatedHandler<TInput, TOutput>(
  inputSchema: z.ZodType<TInput, z.ZodTypeDef, unknown>,
  outputSchema: z.ZodType<Result<TOutput>, z.ZodTypeDef, unknown>,
  execute: (input: TInput) => Promise<Result<TOutput>>,
): Phase3IpcHandlerFn<TOutput> {
  return async (payload?: unknown): Promise<Result<TOutput>> => {
    const parsedInput = inputSchema.safeParse(payload);
    if (!parsedInput.success) {
      return err({
        code: 'VALIDATION_ERROR',
        message: parsedInput.error.issues[0]?.message ?? 'Invalid Phase 3 IPC payload',
      });
    }
    try {
      const outcome = await execute(parsedInput.data);
      const parsedOutput = outputSchema.safeParse(outcome);
      if (!parsedOutput.success) {
        return err({
          code: 'INTERNAL_ERROR',
          message: 'Phase 3 IPC service returned an invalid response',
        });
      }
      return parsedOutput.data;
    } catch (error: unknown) {
      const message =
        error instanceof Error && error.message.trim().length > 0
          ? error.message.trim().slice(0, 500)
          : 'Unhandled Phase 3 IPC service error';
      return err({ code: 'INTERNAL_ERROR', message });
    }
  };
}

export function createPhase3IpcHandlers(services: Phase3IpcRouterServices): Phase3IpcHandlerMap {
  return {
    [PHASE3_IPC_CHANNELS.EDITOR_GET_PREFERENCES]: createPhase3ValidatedHandler(
      Phase3IpcChannelContracts[PHASE3_IPC_CHANNELS.EDITOR_GET_PREFERENCES].input,
      Phase3IpcChannelContracts[PHASE3_IPC_CHANNELS.EDITOR_GET_PREFERENCES].output,
      (input) => services.getPreferences(input),
    ),
    [PHASE3_IPC_CHANNELS.EDITOR_SAVE_PREFERENCES]: createPhase3ValidatedHandler(
      Phase3IpcChannelContracts[PHASE3_IPC_CHANNELS.EDITOR_SAVE_PREFERENCES].input,
      Phase3IpcChannelContracts[PHASE3_IPC_CHANNELS.EDITOR_SAVE_PREFERENCES].output,
      (input) => services.savePreferences(input),
    ),
    [PHASE3_IPC_CHANNELS.EDITOR_SAVE_EXPORT_BUNDLE]: createPhase3ValidatedHandler(
      Phase3IpcChannelContracts[PHASE3_IPC_CHANNELS.EDITOR_SAVE_EXPORT_BUNDLE].input,
      Phase3IpcChannelContracts[PHASE3_IPC_CHANNELS.EDITOR_SAVE_EXPORT_BUNDLE].output,
      (input) => services.saveExportBundle(input),
    ),
    [PHASE3_IPC_CHANNELS.EDITOR_SYNC_OFFLINE_DRAFT]: createPhase3ValidatedHandler(
      Phase3IpcChannelContracts[PHASE3_IPC_CHANNELS.EDITOR_SYNC_OFFLINE_DRAFT].input,
      Phase3IpcChannelContracts[PHASE3_IPC_CHANNELS.EDITOR_SYNC_OFFLINE_DRAFT].output,
      (input) => services.syncOfflineDraft(input),
    ),
  };
}

export function registerPhase3IpcHandlers(
  registrar: Phase3IpcRegistrar,
  services: Phase3IpcRouterServices,
): () => void {
  const handlers = createPhase3IpcHandlers(services);
  for (const channel of PHASE3_CHANNELS) {
    registrar.removeHandler?.(channel);
    const handler = handlers[channel];
    registrar.handle(channel, (_event: unknown, payload?: unknown) => handler(payload));
  }
  return (): void => {
    for (const channel of PHASE3_CHANNELS) {
      registrar.removeHandler?.(channel);
    }
  };
}
