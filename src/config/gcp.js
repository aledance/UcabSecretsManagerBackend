import { Firestore } from '@google-cloud/firestore';
import { KeyManagementServiceClient } from '@google-cloud/kms';

const firestore = new Firestore({
  projectId: process.env.GCP_PROJECT_ID,
});

const kmsClient = new KeyManagementServiceClient({
  projectId: process.env.GCP_PROJECT_ID,
  location: process.env.KMS_LOCATION,
});

// Ruta completa de la KEK en Cloud KMS.
// Ejemplo: projects/<id>/locations/us-central1/keyRings/secrets-keyring/cryptoKeys/secrets-master-kek
const kmsKeyName = [
  'projects',
  process.env.GCP_PROJECT_ID,
  'locations',
  process.env.KMS_LOCATION,
  'keyRings',
  process.env.KMS_KEY_RING,
  'cryptoKeys',
  process.env.KMS_CRYPTO_KEY,
].join('/');

export { firestore, kmsClient, kmsKeyName };
