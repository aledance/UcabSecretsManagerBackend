import { asyncHandler, ApiError, requireProject } from '../utils/http.js';
import { toISO, toMillis } from '../utils/serialize.js';
import * as repo from '../repositories/firestore.repository.js';
import { actorFromRequest, logEvent } from '../services/audit.service.js';
import { decryptSecret, encryptSecret } from '../services/crypto.service.js';

const VALID_ENVIRONMENTS = new Set(['dev', 'staging', 'prod']);

function assertBelongsToProject(secret, projectId) {
  if (!secret || secret.project_id !== projectId) {
    throw new ApiError(404, 'Secreto no encontrado');
  }
}

function isExpired(secret) {
  if (!secret?.ttl_timestamp) return false;
  const expiresAt = toMillis(secret.ttl_timestamp);
  return expiresAt > 0 && expiresAt <= Date.now();
}

function validateEnvironment(env, project) {
  if (!env) throw new ApiError(400, 'El parámetro env es obligatorio');
  if (!VALID_ENVIRONMENTS.has(env)) {
    throw new ApiError(400, 'Entorno inválido (dev, staging o prod)');
  }
  if (project?.environments && !project.environments.includes(env)) {
    throw new ApiError(400, `El entorno ${env} no está habilitado en el proyecto`);
  }
}

function parseTtl(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError(400, 'ttl_timestamp inválido');
  }
  if (date.getTime() <= Date.now()) {
    throw new ApiError(400, 'ttl_timestamp debe ser una fecha futura');
  }
  return date;
}

function serializeSecret(secret) {
  return {
    secret_id: secret.secret_id || secret.id,
    project_id: secret.project_id,
    environment: secret.environment,
    key_name: secret.key_name,
    current_version: secret.current_version,
    revoked: Boolean(secret.revoked),
    ttl_timestamp: toISO(secret.ttl_timestamp),
    created_by: secret.created_by || null,
    created_at: toISO(secret.created_at),
    updated_at: toISO(secret.updated_at),
  };
}

function actorIdOf(req) {
  return req.user?.user_id || req.serviceToken?.token_id || 'unknown';
}

/** GET /api/projects/:projectId/secrets?env=:env */
export const listSecrets = asyncHandler(async (req, res) => {
  const project = requireProject(req);
  const { env } = req.query;

  validateEnvironment(env, project);

  const secrets = await repo.listSecretsByProject(project.project_id || project.id);

  // Solo metadatos: nunca ciphertext, iv, auth_tag, encrypted_dek ni el valor.
  return res
    .status(200)
    .json(secrets.filter((secret) => secret.environment === env).map(serializeSecret));
});

/** POST /api/projects/:projectId/secrets */
export const createSecret = asyncHandler(async (req, res) => {
  const project = requireProject(req);
  const projectId = project.project_id || project.id;
  const { environment, key_name, value, ttl_timestamp } = req.body || {};

  validateEnvironment(environment, project);

  if (!key_name || typeof key_name !== 'string') {
    throw new ApiError(400, 'key_name es obligatorio');
  }
  const keyName = key_name.trim();
  if (!keyName || keyName.length > 120) {
    throw new ApiError(400, 'key_name inválido');
  }
  if (value === undefined || value === null || String(value).length === 0) {
    throw new ApiError(400, 'value es obligatorio');
  }

  const ttl = parseTtl(ttl_timestamp);

  const existing = await repo.findSecretByName(projectId, environment, keyName);
  if (existing) {
    throw new ApiError(
      400,
      `Ya existe un secreto ${keyName} en el entorno ${environment}`
    );
  }

  // Cifrado envolvente en RAM antes de persistir.
  const cipher = await encryptSecret(String(value));
  const actorId = actorIdOf(req);

  const secretId = await repo.createSecretWithVersion({
    secretData: {
      project_id: projectId,
      environment,
      key_name: keyName,
      created_by: actorId,
      ttl_timestamp: ttl,
    },
    versionData: {
      ...cipher,
      created_by: actorId,
    },
  });

  await logEvent({
    ...actorFromRequest(req),
    project_id: projectId,
    action: 'SECRET_CREATE',
    resource: `${environment}/${keyName}`,
    status: 'ALLOW',
  });

  return res.status(201).json({
    secret_id: secretId,
    key_name: keyName,
    environment,
    current_version: 1,
    revoked: false,
    ttl_timestamp: ttl ? ttl.toISOString() : null,
  });
});

