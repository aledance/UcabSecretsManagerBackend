import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { asyncHandler, ApiError } from '../utils/http.js';
import * as repo from '../repositories/firestore.repository.js';
import { actorFromRequest, logEvent } from '../services/audit.service.js';

/**
 * POST /api/auth/login
 * Valida credenciales en users y emite un JWT efímero con
 * { user_id, email, global_role }.
 */
export const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body || {};

  if (!email || !password) {
    throw new ApiError(400, 'Email y contraseña son obligatorios');
  }
  if (!process.env.JWT_SECRET) {
    throw new ApiError(500, 'JWT_SECRET no está configurado');
  }

  const user = await repo.findUserByEmail(String(email).trim().toLowerCase());
  let valid = false;

  if (user && user.active !== false && user.password_hash) {
    valid = await bcrypt.compare(String(password), user.password_hash);
  }

  if (!valid) {
    await logEvent({
      actor_id: user?.user_id || 'anonymous',
      actor_role: user?.global_role || 'Desconocido',
      project_id: null,
      action: 'LOGIN',
      resource: 'auth/login',
      status: 'DENY',
    });
    throw new ApiError(401, 'Credenciales inválidas');
  }

  const profile = {
    user_id: user.user_id || user.id,
    email: user.email,
    global_role: user.global_role,
  };

  const token = jwt.sign(profile, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '2h',
  });

  await logEvent({
    actor_id: profile.user_id,
    actor_role: profile.global_role,
    project_id: null,
    action: 'LOGIN',
    resource: 'auth/login',
    status: 'ALLOW',
  });

  return res.status(200).json({ token, user: profile });
});

/**
 * POST /api/auth/logout
 * Registra el cierre de sesión en audit_logs; el frontend purga el JWT de RAM.
 */
export const logout = asyncHandler(async (req, res) => {
  await logEvent({
    ...actorFromRequest(req),
    project_id: null,
    action: 'LOGOUT',
    resource: 'auth/logout',
    status: 'ALLOW',
  });

  return res.status(200).json({ message: 'Sesión cerrada correctamente' });
});
