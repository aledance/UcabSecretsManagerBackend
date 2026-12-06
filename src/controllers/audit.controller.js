import { asyncHandler, ApiError, requireProject } from '../utils/http.js';
import { toISO, toMillis } from '../utils/serialize.js';
import * as repo from '../repositories/firestore.repository.js';

/**
 * GET /api/projects/:projectId/audit
 * Filtros: actor_id, action, status (ALLOW/DENY), from, to.
 * Solo Administrador y Auditor (validado por el middleware RBAC).
 */
export const listAudit = asyncHandler(async (req, res) => {
  const project = requireProject(req);
  const projectId = project.project_id || project.id;
  const { actor_id, action, status, from, to } = req.query;

  if (status && !['ALLOW', 'DENY'].includes(status)) {
    throw new ApiError(400, 'status debe ser ALLOW o DENY');
  }

  let fromMs = null;
  let toMs = null;

  if (from) {
    const date = new Date(from);
    if (Number.isNaN(date.getTime())) throw new ApiError(400, 'from inválido');
    fromMs = date.getTime();
  }
  if (to) {
    const date = new Date(to);
    if (Number.isNaN(date.getTime())) throw new ApiError(400, 'to inválido');
    toMs = date.getTime();
  }

  let logs = await repo.listAuditLogs(projectId);

  if (actor_id) logs = logs.filter((log) => log.actor_id === actor_id);
  if (action) {
    logs = logs.filter(
      (log) => String(log.action).toUpperCase() === String(action).toUpperCase()
    );
  }
  if (status) logs = logs.filter((log) => log.status === status);
  if (fromMs !== null) logs = logs.filter((log) => toMillis(log.timestamp) >= fromMs);
  if (toMs !== null) logs = logs.filter((log) => toMillis(log.timestamp) <= toMs);

  logs.sort((a, b) => toMillis(b.timestamp) - toMillis(a.timestamp));

  return res.status(200).json(
    logs.map((log) => ({
      log_id: log.log_id,
      timestamp: toISO(log.timestamp),
      actor_id: log.actor_id,
      actor_role: log.actor_role,
      project_id: log.project_id,
      action: log.action,
      resource: log.resource,
      status: log.status,
    }))
  );
});
