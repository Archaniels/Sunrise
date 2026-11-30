import {
  AcademicDocJsonSchema,
  FormatDocumentCitationsInputSchema,
  MentionQuerySchema,
  ok,
  RegisterCslStyleInputSchema,
  SaveAndCitePaperInputSchema,
  UuidSchema,
  type ProjectAction,
  type Reference,
} from '@sunrise/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthService } from '../services/auth-service.js';
import type { CslFormatterService } from '../services/csl-formatter-service.js';
import type {
  CitationActor,
  MentionAutocompleteService,
} from '../services/mention-autocomplete-service.js';
import type { ProjectService } from '../services/project-service.js';
import { sendErrorReply } from './auth-controller.js';

export interface CitationRouteDeps {
  readonly mentionService: MentionAutocompleteService;
  readonly cslService: CslFormatterService;
  readonly listProjectReferences: (projectId: string) => Promise<readonly Reference[]>;
  readonly assertDocumentInProject?: (projectId: string, documentId: string) => Promise<boolean>;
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

async function resolveCitationActor(
  request: FastifyRequest,
  reply: FastifyReply,
  authService: AuthService,
  projectService: ProjectService,
  projectId: string,
  action: ProjectAction,
): Promise<CitationActor | null> {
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

async function ensureDocumentOwned(
  reply: FastifyReply,
  deps: CitationRouteDeps,
  projectId: string,
  documentId: string,
): Promise<boolean> {
  if (!deps.assertDocumentInProject) {
    sendErrorReply(reply, 'NOT_FOUND', 'Document not found in this project');
    return false;
  }
  const owned = await deps.assertDocumentInProject(projectId, documentId);
  if (!owned) {
    sendErrorReply(reply, 'NOT_FOUND', 'Document not found in this project');
    return false;
  }
  return true;
}

async function resolveAuthorizedDocumentRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  authService: AuthService,
  projectService: ProjectService,
  deps: CitationRouteDeps,
): Promise<{
  readonly projectId: string;
  readonly documentId: string;
  readonly actor: CitationActor;
} | null> {
  const projectId = readUuidParam(request.params, 'projectId');
  const documentId = readUuidParam(request.params, 'documentId');
  if (!projectId || !documentId) {
    sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId or documentId parameter');
    return null;
  }
  const actor = await resolveCitationActor(
    request,
    reply,
    authService,
    projectService,
    projectId,
    'edit_documents',
  );
  if (!actor) {
    return null;
  }
  if (!(await ensureDocumentOwned(reply, deps, projectId, documentId))) {
    return null;
  }
  return { projectId, documentId, actor };
}

function registerMentionRoutes(
  app: FastifyInstance,
  authService: AuthService,
  projectService: ProjectService,
  deps: CitationRouteDeps,
): void {
  app.post('/projects/:projectId/mentions/query', async (request, reply) => {
    const projectId = readUuidParam(request.params, 'projectId');
    if (!projectId) {
      return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId parameter');
    }
    const actor = await resolveCitationActor(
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
    const parsed = MentionQuerySchema.safeParse({ ...body, projectId });
    if (!parsed.success) {
      return sendErrorReply(
        reply,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid mention query payload',
      );
    }
    const result = await deps.mentionService.queryMentions(actor, parsed.data);
    if (!result.ok) {
      return sendErrorReply(reply, result.error.code, result.error.message);
    }
    return reply.code(200).send(result);
  });

  app.post(
    '/projects/:projectId/documents/:documentId/citations/save-and-cite',
    async (request, reply) => {
      const ctx = await resolveAuthorizedDocumentRequest(
        request,
        reply,
        authService,
        projectService,
        deps,
      );
      if (!ctx) {
        return reply;
      }
      const body = typeof request.body === 'object' && request.body !== null ? request.body : {};
      const parsed = SaveAndCitePaperInputSchema.safeParse({
        ...body,
        projectId: ctx.projectId,
        documentId: ctx.documentId,
      });
      if (!parsed.success) {
        return sendErrorReply(
          reply,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? 'Invalid save-and-cite payload',
        );
      }
      const result = await deps.mentionService.saveAndCitePaper(ctx.actor, parsed.data);
      if (!result.ok) {
        return sendErrorReply(reply, result.error.code, result.error.message);
      }
      return reply.code(result.value.created ? 201 : 200).send(result);
    },
  );

  app.post('/projects/:projectId/documents/:documentId/citations/sync', async (request, reply) => {
    const ctx = await resolveAuthorizedDocumentRequest(
      request,
      reply,
      authService,
      projectService,
      deps,
    );
    if (!ctx) {
      return reply;
    }
    const bodyObj = typeof request.body === 'object' && request.body !== null ? request.body : {};
    const rawDoc = 'contentJson' in bodyObj ? Reflect.get(bodyObj, 'contentJson') : request.body;
    const parsedDoc = AcademicDocJsonSchema.safeParse(rawDoc);
    if (!parsedDoc.success) {
      return sendErrorReply(
        reply,
        'VALIDATION_ERROR',
        parsedDoc.error.issues[0]?.message ?? 'Invalid document contentJson payload',
      );
    }
    const parsedWithCitations = deps.mentionService.parseMarkdownCitationsToDoc(parsedDoc.data);
    const result = await deps.mentionService.syncDocumentCitations(
      ctx.actor,
      ctx.projectId,
      ctx.documentId,
      parsedWithCitations,
    );
    if (!result.ok) {
      return sendErrorReply(reply, result.error.code, result.error.message);
    }
    return reply.code(200).send(result);
  });
}

async function handleScopedCslRegistration(
  request: FastifyRequest,
  reply: FastifyReply,
  authService: AuthService,
  projectService: ProjectService,
  deps: CitationRouteDeps,
  projectId: string,
): Promise<FastifyReply> {
  const actor = await resolveCitationActor(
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
  const parsed = RegisterCslStyleInputSchema.safeParse(request.body);
  if (!parsed.success) {
    return sendErrorReply(
      reply,
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message ?? 'Invalid CSL style payload',
    );
  }
  const result = deps.cslService.registerStyle(parsed.data, projectId);
  if (!result.ok) {
    return sendErrorReply(reply, result.error.code, result.error.message);
  }
  return reply.code(201).send(result);
}

function registerCslRoutes(
  app: FastifyInstance,
  authService: AuthService,
  projectService: ProjectService,
  deps: CitationRouteDeps,
): void {
  app.get('/csl/styles', async (request, reply) => {
    const me = await authService.getMe(request.headers.authorization);
    if (!me.ok) {
      return sendErrorReply(reply, me.error.code, me.error.message);
    }
    return reply.code(200).send(ok(deps.cslService.listStyles()));
  });

  app.get('/projects/:projectId/csl/styles', async (request, reply) => {
    const projectId = readUuidParam(request.params, 'projectId');
    if (!projectId) {
      return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId parameter');
    }
    const actor = await resolveCitationActor(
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
    return reply.code(200).send(ok(deps.cslService.listStyles(projectId)));
  });

  app.post('/projects/:projectId/csl/styles', async (request, reply) => {
    const projectId = readUuidParam(request.params, 'projectId');
    if (!projectId) {
      return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId parameter');
    }
    return handleScopedCslRegistration(
      request,
      reply,
      authService,
      projectService,
      deps,
      projectId,
    );
  });

  app.post('/csl/styles', async (request, reply) => {
    const projectId = readUuidParam(request.body, 'projectId');
    if (!projectId) {
      return sendErrorReply(
        reply,
        'VALIDATION_ERROR',
        'A valid projectId is required to register a custom CSL style',
      );
    }
    return handleScopedCslRegistration(
      request,
      reply,
      authService,
      projectService,
      deps,
      projectId,
    );
  });

  app.post('/projects/:projectId/citations/format', async (request, reply) => {
    const projectId = readUuidParam(request.params, 'projectId');
    if (!projectId) {
      return sendErrorReply(reply, 'VALIDATION_ERROR', 'Invalid projectId parameter');
    }
    const actor = await resolveCitationActor(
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
    const parsed = FormatDocumentCitationsInputSchema.safeParse({ ...body, projectId });
    if (!parsed.success) {
      return sendErrorReply(
        reply,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid citation format payload',
      );
    }
    const references = await deps.listProjectReferences(projectId);
    const formatted = deps.cslService.formatDocument({
      styleId: parsed.data.styleId,
      contentJson: parsed.data.contentJson,
      references,
      projectId,
    });
    if (!formatted.ok) {
      return sendErrorReply(reply, formatted.error.code, formatted.error.message);
    }
    return reply.code(200).send(formatted);
  });
}

export function registerCitationRoutes(
  app: FastifyInstance,
  authService: AuthService,
  projectService: ProjectService,
  deps: CitationRouteDeps,
): void {
  registerMentionRoutes(app, authService, projectService, deps);
  registerCslRoutes(app, authService, projectService, deps);
}
