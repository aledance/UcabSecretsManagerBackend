import { Router } from 'express';

const router = Router();

// TODO (Prompt 5): Definir los 15 endpoints REST:
// - POST   /api/auth/login
// - POST   /api/auth/logout
// - GET    /api/projects/:projectId/secrets?env=:env
// - POST   /api/projects/:projectId/secrets
// - PUT    /api/projects/:projectId/secrets/:id
// - PATCH  /api/projects/:projectId/secrets/:id/revoke
// - POST   /api/projects/:projectId/secrets/:id/rollback
// - POST   /api/projects/:projectId/secrets/:id/tokens
// - POST   /api/projects/:projectId/secrets/:id/reveal
// - GET    /api/audit/logs

router.get('/health', (req, res) => {
  res.json({ ok: true, service: 'secrets-manager-api' });
});

export default router;
