import { Firestore } from '@google-cloud/firestore';
import {
  GoogleAuth,
  Impersonated,
  UserRefreshClient,
} from 'google-auth-library';
import { KeyManagementServiceClient } from '@google-cloud/kms';

const projectId = process.env.GCP_PROJECT_ID;

// Credenciales del cliente OAuth público de Firebase CLI.
// Se usan únicamente para canjear un FIREBASE_TOKEN (refresh token de
// `firebase login:ci`) por access tokens de Google Cloud.
// No son secretos: son las credenciales públicas de firebase-tools.
const FIREBASE_CLI_CLIENT_ID =
  process.env.FIREBASE_CLIENT_ID ||
  '563584335869-fgrhgmd47bqnekij5i8b5pr03ho849e6.apps.googleusercontent.com';
const FIREBASE_CLI_CLIENT_SECRET =
  process.env.FIREBASE_CLIENT_SECRET || 'j9iVZfS8kkCEFUPaAeJV0sAi';

function createAuth() {
  const firebaseToken = process.env.FIREBASE_TOKEN?.trim();
  if (!firebaseToken) return null;

  const refreshClient = new UserRefreshClient({
    clientId: FIREBASE_CLI_CLIENT_ID,
    clientSecret: FIREBASE_CLI_CLIENT_SECRET,
    refreshToken: firebaseToken,
  });

  // Las reglas de Firestore se aplican a los tokens de usuario. Para saltarlas
  // (como hace el Admin SDK) el backend debe usar una service account. Si se
  // define GCP_SERVICE_ACCOUNT, se impersona usando el refresh token como
  // fuente; no hace falta crear llaves de service account.
  const targetServiceAccount = process.env.GCP_SERVICE_ACCOUNT?.trim();

  if (targetServiceAccount) {
    const impersonated = new Impersonated({
      sourceClient: refreshClient,
      targetPrincipal: targetServiceAccount,
      targetScopes: ['https://www.googleapis.com/auth/cloud-platform'],
      quotaProjectId: projectId,
      lifetime: 3600,
    });

    return new GoogleAuth({ authClient: impersonated, projectId });
  }

  return new GoogleAuth({ authClient: refreshClient, projectId });
}

/**
 * Construye el cliente de Firestore.
 *
 * Modos de autenticación (en orden de prioridad):
 *  1. FIREBASE_TOKEN + GCP_SERVICE_ACCOUNT: canjea el refresh token de Firebase
 *     CLI y luego impersona una service account. Es el modo recomendado para
 *     Render: omite las reglas de Firestore y no requiere llaves JSON.
 *  2. FIREBASE_TOKEN: usa directamente el refresh token (sujeto a las reglas
 *     de Firestore; solo válido si las reglas lo permiten).
 *  3. Application Default Credentials (ADC): `gcloud auth application-default
 *     login` en local, o la service account del runtime en Cloud Run.
 *
 * Se usa `@google-cloud/firestore` (no `firebase-admin`) porque el Admin SDK
 * solo admite credenciales de service account o ADC para Firestore, no
 * refresh tokens de usuario.
 */
function createFirestore() {
  const auth = createAuth();
  return auth ? new Firestore({ projectId, auth }) : new Firestore({ projectId });
}

export const authMode = process.env.FIREBASE_TOKEN
  ? process.env.GCP_SERVICE_ACCOUNT
    ? 'firebase-token+impersonation'
    : 'firebase-token'
  : 'adc';

export const firestore = createFirestore();

export const kmsClient = new KeyManagementServiceClient({
  projectId,
  location: process.env.KMS_LOCATION,
});

// Ruta completa de la KEK en Cloud KMS.
// Ejemplo: projects/<id>/locations/us-central1/keyRings/secrets-keyring/cryptoKeys/secrets-master-kek
export const kmsKeyName = [
  'projects',
  projectId,
  'locations',
  process.env.KMS_LOCATION,
  'keyRings',
  process.env.KMS_KEY_RING,
  'cryptoKeys',
  process.env.KMS_CRYPTO_KEY,
].join('/');

// Proveedor de la KEK: `kms` (por defecto) o `local` (fallback sin billing).
export const kekProvider = (process.env.KEK_PROVIDER || 'kms').toLowerCase();
