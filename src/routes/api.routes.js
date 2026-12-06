import { Router } from 'express';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { rbac } from '../middlewares/rbac.middleware.js';
import * as authController from '../controllers/auth.controller.js';
import * as projectController from '../controllers/project.controller.js';
import * as secretController from '../controllers/secret.controller.js';
import * as auditController from '../controllers/audit.controller.js';

const router = Router();

// Health check (público, útil para Cloud Run / monitoreo).
router.get('/health', (req, res) => {
  res.json({ ok: true, service: 'secrets-manager-api' });
});

/* ------------------------------- Auth ------------------------------- */
router.post('/auth/login', authController.login);
router.post(
  '/auth/logout',
  authMiddleware,
  rbac(['Administrador', 'Desarrollador', 'Auditor']),
  authController.logout
);

/* ----------------------------- Proyectos ---------------------------- */
router.get(
  '/projects',
  authMiddleware,
  rbac(['Administrador', 'Desarrollador', 'Auditor']),
  projectController.listProjects
);

router.post(
  '/projects',
  authMiddleware,
  rbac(['Administrador']),
  projectController.createProject
);

router.put(
  '/projects/:projectId/members',
  authMiddleware,
  rbac(['Administrador']),
  projectController.updateMembers
);

/* --------------------------- Service Tokens ------------------------- */
router.post(
  '/projects/:projectId/tokens',
  authMiddleware,
  rbac(['Administrador', 'Desarrollador']),
  projectController.createToken
);

router.delete(
  '/projects/:projectId/tokens/:tokenId',
  authMiddleware,
  rbac(['Administrador', 'Desarrollador']),
  projectController.revokeToken
);

/* ------------------------------ Secretos ---------------------------- */
router.get(
  '/projects/:projectId/secrets',
  authMiddleware,
  rbac(['Administrador', 'Desarrollador', 'Auditor']),
  secretController.listSecrets
);

router.post(
  '/projects/:projectId/secrets',
  authMiddleware,
  rbac(['Administrador', 'Desarrollador']),
  secretController.createSecret
);

router.put(
  '/projects/:projectId/secrets/:secretId',
  authMiddleware,
  rbac(['Administrador', 'Desarrollador']),
  secretController.rotateSecret
);

// El reveal acepta JWT (Admin/Dev) o X-Service-Token ligado al proyecto.
router.post(
  '/projects/:projectId/secrets/:secretId/reveal',
  authMiddleware,
  rbac(['Administrador', 'Desarrollador', 'ServiceToken']),
  secretController.revealSecret
);

router.get(
  '/projects/:projectId/secrets/:secretId/versions',
  authMiddleware,
  rbac(['Administrador', 'Desarrollador']),
  secretController.listVersions
);

router.post(
  '/projects/:projectId/secrets/:secretId/rollback',
  authMiddleware,
  rbac(['Administrador', 'Desarrollador']),
  secretController.rollbackSecret
);

router.patch(
  '/projects/:projectId/secrets/:secretId/revoke',
  authMiddleware,
  rbac(['Administrador', 'Desarrollador']),
  secretController.revokeSecret
);

/* ----------------------------- Auditoría ---------------------------- */
router.get(
  '/projects/:projectId/audit',
  authMiddleware,
  rbac(['Administrador', 'Auditor']),
  auditController.listAudit
);

export default router;
