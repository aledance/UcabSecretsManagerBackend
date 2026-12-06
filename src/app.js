import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import apiRoutes from './routes/api.routes.js';
import { ApiError } from './utils/http.js';

const app = express();
app.disable('x-powered-by');

// Acepta orígenes con o sin esquema en CORS_ORIGIN:
//   localhost:5173                 -> http://localhost:5173
//   dominio-final-firebase.web.app -> https://dominio-final-firebase.web.app
function normalizeOrigin(origin) {
  if (/^https?:\/\//i.test(origin)) return origin;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return `http://${origin}`;
  return `https://${origin}`;
}

const configuredOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)
  .map(normalizeOrigin);

app.use(
  cors({
    origin: configuredOrigins.length ? configuredOrigins : true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Service-Token'],
  })
);

app.use(express.json({ limit: '100kb' }));

app.use('/api', apiRoutes);

// 404 uniforme
app.use((req, res) => {
  res.status(404).json({ error: 'Recurso no encontrado' });
});

// Manejo uniforme de errores: { "error": "..." }
app.use((err, req, res, next) => {
  const status =
    err instanceof ApiError
      ? err.status
      : err.status || (err.type === 'entity.parse.failed' ? 400 : 500);

  if (status >= 500) {
    console.error('[error]', err.message);
  }

  const message =
    status >= 500 ? 'Error interno del servidor' : err.message || 'Solicitud inválida';

  res.status(status).json({ error: message });
});

export default app;
