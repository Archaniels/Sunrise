import { basename, dirname, join } from 'node:path';
import {
  EditorPreferencesSchema,
  err,
  GetEditorPreferencesInputSchema,
  OfflineDraftRecordSchema,
  ok,
  SaveExportBundleInputSchema,
  SaveExportBundleOutputSchema,
  SaveOfflineDraftInputSchema,
  type EditorPreferences,
  type ExportedFileArtifact,
  type GetEditorPreferencesInput,
  type OfflineDraftRecord,
  type Result,
  type SaveExportBundleInput,
  type SaveExportBundleOutput,
  type SaveOfflineDraftInput,
} from '@sunrise/shared';

export interface Phase3DesktopServiceDeps {
  readonly showSaveDialog: (
    suggestedName: string,
  ) => Promise<{ readonly canceled: boolean; readonly filePath?: string }>;
  readonly writeFileBytes: (filePath: string, data: Uint8Array) => Promise<void>;
  readonly saveOfflineDraftRecord: (input: SaveOfflineDraftInput) => OfflineDraftRecord;
}

export interface Phase3DesktopService {
  readonly getPreferences: (
    input: GetEditorPreferencesInput,
  ) => Promise<Result<EditorPreferences | null>>;
  readonly savePreferences: (prefs: EditorPreferences) => Promise<Result<EditorPreferences>>;
  readonly saveExportBundle: (
    input: SaveExportBundleInput,
  ) => Promise<Result<SaveExportBundleOutput>>;
  readonly syncOfflineDraft: (input: SaveOfflineDraftInput) => Promise<Result<OfflineDraftRecord>>;
}

function decodeArtifactBytes(artifact: ExportedFileArtifact): Uint8Array {
  return artifact.encoding === 'base64'
    ? Uint8Array.from(Buffer.from(artifact.content, 'base64'))
    : Uint8Array.from(Buffer.from(artifact.content, 'utf8'));
}

export function createPhase3DesktopService(deps: Phase3DesktopServiceDeps): Phase3DesktopService {
  const preferencesByProject = new Map<string, EditorPreferences>();

  return {
    getPreferences: async (input): Promise<Result<EditorPreferences | null>> => {
      const parsed = GetEditorPreferencesInputSchema.safeParse(input);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid editor preferences lookup',
        });
      }
      return ok(preferencesByProject.get(parsed.data.projectId) ?? null);
    },

    savePreferences: async (prefs): Promise<Result<EditorPreferences>> => {
      const parsed = EditorPreferencesSchema.safeParse(prefs);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid editor preferences payload',
        });
      }
      preferencesByProject.set(parsed.data.projectId, parsed.data);
      return ok(parsed.data);
    },

    saveExportBundle: async (input): Promise<Result<SaveExportBundleOutput>> => {
      const parsed = SaveExportBundleInputSchema.safeParse(input);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid export bundle payload',
        });
      }
      const dialogResult = await deps.showSaveDialog(parsed.data.primaryFile.fileName);
      if (dialogResult.canceled || !dialogResult.filePath) {
        return ok(
          SaveExportBundleOutputSchema.parse({
            saved: false,
            canceled: true,
            savedFileNames: [],
          }),
        );
      }

      const targetDir = dirname(dialogResult.filePath);
      const savedFileNames: string[] = [];
      await deps.writeFileBytes(
        dialogResult.filePath,
        decodeArtifactBytes(parsed.data.primaryFile),
      );
      savedFileNames.push(basename(dialogResult.filePath));

      for (const companion of parsed.data.companionFiles) {
        const safeBaseName = basename(companion.fileName);
        const companionPath = join(targetDir, safeBaseName);
        await deps.writeFileBytes(companionPath, decodeArtifactBytes(companion));
        savedFileNames.push(safeBaseName);
      }

      return ok(
        SaveExportBundleOutputSchema.parse({
          saved: true,
          canceled: false,
          savedFileNames,
        }),
      );
    },

    syncOfflineDraft: async (input): Promise<Result<OfflineDraftRecord>> => {
      const parsed = SaveOfflineDraftInputSchema.safeParse(input);
      if (!parsed.success) {
        return err({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid offline draft payload',
        });
      }
      const record = deps.saveOfflineDraftRecord(parsed.data);
      return ok(OfflineDraftRecordSchema.parse(record));
    },
  };
}
