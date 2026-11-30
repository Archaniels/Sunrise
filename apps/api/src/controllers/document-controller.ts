import {
  CreateDocumentCommentInputSchema,
  CreateDocumentInputSchema,
  CreateDocumentSnapshotInputSchema,
  ListDocumentCommentsQuerySchema,
  ListDocumentsQuerySchema,
  ReplyDocumentCommentInputSchema,
  ResolveDocumentCommentInputSchema,
  RestoreDocumentSnapshotInputSchema,
  UpdateDocumentInputSchema,
  UuidSchema,
  type ProjectAction,
} from '@sunrise/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthService } from '../services/auth-service.js';
import type { DocumentActor, DocumentService } from '../services/document-service.js';
import type { ProjectService } from '../services/project-service.js';
import { sendErrorReply } from './auth-controller.js';

export interface DocumentRouteGuardOptions {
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

function readQueryParam(query: unknown, key: string): unknown {
  if (typeof query !== 'object' || query === null || !(key in query)) {
    return undefined;
  }
  const value = Reflect.get(query, key);
  return value === undefined || value === '' ? undefined : value;
}

function parseQueryLimit(query: unknown): unknown {
  const raw = readQueryParam(query, 'limit');
  if (raw === undefined || typeof raw === 'number') {
    return raw;
  }
  if (typeof raw === 'string') {
    const parsed = Number(raw.trim());
    return Number.isFinite(parsed) ? parsed : raw;
  }
  return raw;
}

async function resolveDocumentActor(
  request: FastifyRequest,
  reply: FastifyReply,
  authService: AuthService,
  projectService: ProjectService,
  projectId: string,
  action: ProjectAction,
): Promise<DocumentActor | null> {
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

function readProjectAndDocumentIds(
  params: unknown,
): { readonly projectId: string; readonly documentId: string } | null {
  const projectId = readUuidParam(params, 'projectId');
  const documentId = readUuidParam(params, 'documentId');
  return projectId && documentId ? { projectId, documentId } : null;
}

async function ensureOptionalFileOwned(
  reply: FastifyReply,
  guards: DocumentRouteGuardOptions | undefined,
  projectId: string,
  fileId: string | null | undefined,
): Promise<boolean> {
  if (!fileId) {
    return true;
  }
  if (!guards?.assertFileInProject) {
    sendErrorReply(reply, 'NOT_FOUND', 'File not found in this project');
    return false;
  }
  const allowed = await guards.assertFileInProject(projectId, fileId);
  if (!allowed) {
    sendErrorReply(reply, 'NOT_FOUND', 'File not found in this project');
    return false;
  }
  return true;
}

function registerCoreDocumentRoutes(
  app: FastifyInstance,
  authService: AuthService,
  projectService: ProjectService,
  documentService: DocumentService,
  guards?: DocumentRouteGuardOptions,
): void {
  app.post('/projects/:projectId/documents', async (request, reply) => {
    const projectId = readUuidParam(request.params, 'projectId');
    if (!projectId) {
      return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId parameter');
    }
    const actor = await resolveDocumentActor(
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
    const parsed = CreateDocumentInputSchema.safeParse({ ...body, projectId });
    if (!parsed.success) {
      return sendErrorReply(
        reply,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid document payload',
      );
    }
    if (!(await ensureOptionalFileOwned(reply, guards, projectId, parsed.data.fileId))) {
      return reply;
    }
    const result = await documentService.createDocument(actor, parsed.data);
    if (!result.ok) {
      return sendErrorReply(reply, result.error.code, result.error.message);
    }
    return reply.code(201).send(result);
  });

  app.get('/projects/:projectId/documents', async (request, reply) => {
    const projectId = readUuidParam(request.params, 'projectId');
    if (!projectId) {
      return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId parameter');
    }
    const actor = await resolveDocumentActor(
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
    const search = readQueryParam(request.query, 'search');
    const limit = parseQueryLimit(request.query);
    const parsed = ListDocumentsQuerySchema.safeParse({
      projectId,
      ...(search !== undefined ? { search } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    if (!parsed.success) {
      return sendErrorReply(
        reply,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid document list query',
      );
    }
    const result = await documentService.listDocuments(actor, parsed.data);
    if (!result.ok) {
      return sendErrorReply(reply, result.error.code, result.error.message);
    }
    return reply.code(200).send(result);
  });

  app.get('/projects/:projectId/documents/:documentId', async (request, reply) => {
    const ids = readProjectAndDocumentIds(request.params);
    if (!ids) {
      return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId or documentId parameter');
    }
    const actor = await resolveDocumentActor(
      request,
      reply,
      authService,
      projectService,
      ids.projectId,
      'read',
    );
    if (!actor) {
      return reply;
    }
    const result = await documentService.getDocument(actor, ids.projectId, ids.documentId);
    if (!result.ok) {
      return sendErrorReply(reply, result.error.code, result.error.message);
    }
    return reply.code(200).send(result);
  });

  app.patch('/projects/:projectId/documents/:documentId', async (request, reply) => {
    const ids = readProjectAndDocumentIds(request.params);
    if (!ids) {
      return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId or documentId parameter');
    }
    const actor = await resolveDocumentActor(
      request,
      reply,
      authService,
      projectService,
      ids.projectId,
      'edit_documents',
    );
    if (!actor) {
      return reply;
    }
    const parsed = UpdateDocumentInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendErrorReply(
        reply,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid document update payload',
      );
    }
    const result = await documentService.updateDocument(
      actor,
      ids.projectId,
      ids.documentId,
      parsed.data,
    );
    if (!result.ok) {
      return sendErrorReply(reply, result.error.code, result.error.message);
    }
    const statusCode = result.value.status === 'conflict' ? 409 : 200;
    return reply.code(statusCode).send(result);
  });
}

function registerSnapshotRoutes(
  app: FastifyInstance,
  authService: AuthService,
  projectService: ProjectService,
  documentService: DocumentService,
): void {
  app.post('/projects/:projectId/documents/:documentId/snapshots', async (request, reply) => {
    const ids = readProjectAndDocumentIds(request.params);
    if (!ids) {
      return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId or documentId parameter');
    }
    const actor = await resolveDocumentActor(
      request,
      reply,
      authService,
      projectService,
      ids.projectId,
      'edit_documents',
    );
    if (!actor) {
      return reply;
    }
    const body = typeof request.body === 'object' && request.body !== null ? request.body : {};
    const parsed = CreateDocumentSnapshotInputSchema.safeParse({
      ...body,
      projectId: ids.projectId,
      documentId: ids.documentId,
    });
    if (!parsed.success) {
      return sendErrorReply(
        reply,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid snapshot payload',
      );
    }
    const result = await documentService.createSnapshot(actor, parsed.data);
    if (!result.ok) {
      return sendErrorReply(reply, result.error.code, result.error.message);
    }
    return reply.code(201).send(result);
  });

  app.get('/projects/:projectId/documents/:documentId/snapshots', async (request, reply) => {
    const ids = readProjectAndDocumentIds(request.params);
    if (!ids) {
      return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId or documentId parameter');
    }
    const actor = await resolveDocumentActor(
      request,
      reply,
      authService,
      projectService,
      ids.projectId,
      'read',
    );
    if (!actor) {
      return reply;
    }
    const result = await documentService.listSnapshots(actor, ids.projectId, ids.documentId);
    if (!result.ok) {
      return sendErrorReply(reply, result.error.code, result.error.message);
    }
    return reply.code(200).send(result);
  });
}

function readSnapshotRestoreIds(params: unknown): {
  readonly projectId: string;
  readonly documentId: string;
  readonly snapshotId: string;
} | null {
  const ids = readProjectAndDocumentIds(params);
  const snapshotId = readUuidParam(params, 'snapshotId');
  return ids && snapshotId ? { ...ids, snapshotId } : null;
}

function registerRestoreSnapshotRoute(
  app: FastifyInstance,
  authService: AuthService,
  projectService: ProjectService,
  documentService: DocumentService,
): void {
  app.post(
    '/projects/:projectId/documents/:documentId/snapshots/:snapshotId/restore',
    async (request, reply) => {
      const ids = readSnapshotRestoreIds(request.params);
      if (!ids) {
        return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid snapshot restore parameters');
      }
      const actor = await resolveDocumentActor(
        request,
        reply,
        authService,
        projectService,
        ids.projectId,
        'edit_documents',
      );
      if (!actor) {
        return reply;
      }
      const body = typeof request.body === 'object' && request.body !== null ? request.body : {};
      const parsed = RestoreDocumentSnapshotInputSchema.safeParse({ ...body, ...ids });
      if (!parsed.success) {
        return sendErrorReply(
          reply,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? 'Invalid snapshot restore payload',
        );
      }
      const result = await documentService.restoreSnapshot(actor, parsed.data);
      if (!result.ok) {
        return sendErrorReply(reply, result.error.code, result.error.message);
      }
      return reply.code(result.value.status === 'conflict' ? 409 : 200).send(result);
    },
  );
}

function registerCommentRoutes(
  app: FastifyInstance,
  authService: AuthService,
  projectService: ProjectService,
  documentService: DocumentService,
): void {
  app.post('/projects/:projectId/documents/:documentId/comments', async (request, reply) => {
    const ids = readProjectAndDocumentIds(request.params);
    if (!ids) {
      return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId or documentId parameter');
    }
    const actor = await resolveDocumentActor(
      request,
      reply,
      authService,
      projectService,
      ids.projectId,
      'edit_documents',
    );
    if (!actor) {
      return reply;
    }
    const body = typeof request.body === 'object' && request.body !== null ? request.body : {};
    const parsed = CreateDocumentCommentInputSchema.safeParse({
      ...body,
      projectId: ids.projectId,
      documentId: ids.documentId,
    });
    if (!parsed.success) {
      return sendErrorReply(
        reply,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid comment payload',
      );
    }
    const result = await documentService.createComment(actor, parsed.data);
    if (!result.ok) {
      return sendErrorReply(reply, result.error.code, result.error.message);
    }
    return reply.code(201).send(result);
  });

  app.get('/projects/:projectId/documents/:documentId/comments', async (request, reply) => {
    const ids = readProjectAndDocumentIds(request.params);
    if (!ids) {
      return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId or documentId parameter');
    }
    const actor = await resolveDocumentActor(
      request,
      reply,
      authService,
      projectService,
      ids.projectId,
      'read',
    );
    if (!actor) {
      return reply;
    }
    const status = readQueryParam(request.query, 'status');
    const parsed = ListDocumentCommentsQuerySchema.safeParse({
      projectId: ids.projectId,
      documentId: ids.documentId,
      ...(status !== undefined ? { status } : {}),
    });
    if (!parsed.success) {
      return sendErrorReply(
        reply,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid comments query',
      );
    }
    const result = await documentService.listComments(actor, parsed.data);
    if (!result.ok) {
      return sendErrorReply(reply, result.error.code, result.error.message);
    }
    return reply.code(200).send(result);
  });

  app.post(
    '/projects/:projectId/documents/:documentId/comments/:commentId/replies',
    async (request, reply) => {
      const ids = readProjectAndDocumentIds(request.params);
      const commentId = readUuidParam(request.params, 'commentId');
      if (!ids || !commentId) {
        return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid comment reply parameters');
      }
      const actor = await resolveDocumentActor(
        request,
        reply,
        authService,
        projectService,
        ids.projectId,
        'edit_documents',
      );
      if (!actor) {
        return reply;
      }
      const body = typeof request.body === 'object' && request.body !== null ? request.body : {};
      const parsed = ReplyDocumentCommentInputSchema.safeParse({
        ...body,
        projectId: ids.projectId,
        documentId: ids.documentId,
        commentId,
      });
      if (!parsed.success) {
        return sendErrorReply(
          reply,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? 'Invalid comment reply payload',
        );
      }
      const result = await documentService.replyToComment(actor, parsed.data);
      if (!result.ok) {
        return sendErrorReply(reply, result.error.code, result.error.message);
      }
      return reply.code(201).send(result);
    },
  );

  app.patch(
    '/projects/:projectId/documents/:documentId/comments/:commentId',
    async (request, reply) => {
      const ids = readProjectAndDocumentIds(request.params);
      const commentId = readUuidParam(request.params, 'commentId');
      if (!ids || !commentId) {
        return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid comment update parameters');
      }
      const actor = await resolveDocumentActor(
        request,
        reply,
        authService,
        projectService,
        ids.projectId,
        'edit_documents',
      );
      if (!actor) {
        return reply;
      }
      const body = typeof request.body === 'object' && request.body !== null ? request.body : {};
      const parsed = ResolveDocumentCommentInputSchema.safeParse({
        ...body,
        projectId: ids.projectId,
        documentId: ids.documentId,
        commentId,
      });
      if (!parsed.success) {
        return sendErrorReply(
          reply,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? 'Invalid comment resolution payload',
        );
      }
      const result = await documentService.resolveComment(actor, parsed.data);
      if (!result.ok) {
        return sendErrorReply(reply, result.error.code, result.error.message);
      }
      return reply.code(200).send(result);
    },
  );
}

export function registerDocumentRoutes(
  app: FastifyInstance,
  authService: AuthService,
  projectService: ProjectService,
  documentService: DocumentService,
  guards?: DocumentRouteGuardOptions,
): void {
  registerCoreDocumentRoutes(app, authService, projectService, documentService, guards);
  registerSnapshotRoutes(app, authService, projectService, documentService);
  registerRestoreSnapshotRoute(app, authService, projectService, documentService);
  registerCommentRoutes(app, authService, projectService, documentService);
}
