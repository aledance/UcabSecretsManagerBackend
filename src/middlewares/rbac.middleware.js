import { asyncHandler } from '../utils/http.js';
import * as repo from '../repositories/firestore.repository.js';
import { actorFromRequest, logDenySafely } from '../services/audit.service.js';

const ADMIN = 'Administrador';

// Nombre de la acción para la bitácora a partir del método y la ruta.
function actionForRequest(req) {
  const path = req.path || '';

  if (path.endsWith('/reveal')) return 'SECRET_REVEAL';
  if (path.endsWith('/revoke')) return 'SECRET_REVOKE';
  if (path.endsWith('/rollback')) return 'SECRET_ROLLBACK';
  if (path.endsWith('/tokens')) return 'TOKEN_CREATE';
  if (req.method === 'DELETE' && path.includes('/tokens/')) return 'TOKEN_REVOKE';
  if (path.endsWith('/members')) return 'ROLE_UPDATE';
  if (path.endsWith('/audit')) return 'AUDIT_READ';
  if (req.method === 'POST' && path.endsWith('/secrets')) return 'SECRET_CREATE';
  if (req.method === 'PUT' && path.includes('/secrets/')) return 'SECRET_UPDATE';
  if (req.method === 'GET' && path.endsWith('/secrets')) return 'SECRET_LIST';
  if (req.method === 'POST' && path === '/projects') return 'PROJECT_CREATE';
  if (req.method === 'POST' && path === '/auth/logout') return 'LOGOUT';
  return 'ACCESS';
}

/**
 * Rol efectivo:
 *  - ServiceToken -> "ServiceToken"
 *  - Administrador global -> "Administrador" en cualquier proyecto
 *  - Otros -> rol asignado en projects.members[user_id]
 *             (si no es miembro, no tiene acceso al proyecto)
 *  - Rutas fuera de un proyecto -> rol global del JWT
 */
async function resolveRole(req) {
  if (req.serviceToken) return 'ServiceToken';

  const globalRole = req.user?.global_role;
  const projectId = req.params?.projectId;

  if (!projectId) return globalRole || null;

  if (req.project === undefined) {
    req.project = await repo.getProject(projectId);
  }

  if (globalRole === ADMIN) return ADMIN;
  if (!req.project) return null;

  return req.project.members?.[req.user.user_id] || null;
}

/**
 * Middleware factory de RBAC. Al denegar escribe SIEMPRE un evento DENY
 * en audit_logs antes de responder 403.
 */
export function rbac(allowedRoles) {
  const allowed = new Set(allowedRoles);

  return asyncHandler(async (req, res, next) => {
    const role = await resolveRole(req);

    if (!role || !allowed.has(role)) {
      const actor = actorFromRequest(req);
      await logDenySafely({
        ...actor,
        actor_role: role || actor.actor_role,
        project_id: req.params?.projectId || null,
        action: actionForRequest(req),
        resource: `${req.method} ${req.originalUrl}`,
      });
      return res
        .status(403)
        .json({ error: 'No tiene permisos para realizar esta acción' });
    }

    req.effectiveRole = role;
    return next();
  });
}
