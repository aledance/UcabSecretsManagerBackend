import { Router } from 'express';
import { asyncHandler } from '../utils/http.js';
import { authMode, kekProvider } from '../config/gcp.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { rbac } from '../middlewares/rbac.middleware.js';
import * as authController from '../controllers/auth.controller.js';
import * as projectController from '../controllers/project.controller.js';
import * as secretController from '../controllers/secret.controller.js';
import * as auditController from '../controllers/audit.controller.js';

const router = Router();

// Health check (público, útil para Cloud Run / Render / monitoreo).
// Con ?deep=1 comprueba también el acceso a Firestore y devuelve un
// diagnóstico sanitizado (nunca valores de variables ni secretos).
router.get(
  '/health',
  asyncHandler(async (req, res) => {
    const payload = {
      ok: true,
      service: 'secrets-manager-api',
      auth: authMode,
      kek: kekProvider,
    };

    if (req.query.deep === '1') {
      payload.configured = {
        GCP_PROJECT_ID: Boolean(process.env.GCP_PROJECT_ID),
        GCP_SERVICE_ACCOUNT: Boolean(process.env.GCP_SERVICE_ACCOUNT),
        FIREBASE_TOKEN: Boolean(process.env.FIREBASE_TOKEN),
        JWT_SECRET: Boolean(process.env.JWT_SECRET),
        LOCAL_MASTER_KEY: Boolean(process.env.LOCAL_MASTER_KEY),
      };

      try {
        const { firestore } = await import('../config/gcp.js');
        await firestore.collection('users').limit(1).get();
        payload.firestore = 'ok';
      } catch (error) {
        payload.firestore = 'error';
        payload.error_code = String(error.code || error.name || 'unknown');
        payload.error_message = String(error.message || '').slice(0, 300);
      }
    }

    res.json(payload);
  })
);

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