/** PUT /api/projects/:projectId/secrets/:secretId */
export const rotateSecret = asyncHandler(async (req, res) => {
  const project = requireProject(req);
  const projectId = project.project_id || project.id;
  const { value, ttl_timestamp } = req.body || {};

  if (value === undefined || value === null || String(value).length === 0) {
    throw new ApiError(400, 'value es obligatorio');
  }

  const secret = await repo.getSecret(req.params.secretId);
  assertBelongsToProject(secret, projectId);

  if (secret.revoked) throw new ApiError(410, 'El secreto está revocado');
  if (isExpired(secret)) throw new ApiError(410, 'El secreto ha expirado');

  const updates = {};
  if (Object.prototype.hasOwnProperty.call(req.body || {}, 'ttl_timestamp')) {
    updates.ttl_timestamp = parseTtl(ttl_timestamp);
  }

  const cipher = await encryptSecret(String(value));
  const result = await repo.addSecretVersion({
    secretId: req.params.secretId,
    versionData: { ...cipher, created_by: actorIdOf(req) },
    secretUpdates: updates,
  });

  if (result.status === 'not_found') {
    throw new ApiError(404, 'Secreto no encontrado');
  }
  if (result.status === 'revoked') {
    throw new ApiError(410, 'El secreto está revocado');
  }

  await logEvent({
    ...actorFromRequest(req),
    project_id: projectId,
    action: 'SECRET_UPDATE',
    resource: `${secret.environment}/${secret.key_name}`,
    status: 'ALLOW',
  });

  return res.status(200).json({
    secret_id: req.params.secretId,
    key_name: secret.key_name,
    environment: secret.environment,
    current_version: result.current_version,
    revoked: false,
    ttl_timestamp:
      updates.ttl_timestamp !== undefined
        ? updates.ttl_timestamp
          ? updates.ttl_timestamp.toISOString()
          : null
        : toISO(secret.ttl_timestamp),
  });
});

/** POST /api/projects/:projectId/secrets/:secretId/reveal */
export const revealSecret = asyncHandler(async (req, res) => {
  const project = requireProject(req);
  const projectId = project.project_id || project.id;

  const secret = await repo.getSecret(req.params.secretId);
  assertBelongsToProject(secret, projectId);

  if (secret.revoked) {
    await logEvent({
      ...actorFromRequest(req),
      project_id: projectId,
      action: 'SECRET_REVEAL',
      resource: `${secret.environment}/${secret.key_name}`,
      status: 'DENY',
    });
    throw new ApiError(410, 'El secreto está revocado');
  }

  if (isExpired(secret)) {
    await logEvent({
      ...actorFromRequest(req),
      project_id: projectId,
      action: 'SECRET_REVEAL',
      resource: `${secret.environment}/${secret.key_name}`,
      status: 'DENY',
    });
    throw new ApiError(410, 'El secreto ha expirado');
  }

  // Un Service Token solo puede revelar secretos de su propio entorno.
  if (req.serviceToken && req.serviceToken.env !== secret.environment) {
    await logEvent({
      ...actorFromRequest(req),
      project_id: projectId,
      action: 'SECRET_REVEAL',
      resource: `${secret.environment}/${secret.key_name}`,
      status: 'DENY',
    });
    throw new ApiError(403, 'El Service Token no tiene acceso a este entorno');
  }

  const version = await repo.getSecretVersion(
    req.params.secretId,
    secret.current_version
  );
  if (!version) throw new ApiError(404, 'Versión del secreto no encontrada');

  let plaintext;
  try {
    plaintext = await decryptSecret(version);
  } catch (error) {
    // No se registra el error criptográfico con datos sensibles.
    console.error('[crypto] Falló el descifrado de un secreto:', error.message);
    try {
      await logEvent({
        ...actorFromRequest(req),
        project_id: projectId,
        action: 'SECRET_REVEAL',
        resource: `${secret.environment}/${secret.key_name}`,
        status: 'DENY',
      });
    } catch {
      // La respuesta de error no debe depender de la bitácora en este punto.
    }
    throw new ApiError(500, 'No fue posible descifrar el secreto');
  }

  // Auditoría síncrona ANTES de devolver el valor en claro.
  await logEvent({
    ...actorFromRequest(req),
    project_id: projectId,
    action: 'SECRET_REVEAL',
    resource: `${secret.environment}/${secret.key_name}`,
    status: 'ALLOW',
  });

  return res.status(200).json({
    secret_id: req.params.secretId,
    key_name: secret.key_name,
    version: secret.current_version,
    value: plaintext,
  });
});

