import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import apiRoutes from './routes/api.routes.js';

const app = express();

app.use(
  cors({
    origin: process.env.CORS_ORIGIN?.split(',').map((o) => o.trim()) ?? true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Service-Token'],
  })
);

app.use(express.json());

app.use('/api', apiRoutes);

export default app;
