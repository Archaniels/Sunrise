import {
  ExportDocumentInputSchema,
  ImportDocxInputSchema,
  MAX_DOCX_IMPORT_BASE64_CHARS,
  UuidSchema,
  type ProjectAction,
} from '@sunrise/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthService } from '../services/auth-service.js';
import type { DocumentExportService, IoActor } from '../services/document-export-service.js';
import type { DocumentImportService } from '../services/document-import-service.js';
import type { ProjectService } from '../services/project-service.js';
import { sendErrorReply } from './auth-controller.js';

export const DOCX_IMPORT_BODY_LIMIT_BYTES = MAX_DOCX_IMPORT_BASE64_CHARS + 64 * 1024;

export interface DocumentIoRouteGuardOptions {
  readonly assertFileInProject?: (projectId: string, fileId: string) => Promise<boolean>;
}

function readUuidParam(params: unknown, key: string): string | null {
  if (typeof params === 'object' && params !== null && key in params) {
    const value = Reflect.get(params, key);
    if (typeof value === 'string' && UuidSchema.safeParse(value).success) {
      return value;
    }
  }
  return null;
}

async function resolveIoActor(
  request: FastifyRequest,
  reply: FastifyReply,
  authService: AuthService,
  projectService: ProjectService,
  projectId: string,
  action: ProjectAction,
): Promise<IoActor | null> {
  const me = await authService.getMe(request.headers.authorization);
  if (!me.ok) {
    sendErrorReply(reply, me.error.code, me.error.message);
    return null;
  }
  const access = await projectService.assertAccess(me.value.id, projectId, action);
  if (!access.ok) {
    sendErrorReply(reply, access.error.code, access.error.message);
    return null;
  }
  return { userId: me.value.id, role: access.value.role };
}

async function verifyImportSourceOwnership(
  reply: FastifyReply,
  guards: DocumentIoRouteGuardOptions | undefined,
  projectId: string,
  sourceFileId: string | undefined,
): Promise<boolean> {
  if (!sourceFileId) {
    return true;
  }
  if (!guards?.assertFileInProject) {
    sendErrorReply(reply, 'NOT_FOUND', 'Source file not found in this project');
    return false;
  }
  const owned = await guards.assertFileInProject(projectId, sourceFileId);
  if (!owned) {
    sendErrorReply(reply, 'NOT_FOUND', 'Source file not found in this project');
    return false;
  }
  return true;
}

export function registerDocumentIoRoutes(
  app: FastifyInstance,
  authService: AuthService,
  projectService: ProjectService,
  exportService: DocumentExportService,
  importService: DocumentImportService,
  guards?: DocumentIoRouteGuardOptions,
): void {
  app.post(
    '/projects/:projectId/documents/import/docx',
    { bodyLimit: DOCX_IMPORT_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const projectId = readUuidParam(request.params, 'projectId');
      if (!projectId) {
        return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId parameter');
      }
      const actor = await resolveIoActor(
        request,
        reply,
        authService,
        projectService,
        projectId,
        'edit_documents',
      );
      if (!actor) {
        return reply;
      }
      const body = typeof request.body === 'object' && request.body !== null ? request.body : {};
      const parsed = ImportDocxInputSchema.safeParse({ ...body, projectId });
      if (!parsed.success) {
        return sendErrorReply(
          reply,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? 'Invalid DOCX import payload',
        );
      }
      if (
        !(await verifyImportSourceOwnership(reply, guards, projectId, parsed.data.sourceFileId))
      ) {
        return reply;
      }
      const result = await importService.importDocx(actor, parsed.data);
      if (!result.ok) {
        return sendErrorReply(reply, result.error.code, result.error.message);
      }
      return reply.code(201).send(result);
    },
  );

  app.post('/projects/:projectId/documents/:documentId/export', async (request, reply) => {
    const projectId = readUuidParam(request.params, 'projectId');
    const documentId = readUuidParam(request.params, 'documentId');
    if (!projectId || !documentId) {
      return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId or documentId parameter');
    }
    const actor = await resolveIoActor(
      request,
      reply,
      authService,
      projectService,
      projectId,
      'read',
    );
    if (!actor) {
      return reply;
    }
    const body = typeof request.body === 'object' && request.body !== null ? request.body : {};
    const parsed = ExportDocumentInputSchema.safeParse({ ...body, projectId, documentId });
    if (!parsed.success) {
      return sendErrorReply(
        reply,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid document export payload',
      );
    }
    const result = await exportService.exportDocument(actor, parsed.data);
    if (!result.ok) {
      return sendErrorReply(reply, result.error.code, result.error.message);
    }
    return reply.code(200).send(result);
  });
}
