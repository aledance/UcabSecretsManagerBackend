import { Firestore } from '@google-cloud/firestore';
import { KeyManagementServiceClient } from '@google-cloud/kms';

const firestore = new Firestore({
  projectId: process.env.GCP_PROJECT_ID,
});

const kmsClient = new KeyManagementServiceClient({
  projectId: process.env.GCP_PROJECT_ID,
  location: process.env.KMS_LOCATION,
});

export { firestore, kmsClient };
