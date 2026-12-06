import { FieldValue } from '@google-cloud/firestore';
import { firestore } from '../config/gcp.js';

const VALID_STATUS = new Set(['ALLOW', 'DENY']);
const AUDIT_TIMEOUT_MS = Number(process.env.AUDIT_TIMEOUT_MS || 3000);

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout de auditoría')), ms);
    if (typeof timer.unref === 'function') timer.unref();
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Evita que un recurso largo o con saltos de línea ensucie la bitácora.
// Nunca se llama con el valor del secreto: solo con rutas o identificadores.
function cleanResource(resource) {
  if (resource == null) return null;
  const value = String(resource).replace(/[\r\n\t]+/g, ' ').trim();
  return value.length > 300 ? `${value.slice(0, 300)}…` : value;
}

// Traduce la identidad ya autenticada de la petición al formato de audit_logs.
export function actorFromRequest(req) {
  if (req.serviceToken) {
    return { actor_id: req.serviceToken.token_id, actor_role: 'ServiceToken' };
  }
  if (req.user) {
    return {
      actor_id: req.user.user_id,
      actor_role: req.effectiveRole || req.user.global_role,
    };
  }
  return { actor_id: 'anonymous', actor_role: 'Desconocido' };
}

// Inserta un evento inmutable. Solo `.add()`: nunca `.update()` ni `.delete()`.
// La escritura se espera (await) antes de responder al cliente.
export async function logEvent({
  actor_id = 'unknown',
  actor_role = 'Desconocido',
  project_id = null,
  action = 'UNKNOWN',
  resource = null,
  status = 'DENY',
} = {}) {
  const entry = {
    timestamp: FieldValue.serverTimestamp(),
    actor_id: String(actor_id || 'unknown'),
    actor_role: String(actor_role || 'Desconocido'),
    project_id: project_id || null,
    action: String(action || 'UNKNOWN'),
    resource: cleanResource(resource),
    status: VALID_STATUS.has(status) ? status : 'DENY',
  };

  const ref = await withTimeout(
    firestore.collection('audit_logs').add(entry),
    AUDIT_TIMEOUT_MS
  );
  return ref.id;
}

// Para rechazos: garantiza que la respuesta 401/403 no se caiga si Firestore falla.
export async function logDenySafely(payload) {
  try {
    return await logEvent({ ...payload, status: 'DENY' });
  } catch (error) {
    console.error('[audit] No se pudo registrar el evento DENY:', error.message);
    return null;
  }
}
