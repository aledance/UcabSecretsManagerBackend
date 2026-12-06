import crypto from 'node:crypto';
import { asyncHandler, ApiError, requireProject } from '../utils/http.js';
import { toISO } from '../utils/serialize.js';
import * as repo from '../repositories/firestore.repository.js';
import { actorFromRequest, logEvent } from '../services/audit.service.js';
import { generateServiceToken } from '../services/crypto.service.js';

const VALID_ROLES = new Set(['Administrador', 'Desarrollador', 'Auditor']);
const VALID_ENVIRONMENTS = new Set(['dev', 'staging', 'prod']);

function serializeProject(project) {
  const tokens = Array.isArray(project.service_tokens) ? project.service_tokens : [];
  return {
    project_id: project.project_id || project.id,
    name: project.name,
    environments: project.environments || [],
    members: project.members || {},
    // Nunca se expone token_hash_sha256.
    service_tokens: tokens.map((token) => ({
      token_id: token.token_id,
      env: token.env,
      revoked: Boolean(token.revoked),
      created_at: toISO(token.created_at),
    })),
    created_at: toISO(project.created_at),
  };
}

function validateEnvironments(environments) {
  if (!Array.isArray(environments) || environments.length === 0) {
    throw new ApiError(400, 'Debe indicar al menos un entorno');
  }

  const unique = [...new Set(environments.map(String))];
  for (const env of unique) {
    if (!VALID_ENVIRONMENTS.has(env)) {
      throw new ApiError(400, `Entorno inválido: ${env}`);
    }
  }
  return unique;
}

function validateMembers(members) {
  if (members == null) return {};
  if (typeof members !== 'object' || Array.isArray(members)) {
    throw new ApiError(400, 'members debe ser un objeto { user_id: rol }');
  }

  const result = {};
  for (const [userId, role] of Object.entries(members)) {
    if (!/^[A-Za-z0-9_-]+$/.test(userId)) {
      throw new ApiError(400, `user_id inválido: ${userId}`);
    }
    if (!VALID_ROLES.has(role)) {
      throw new ApiError(400, `Rol inválido para ${userId}: ${role}`);
    }
    result[userId] = role;
  }
  return result;
}

/** GET /api/projects */
export const listProjects = asyncHandler(async (req, res) => {
  const projects =
    req.user.global_role === 'Administrador'
      ? await repo.listAllProjects()
      : await repo.listProjectsForUser(req.user.user_id);

  return res.status(200).json(projects.map(serializeProject));
});

/** POST /api/projects */
export const createProject = asyncHandler(async (req, res) => {
  const { name, environments, members, project_id } = req.body || {};

  if (!name || typeof name !== 'string' || !name.trim()) {
    throw new ApiError(400, 'El nombre del proyecto es obligatorio');
  }

  const envs = validateEnvironments(environments);
  const memberMap = validateMembers(members);

  const projectId = project_id
    ? String(project_id).trim()
    : `proj_${crypto.randomBytes(6).toString('hex')}`;

  if (!/^[A-Za-z0-9_-]{3,80}$/.test(projectId)) {
    throw new ApiError(400, 'project_id inválido');
  }
  if (await repo.getProject(projectId)) {
    throw new ApiError(400, `El proyecto ${projectId} ya existe`);
  }

  const data = {
    project_id: projectId,
    name: name.trim(),
    environments: envs,
    members: memberMap,
    service_tokens: [],
    created_at: new Date(),
  };

  await repo.createProject(projectId, data);

  await logEvent({
    ...actorFromRequest(req),
    project_id: projectId,
    action: 'PROJECT_CREATE',
    resource: projectId,
    status: 'ALLOW',
  });

  return res.status(201).json(serializeProject(data));
});

/** PUT /api/projects/:projectId/members */
export const updateMembers = asyncHandler(async (req, res) => {
  const project = requireProject(req);
  const { user_id, role } = req.body || {};

  if (!user_id || !/^[A-Za-z0-9_-]+$/.test(String(user_id))) {
    throw new ApiError(400, 'user_id inválido');
  }
  if (!VALID_ROLES.has(role)) {
    throw new ApiError(400, 'Rol inválido (Administrador, Desarrollador o Auditor)');
  }

  const user = await repo.getUserById(String(user_id));
  if (!user) throw new ApiError(404, 'Usuario no encontrado');

  await repo.updateProjectMembers(project.project_id || project.id, {
    [user_id]: role,
  });

  const members = { ...(project.members || {}), [user_id]: role };

  await logEvent({
    ...actorFromRequest(req),
    project_id: project.project_id || project.id,
    action: 'ROLE_UPDATE',
    resource: `${project.project_id || project.id}/members/${user_id}`,
    status: 'ALLOW',
  });

  return res.status(200).json({
    project_id: project.project_id || project.id,
    members,
  });
});

/** POST /api/projects/:projectId/tokens */
export const createToken = asyncHandler(async (req, res) => {
  const project = requireProject(req);
  const { env } = req.body || {};

  if (!env || !project.environments?.includes(env)) {
    throw new ApiError(
      400,
      'Debe indicar un env válido del proyecto (dev, staging o prod)'
    );
  }

  const { token, hash } = generateServiceToken();
  const record = {
    token_id: `tok_${crypto.randomBytes(8).toString('hex')}`,
    token_hash_sha256: hash,
    env,
    revoked: false,
    created_at: new Date(),
  };

  await repo.addServiceToken(project.project_id || project.id, record);

  await logEvent({
    ...actorFromRequest(req),
    project_id: project.project_id || project.id,
    action: 'TOKEN_CREATE',
    resource: `${project.project_id || project.id}/${env}`,
    status: 'ALLOW',
  });

  // El token en claro se devuelve una única vez.
  return res.status(201).json({ token_id: record.token_id, env, token });
});

/** DELETE /api/projects/:projectId/tokens/:tokenId */
export const revokeToken = asyncHandler(async (req, res) => {
  const project = requireProject(req);
  const projectId = project.project_id || project.id;

  const result = await repo.revokeServiceToken(projectId, req.params.tokenId);
  if (result.status === 'not_found') {
    throw new ApiError(404, 'Proyecto no encontrado');
  }
  if (result.status === 'token_not_found') {
    throw new ApiError(404, 'Service Token no encontrado');
  }

  await logEvent({
    ...actorFromRequest(req),
    project_id: projectId,
    action: 'TOKEN_REVOKE',
    resource: `${projectId}/tokens/${req.params.tokenId}`,
    status: 'ALLOW',
  });

  return res.status(200).json({ token_id: req.params.tokenId, revoked: true });
});
