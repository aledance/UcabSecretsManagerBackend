import crypto from 'node:crypto';
import { kmsClient, kmsKeyName, kekProvider } from '../config/gcp.js';

// Prefijo que identifica una DEK envuelta con la KEK local. Permite que un
// mismo despliegue descifre secretos envueltos con KMS y con la KEK local.
const LOCAL_DEK_PREFIX = 'local:v1:';
const LOCAL_KEY_HEX_LENGTH = 64; // 32 bytes

function assertKmsConfig() {
  if (
    !process.env.GCP_PROJECT_ID ||
    !process.env.KMS_LOCATION ||
    !process.env.KMS_KEY_RING ||
    !process.env.KMS_CRYPTO_KEY
  ) {
    throw new Error(
      'Configuración de Cloud KMS incompleta (GCP_PROJECT_ID, KMS_LOCATION, KMS_KEY_RING, KMS_CRYPTO_KEY).'
    );
  }
}

function getLocalKek() {
  const raw = (process.env.LOCAL_MASTER_KEY || '').trim();

  if (raw.length !== LOCAL_KEY_HEX_LENGTH || !/^[0-9a-fA-F]+$/.test(raw)) {
    throw new Error(
      'LOCAL_MASTER_KEY inválida: se requieren exactamente 64 caracteres hexadecimales (32 bytes).'
    );
  }

  return Buffer.from(raw, 'hex');
}

/**
 * Envuelve la DEK con la KEK local usando AES-256-GCM.
 * Formato: `local:v1:` + base64(iv[12] || auth_tag[16] || wrapped_dek[32]).
 */
function wrapDekLocal(dek) {
  const kek = getLocalKek();

  try {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', kek, iv);
    const wrapped = Buffer.concat([cipher.update(dek), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return (
      LOCAL_DEK_PREFIX +
      Buffer.concat([iv, authTag, wrapped]).toString('base64')
    );
  } finally {
    kek.fill(0);
  }
}

function unwrapDekLocal(encryptedDek) {
  const kek = getLocalKek();

  try {
    const payload = Buffer.from(
      encryptedDek.slice(LOCAL_DEK_PREFIX.length),
      'base64'
    );

    if (payload.length <= 28) {
      throw new Error('Criptograma local inválido.');
    }

    const iv = payload.subarray(0, 12);
    const authTag = payload.subarray(12, 28);
    const wrapped = payload.subarray(28);

    const decipher = crypto.createDecipheriv('aes-256-gcm', kek, iv);
    decipher.setAuthTag(authTag);

    return Buffer.concat([decipher.update(wrapped), decipher.final()]);
  } finally {
    kek.fill(0);
  }
}

async function wrapDek(dek) {
  if (kekProvider === 'local') {
    return wrapDekLocal(dek);
  }

  if (kekProvider !== 'kms') {
    throw new Error(
      `KEK_PROVIDER inválido: "${kekProvider}". Valores permitidos: kms, local.`
    );
  }

  assertKmsConfig();

  const [response] = await kmsClient.encrypt({
    name: kmsKeyName,
    plaintext: dek,
  });

  return Buffer.from(response.ciphertext).toString('base64');
}

async function unwrapDek(encryptedDek) {
  // El prefijo permite descifrar documentos antiguos aunque el proveedor
  // configurado haya cambiado (por ejemplo, de KMS a KEK local).
  if (encryptedDek.startsWith(LOCAL_DEK_PREFIX)) {
    return unwrapDekLocal(encryptedDek);
  }

  assertKmsConfig();

  const [response] = await kmsClient.decrypt({
    name: kmsKeyName,
    ciphertext: Buffer.from(encryptedDek, 'base64'),
  });

  return Buffer.from(response.plaintext);
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

// Genera un Service Token de alta entropía. Solo se devuelve una vez;
// en Firestore se persiste exclusivamente su hash SHA-256.
export function generateServiceToken() {
  const token = crypto.randomBytes(32).toString('hex');
  return { token, hash: sha256Hex(token) };
}

/**
 * Cifrado envolvente (Envelope Encryption):
 *  1. Genera una DEK efímera de 32 bytes y un IV de 12 bytes en RAM.
 *  2. Cifra el valor con AES-256-GCM.
 *  3. Envuelve la DEK con la KEK configurada:
 *       - Cloud KMS (`kmsClient.encrypt`), por defecto.
 *       - KEK local AES-256-GCM (`LOCAL_MASTER_KEY`), fallback sin billing.
 *  4. Purga la DEK de la RAM en el bloque finally.
 */
export async function encryptSecret(plainText) {
  const dek = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);

  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
    const ciphertext = Buffer.concat([
      cipher.update(String(plainText), 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();

    const encryptedDek = await wrapDek(dek);

    return {
      ciphertext: ciphertext.toString('base64'),
      iv: iv.toString('base64'),
      auth_tag: authTag.toString('base64'),
      encrypted_dek: encryptedDek,
    };
  } finally {
    dek.fill(0);
  }
}

/**
 * Descifrado envolvente:
 *  1. Desempaqueta la DEK con la KEK correspondiente (KMS o local).
 *  2. Descifra con AES-256-GCM verificando el auth_tag (integridad).
 *  3. Purga la DEK de la RAM en el bloque finally.
 */
export async function decryptSecret({ ciphertext, iv, auth_tag, encrypted_dek }) {
  if (!ciphertext || !iv || !auth_tag || !encrypted_dek) {
    throw new Error('Criptograma incompleto: faltan campos obligatorios.');
  }

  const dek = await unwrapDek(encrypted_dek);

  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      dek,
      Buffer.from(iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(auth_tag, 'base64'));

    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64')),
      decipher.final(),
    ]);

    return plaintext.toString('utf8');
  } finally {
    dek.fill(0);
  }
}
