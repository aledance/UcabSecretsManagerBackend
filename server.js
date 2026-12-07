import app from './src/app.js';

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '0.0.0.0';

const kekProvider = (process.env.KEK_PROVIDER || 'kms').toLowerCase();
const authMode = process.env.FIREBASE_TOKEN
  ? process.env.GCP_SERVICE_ACCOUNT
    ? 'firebase-token+impersonation'
    : 'firebase-token'
  : 'adc';

app.listen(PORT, HOST, () => {
  console.log(
    `Servidor Secrets Manager corriendo en http://${HOST}:${PORT} ` +
      `(auth=${authMode}, kek=${kekProvider})`
  );
});
