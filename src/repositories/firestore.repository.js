import { FieldValue } from '@google-cloud/firestore';
import { firestore } from '../config/gcp.js';

const usersCol = () => firestore.collection('users');
const projectsCol = () => firestore.collection('projects');
const secretsCol = () => firestore.collection('secrets');
const auditCol = () => firestore.collection('audit_logs');

function docToObject(snap) {
  if (!snap.exists) return null;
  return { id: snap.id, ...snap.data() };
}

/* ------------------------------------------------------------------ */
/* Usuarios                                                            */
/* ------------------------------------------------------------------ */

export async function findUserByEmail(email) {
  const snap = await usersCol()
    .where('email', '==', String(email).toLowerCase())
    .limit(1)
    .get();
  if (snap.empty) return null;
  return docToObject(snap.docs[0]);
}

export async function getUserById(userId) {
  if (!userId) return null;
  return docToObject(await usersCol().doc(String(userId)).get());
}

export async function upsertUser(userId, data) {
  await usersCol().doc(String(userId)).set(data, { merge: true });
}

/* ------------------------------------------------------------------ */
/* Proyectos, miembros y Service Tokens                               */
/* ------------------------------------------------------------------ */

export async function getProject(projectId) {
  if (!projectId) return null;
  return docToObject(await projectsCol().doc(String(projectId)).get());
}

export async function listAllProjects() {
  const snap = await projectsCol().get();
  return snap.docs.map(docToObject);
}

export async function listProjectsForUser(userId) {
  const snap = await projectsCol().get();
  return snap.docs
    .map(docToObject)
    .filter((project) => project.members && project.members[userId]);
}

export async function createProject(projectId, data) {
  await projectsCol().doc(String(projectId)).set(data);
  return { id: String(projectId), ...data };
}

export async function updateProject(projectId, data) {
  await projectsCol().doc(String(projectId)).set(data, { merge: true });
}

export async function updateProjectMembers(projectId, members) {
  const payload = {};
  for (const [userId, role] of Object.entries(members)) {
    // Notación de punto de Firestore para actualizar una clave del mapa members.
    payload[`members.${userId}`] = role;
  }
  await projectsCol().doc(String(projectId)).update(payload);
}

export async function addServiceToken(projectId, tokenRecord) {
  await projectsCol().doc(String(projectId)).update({
    service_tokens: FieldValue.arrayUnion(tokenRecord),
  });
}

export async function revokeServiceToken(projectId, tokenId) {
  return firestore.runTransaction(async (tx) => {
    const ref = projectsCol().doc(String(projectId));
    const snap = await tx.get(ref);
    if (!snap.exists) return { status: 'not_found' };

    const data = snap.data();
    const tokens = Array.isArray(data.service_tokens) ? data.service_tokens : [];
    const index = tokens.findIndex((token) => token.token_id === tokenId);
    if (index === -1) return { status: 'token_not_found' };

    const updated = tokens.map((token, i) =>
      i === index ? { ...token, revoked: true } : token
    );
    tx.update(ref, { service_tokens: updated });
    return { status: 'ok', token: updated[index] };
  });
}

/* ------------------------------------------------------------------ */
/* Secretos y versiones                                                */
/* ------------------------------------------------------------------ */

export async function listSecretsByProject(projectId) {
  const snap = await secretsCol()
    .where('project_id', '==', String(projectId))
    .get();
  return snap.docs.map(docToObject);
}

export async function findSecretByName(projectId, environment, keyName) {
  const secrets = await listSecretsByProject(projectId);
  return (
    secrets.find(
      (secret) =>
        secret.environment === environment && secret.key_name === keyName
    ) || null
  );
}

export async function getSecret(secretId) {
  if (!secretId) return null;
  return docToObject(await secretsCol().doc(String(secretId)).get());
}

export async function createSecretWithVersion({ secretData, versionData }) {
  const secretRef = secretsCol().doc();
  const versionRef = secretRef.collection('versions').doc('1');
  const batch = firestore.batch();

  batch.set(secretRef, {
    ...secretData,
    secret_id: secretRef.id,
    current_version: 1,
    revoked: false,
    created_at: FieldValue.serverTimestamp(),
    updated_at: FieldValue.serverTimestamp(),
  });

  batch.set(versionRef, {
    ...versionData,
    version: 1,
    created_at: FieldValue.serverTimestamp(),
  });

  await batch.commit();
  return secretRef.id;
}

export async function addSecretVersion({ secretId, versionData, secretUpdates = {} }) {
  return firestore.runTransaction(async (tx) => {
    const ref = secretsCol().doc(String(secretId));
    const snap = await tx.get(ref);
    if (!snap.exists) return { status: 'not_found' };

    const data = snap.data();
    if (data.revoked) return { status: 'revoked' };

    const nextVersion = Number(data.current_version || 0) + 1;
    const versionRef = ref.collection('versions').doc(String(nextVersion));

    tx.set(versionRef, {
      ...versionData,
      version: nextVersion,
      created_at: FieldValue.serverTimestamp(),
    });

    tx.update(ref, {
      current_version: nextVersion,
      updated_at: FieldValue.serverTimestamp(),
      ...secretUpdates,
    });

    return { status: 'ok', current_version: nextVersion, secret: { id: secretId, ...data } };
  });
}

export async function listSecretVersions(secretId) {
  const snap = await secretsCol()
    .doc(String(secretId))
    .collection('versions')
    .get();

  return snap.docs
    .map((doc) => ({ version: Number(doc.id), ...doc.data() }))
    .sort((a, b) => a.version - b.version);
}

export async function getSecretVersion(secretId, version) {
  const snap = await secretsCol()
    .doc(String(secretId))
    .collection('versions')
    .doc(String(version))
    .get();
  return docToObject(snap);
}

export async function rollbackSecret({ secretId, targetVersion, actorId }) {
  return firestore.runTransaction(async (tx) => {
    const ref = secretsCol().doc(String(secretId));
    const snap = await tx.get(ref);
    if (!snap.exists) return { status: 'not_found' };

    const data = snap.data();
    if (data.revoked) return { status: 'revoked' };

    const targetRef = ref.collection('versions').doc(String(targetVersion));
    const targetSnap = await tx.get(targetRef);
    if (!targetSnap.exists) return { status: 'version_not_found' };

    const target = targetSnap.data();
    const nextVersion = Number(data.current_version || 0) + 1;
    const newVersionRef = ref.collection('versions').doc(String(nextVersion));

    // Rollback sin descifrar: se copia el criptograma tal cual.
    tx.set(newVersionRef, {
      version: nextVersion,
      ciphertext: target.ciphertext,
      iv: target.iv,
      auth_tag: target.auth_tag,
      encrypted_dek: target.encrypted_dek,
      created_by: actorId,
      created_at: FieldValue.serverTimestamp(),
    });

    tx.update(ref, {
      current_version: nextVersion,
      updated_at: FieldValue.serverTimestamp(),
    });

    return { status: 'ok', current_version: nextVersion };
  });
}

export async function revokeSecret(secretId) {
  await secretsCol().doc(String(secretId)).update({
    revoked: true,
    updated_at: FieldValue.serverTimestamp(),
  });
}

/* ------------------------------------------------------------------ */
/* Auditoría (solo lectura; las escrituras viven en audit.service.js) */
/* ------------------------------------------------------------------ */

export async function listAuditLogs(projectId) {
  const snap = await auditCol()
    .where('project_id', '==', String(projectId))
    .get();

  return snap.docs.map((doc) => ({ log_id: doc.id, ...doc.data() }));
}