/** GET /api/projects/:projectId/secrets/:secretId/versions */
export const listVersions = asyncHandler(async (req, res) => {
  const project = requireProject(req);
  const projectId = project.project_id || project.id;

  const secret = await repo.getSecret(req.params.secretId);
  assertBelongsToProject(secret, projectId);

  const versions = await repo.listSecretVersions(req.params.secretId);

  // Solo metadatos: sin criptograma ni texto plano.
  return res.status(200).json(
    versions.map((version) => ({
      version: version.version,
      created_by: version.created_by || null,
      created_at: toISO(version.created_at),
    }))
  );
});

/** POST /api/projects/:projectId/secrets/:secretId/rollback */
export const rollbackSecret = asyncHandler(async (req, res) => {
  const project = requireProject(req);
  const projectId = project.project_id || project.id;

  const rawVersion =
    req.body?.version ?? req.body?.version_number ?? req.query?.version;
  const targetVersion = Number(rawVersion);

  if (!Number.isInteger(targetVersion) || targetVersion < 1) {
    throw new ApiError(400, 'Debe indicar una versión válida');
  }

  const secret = await repo.getSecret(req.params.secretId);
  assertBelongsToProject(secret, projectId);

  if (secret.revoked) throw new ApiError(410, 'El secreto está revocado');

  const result = await repo.rollbackSecret({
    secretId: req.params.secretId,
    targetVersion,
    actorId: actorIdOf(req),
  });

  if (result.status === 'not_found') {
    throw new ApiError(404, 'Secreto no encontrado');
  }
  if (result.status === 'revoked') {
    throw new ApiError(410, 'El secreto está revocado');
  }
  if (result.status === 'version_not_found') {
    throw new ApiError(400, `La versión ${targetVersion} no existe`);
  }

  await logEvent({
    ...actorFromRequest(req),
    project_id: projectId,
    action: 'SECRET_ROLLBACK',
    resource: `${secret.environment}/${secret.key_name} v${targetVersion} -> v${result.current_version}`,
    status: 'ALLOW',
  });

  return res.status(200).json({
    secret_id: req.params.secretId,
    current_version: result.current_version,
  });
});

/** PATCH /api/projects/:projectId/secrets/:secretId/revoke */
export const revokeSecret = asyncHandler(async (req, res) => {
  const project = requireProject(req);
  const projectId = project.project_id || project.id;

  const secret = await repo.getSecret(req.params.secretId);
  assertBelongsToProject(secret, projectId);

  if (!secret.revoked) {
    await repo.revokeSecret(req.params.secretId);
  }

  await logEvent({
    ...actorFromRequest(req),
    project_id: projectId,
    action: 'SECRET_REVOKE',
    resource: `${secret.environment}/${secret.key_name}`,
    status: 'ALLOW',
  });

  return res.status(200).json({ secret_id: req.params.secretId, revoked: true });
});
