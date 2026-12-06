import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { asyncHandler } from '../utils/http.js';
import * as repo from '../repositories/firestore.repository.js';
import { sha256Hex } from '../services/crypto.service.js';
import { logDenySafely } from '../services/audit.service.js';

// Comparación en tiempo constante de dos hashes hexadecimales.
function safeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

async function reject(req, res, message) {
  await logDenySafely({
    actor_id: req.user?.user_id || req.serviceToken?.token_id || 'anonymous',
    actor_role: req.user?.global_role || req.serviceToken?.actor_role || 'Desconocido',
    project_id: req.params?.projectId || null,
    action: 'AUTH',
    resource: `${req.method} ${req.originalUrl}`,
  });
  return res.status(401).json({ error: message });
}

/**
 * Acepta:
 *  - Authorization: Bearer <JWT>  (Consola Web)
 *  - X-Service-Token: <token>     (aplicaciones externas, ligado a un proyecto)
 * En ambos casos deja la identidad en req.user / req.serviceToken.
 */
export const authMiddleware = asyncHandler(async (req, res, next) => {
  const header = req.headers.authorization || '';
  const serviceTokenHeader = req.headers['x-service-token'];

  if (header.startsWith('Bearer ')) {
    if (!process.env.JWT_SECRET) {
      throw new Error('JWT_SECRET no está configurado.');
    }

    let payload;
    try {
      payload = jwt.verify(header.slice(7).trim(), process.env.JWT_SECRET);
    } catch {
      return reject(req, res, 'Token de sesión inválido o expirado');
    }

    const user = await repo.getUserById(payload.user_id);
    if (!user || user.active === false) {
      return reject(req, res, 'Usuario inexistente o inactivo');
    }

    req.user = {
      user_id: user.user_id || user.id,
      email: user.email,
      global_role: user.global_role,
    };
    req.authType = 'jwt';
    return next();
  }

  if (serviceTokenHeader) {
    const projectId = req.params?.projectId;
    if (!projectId) {
      return reject(req, res, 'El Service Token requiere un proyecto en la ruta');
    }

    const project = await repo.getProject(projectId);
    const hash = sha256Hex(serviceTokenHeader);
    const tokenRecord = (project?.service_tokens || []).find(
      (token) => !token.revoked && safeHexEqual(token.token_hash_sha256, hash)
    );

    if (!tokenRecord) {
      return reject(req, res, 'Service Token inválido, revocado o inexistente');
    }

    req.serviceToken = {
      token_id: tokenRecord.token_id,
      project_id: projectId,
      env: tokenRecord.env,
      actor_role: 'ServiceToken',
    };
    req.project = project;
    req.authType = 'service_token';
    return next();
  }

  return reject(req, res, 'Debe autenticarse con Bearer JWT o X-Service-Token');
});
