import crypto from 'node:crypto';
import { kmsClient, kmsKeyName } from '../config/gcp.js';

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
 *  3. Envuelve la DEK con la KEK de Cloud KMS (kmsClient.encrypt).
 *  4. Purga la DEK de la RAM en el bloque finally.
 */
export async function encryptSecret(plainText) {
  assertKmsConfig();

  const dek = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);

  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
    const ciphertext = Buffer.concat([
      cipher.update(String(plainText), 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();

    const [response] = await kmsClient.encrypt({
      name: kmsKeyName,
      plaintext: dek,
    });

    return {
      ciphertext: ciphertext.toString('base64'),
      iv: iv.toString('base64'),
      auth_tag: authTag.toString('base64'),
      encrypted_dek: Buffer.from(response.ciphertext).toString('base64'),
    };
  } finally {
    dek.fill(0);
  }
}

/**
 * Descifrado envolvente:
 *  1. Pide a Cloud KMS que desempaquete la DEK.
 *  2. Descifra con AES-256-GCM verificando el auth_tag (integridad).
 *  3. Purga la DEK de la RAM en el bloque finally.
 */
export async function decryptSecret({ ciphertext, iv, auth_tag, encrypted_dek }) {
  assertKmsConfig();

  if (!ciphertext || !iv || !auth_tag || !encrypted_dek) {
    throw new Error('Criptograma incompleto: faltan campos obligatorios.');
  }

  const [response] = await kmsClient.decrypt({
    name: kmsKeyName,
    ciphertext: Buffer.from(encrypted_dek, 'base64'),
  });

  const dek = Buffer.from(response.plaintext);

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
