import 'dotenv/config';

/**
 * Smoke test contra un despliegue real del API.
 *
 * Uso:
 *   node scripts/smoke-remote.mjs https://tu-servicio.onrender.com
 *   npm run smoke:remote -- https://tu-servicio.onrender.com
 *
 * Variables opcionales:
 *   SMOKE_PROJECT_ID   (por defecto proj_pagos_core)
 *   SMOKE_ADMIN_EMAIL  (por defecto admin@ucab.edu.ve)
 *   SMOKE_ADMIN_PASSWORD
 *
 * El script crea secretos temporales y los elimina de Firestore al final
 * usando las credenciales locales del .env. Si no hay acceso local a
 * Firestore, igual revoca los secretos por API para que no puedan revelarse.
 */

const BASE = (process.argv[2] || process.env.BASE_URL || 'http://localhost:8080').replace(
  /\/+$/,
  ''
);
const PROJECT = process.env.SMOKE_PROJECT_ID || 'proj_pagos_core';
const ADMIN_EMAIL = process.env.SMOKE_ADMIN_EMAIL || 'admin@ucab.edu.ve';
const ADMIN_PASSWORD = process.env.SMOKE_ADMIN_PASSWORD || 'Admin123!';

const STAMP = Date.now();
const KEY_A = `SMOKE_${STAMP}`;
const KEY_B = `SMOKE_TTL_${STAMP}`;
const VALUE_A = `smoke-a-${STAMP}`;
const VALUE_A2 = `smoke-a2-${STAMP}`;
const VALUE_B = `smoke-b-${STAMP}`;

let failures = 0;
const createdSecrets = [];
const createdTokens = [];

function check(label, ok, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ' -> ' + extra : ''}`);
  if (!ok) failures += 1;
}

async function api(method, path, { token, serviceToken, body, timeout = 60000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(BASE + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(serviceToken ? { 'X-Service-Token': serviceToken } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function login(email, password) {
  const r = await api('POST', '/api/auth/login', { body: { email, password } });
  return { status: r.status, token: r.data?.token, data: r.data };
}

async function cleanup() {
  if (!createdSecrets.length) return;

  // 1) Revocación por API: garantiza que no se puedan revelar.
  try {
    const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    for (const secretId of createdSecrets) {
      await api('PATCH', `/api/projects/${PROJECT}/secrets/${secretId}/revoke`, {
        token: admin.token,
      });
    }
  } catch {
    // La limpieza local de abajo puede seguir funcionando.
  }

  // 2) Borrado local de Firestore (requiere .env con credenciales).
  try {
    const { firestore } = await import('../src/config/gcp.js');
    const batch = firestore.batch();
    for (const id of createdSecrets) {
      const ref = firestore.collection('secrets').doc(id);
      const versions = await ref.collection('versions').get();
      versions.docs.forEach((doc) => batch.delete(doc.ref));
      batch.delete(ref);
    }
    await batch.commit();
    console.log(`LIMPIEZA: ${createdSecrets.length} secreto(s) de prueba eliminado(s)`);
  } catch (error) {
    console.log(`LIMPIEZA: secretos revocados por API (Firestore local no disponible: ${error.message})`);
  }
}

async function main() {
  console.log(`Smoke remoto contra ${BASE}\n`);

  const health = await api('GET', '/api/health');
  check('health', health.status === 200 && health.data?.ok === true, `status=${health.status}`);

  const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  check('login admin', admin.status === 200 && !!admin.token, `status=${admin.status}`);
  const at = admin.token;

  const projects = await api('GET', '/api/projects', { token: at });
  check(
    'listar proyectos',
    projects.status === 200 &&
      Array.isArray(projects.data) &&
      projects.data.some((p) => p.project_id === PROJECT)
  );

  const createdA = await api('POST', `/api/projects/${PROJECT}/secrets`, {
    token: at,
    body: { environment: 'staging', key_name: KEY_A, value: VALUE_A },
  });
  const secretA = createdA.data?.secret_id;
  if (secretA) createdSecrets.push(secretA);
  check('crear secreto', createdA.status === 201 && !!secretA, `status=${createdA.status}`);

  const revealA = await api('POST', `/api/projects/${PROJECT}/secrets/${secretA}/reveal`, {
    token: at,
  });
  check(
    'revelar v1',
    revealA.status === 200 && revealA.data?.value === VALUE_A,
    `status=${revealA.status}`
  );

  const rotateA = await api('PUT', `/api/projects/${PROJECT}/secrets/${secretA}`, {
    token: at,
    body: { value: VALUE_A2 },
  });
  check(
    'rotar a v2',
    rotateA.status === 200 && rotateA.data?.current_version === 2,
    `status=${rotateA.status}`
  );

  const revealA2 = await api('POST', `/api/projects/${PROJECT}/secrets/${secretA}/reveal`, {
    token: at,
  });
  check(
    'revelar v2',
    revealA2.status === 200 && revealA2.data?.value === VALUE_A2 && revealA2.data?.version === 2,
    `status=${revealA2.status}`
  );

  const versions = await api('GET', `/api/projects/${PROJECT}/secrets/${secretA}/versions`, {
    token: at,
  });
  check(
    'listar versiones',
    versions.status === 200 && Array.isArray(versions.data) && versions.data.length === 2
  );

  const tokenStaging = await api('POST', `/api/projects/${PROJECT}/tokens`, {
    token: at,
    body: { env: 'staging' },
  });
  const stToken = tokenStaging.data?.token;
  if (tokenStaging.data?.token_id) createdTokens.push(tokenStaging.data.token_id);
  check(
    'crear service token staging',
    tokenStaging.status === 201 && !!stToken,
    `status=${tokenStaging.status}`
  );

  const revealSt = await api('POST', `/api/projects/${PROJECT}/secrets/${secretA}/reveal`, {
    serviceToken: stToken,
  });
  check(
    'service token staging revela',
    revealSt.status === 200 && revealSt.data?.value === VALUE_A2,
    `status=${revealSt.status}`
  );

  const tokenProd = await api('POST', `/api/projects/${PROJECT}/tokens`, {
    token: at,
    body: { env: 'prod' },
  });
  const prodToken = tokenProd.data?.token;
  if (tokenProd.data?.token_id) createdTokens.push(tokenProd.data.token_id);
  check('crear service token prod', tokenProd.status === 201 && !!prodToken);

  const revealWrongEnv = await api('POST', `/api/projects/${PROJECT}/secrets/${secretA}/reveal`, {
    serviceToken: prodToken,
  });
  check('token prod NO revela staging', revealWrongEnv.status === 403, `status=${revealWrongEnv.status}`);

  const createdB = await api('POST', `/api/projects/${PROJECT}/secrets`, {
    token: at,
    body: {
      environment: 'staging',
      key_name: KEY_B,
      value: VALUE_B,
      ttl_timestamp: new Date(Date.now() + 8000).toISOString(),
    },
  });
  const secretB = createdB.data?.secret_id;
  if (secretB) createdSecrets.push(secretB);
  check('crear secreto con TTL', createdB.status === 201 && !!secretB, `status=${createdB.status}`);

  const revealB = await api('POST', `/api/projects/${PROJECT}/secrets/${secretB}/reveal`, {
    token: at,
  });
  check('revelar antes del TTL', revealB.status === 200 && revealB.data?.value === VALUE_B);

  console.log('... esperando 10 s para probar la expiración ...');
  await new Promise((resolve) => setTimeout(resolve, 10000));

  const revealBExpired = await api('POST', `/api/projects/${PROJECT}/secrets/${secretB}/reveal`, {
    token: at,
  });
  check('TTL vencido -> 410', revealBExpired.status === 410, `status=${revealBExpired.status}`);

  const auditor = await login('auditor@ucab.edu.ve', 'Auditor123!');
  check('login auditor', auditor.status === 200 && !!auditor.token);

  const auditorCreate = await api('POST', `/api/projects/${PROJECT}/secrets`, {
    token: auditor.token,
    body: { environment: 'staging', key_name: `SMOKE_DENY_${STAMP}`, value: 'x' },
  });
  check('auditor NO crea secretos', auditorCreate.status === 403, `status=${auditorCreate.status}`);

  const auditorAudit = await api('GET', `/api/projects/${PROJECT}/audit`, { token: auditor.token });
  check('auditor lee auditoría', auditorAudit.status === 200 && Array.isArray(auditorAudit.data));

  const dev = await login('dev@ucab.edu.ve', 'Dev12345!');
  check('login dev', dev.status === 200 && !!dev.token);

  const devProject = await api('POST', '/api/projects', {
    token: dev.token,
    body: { name: `Smoke denegado ${STAMP}`, environments: ['dev'] },
  });
  check('dev NO crea proyectos', devProject.status === 403, `status=${devProject.status}`);

  const audit = await api('GET', `/api/projects/${PROJECT}/audit`, { token: at });
  const actions = new Set((audit.data || []).map((entry) => entry.action));
  check('auditoría SECRET_CREATE', actions.has('SECRET_CREATE'));
  check('auditoría SECRET_REVEAL', actions.has('SECRET_REVEAL'));
  check('auditoría SECRET_UPDATE', actions.has('SECRET_UPDATE'));
  check('auditoría TOKEN_CREATE', actions.has('TOKEN_CREATE'));

  const revoked = await api('PATCH', `/api/projects/${PROJECT}/secrets/${secretA}/revoke`, {
    token: at,
  });
  check('revocar secreto', revoked.status === 200 && revoked.data?.revoked === true);

  const revealRevoked = await api('POST', `/api/projects/${PROJECT}/secrets/${secretA}/reveal`, {
    token: at,
  });
  check('secreto revocado -> 410', revealRevoked.status === 410, `status=${revealRevoked.status}`);

  for (const tokenId of createdTokens) {
    const r = await api('DELETE', `/api/projects/${PROJECT}/tokens/${tokenId}`, { token: at });
    check(`revocar token ${tokenId}`, r.status === 200, `status=${r.status}`);
  }

  const revokeSt = await api('POST', `/api/projects/${PROJECT}/secrets/${secretA}/reveal`, {
    serviceToken: stToken,
  });
  check('token revocado -> 401', revokeSt.status === 401, `status=${revokeSt.status}`);
}

try {
  await main();
} catch (error) {
  console.error('ERROR:', error.message);
  failures += 1;
} finally {
  try {
    await cleanup();
  } catch (error) {
    console.error('Limpieza falló:', error.message);
    failures += 1;
  }
  console.log(failures === 0 ? '\nSMOKE OK' : `\nSMOKE CON ${failures} FALLO(S)`);
  process.exit(failures === 0 ? 0 : 1);
}
