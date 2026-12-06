# Cloud Secrets Manager — API Backend

API REST para el **Sistema de Gestión de Secretos — UCAB**.
Node.js 22 + Express, Cloud Run (stateless), Cloud Firestore, Google Cloud KMS y JWT/Service Tokens.

## Documentación

- [`docs/ANALISIS_DIAGRAMAS.md`](docs/ANALISIS_DIAGRAMAS.md) — análisis descriptivo de los diagramas
  (actores/RBAC, C4 Niveles 1–3, secuencias, modelo de datos, trazabilidad RF → código).
- [`docs/FLUJOS_BACKEND.md`](docs/FLUJOS_BACKEND.md) — flujo paso a paso de cada endpoint con
  diagramas de secuencia Mermaid.
- [`docs/DESPLIEGUE_GCP.md`](docs/DESPLIEGUE_GCP.md) — aprovisionamiento en GCP (proyecto, APIs,
  KMS, Firestore, IAM), seed y despliegue en Cloud Run.

## Requisitos

- Node.js 20+ (el Dockerfile usa `node:22-alpine`).
- Proyecto de GCP con: **Cloud KMS**, **Cloud Firestore** (Native Mode) y **Cloud Run**.
- Llave maestra en KMS (`secrets-keyring` / `secrets-master-kek`).
- Credenciales locales: `gcloud auth application-default login`.

## Configuración

```bash
cp .env.example .env
# editar .env con tu GCP_PROJECT_ID, JWT_SECRET y datos de KMS
npm install
```

### Firestore

1. Crear la base en **Native Mode** (misma región que KMS).
2. Aplicar `firestore.rules` (bloquea acceso directo de clientes; el Admin SDK omite reglas).
3. Activar la política **TTL** sobre el grupo de colecciones `secrets` y el campo `ttl_timestamp`.

### IAM (Cloud Run)

Asignar a la service account de Compute Engine:

- `roles/cloudkms.cryptoKeyEncrypterDecrypter`
- `roles/datastore.user`

## Datos iniciales (3 roles)

```bash
npm run seed
```

Usuarios de prueba:

| Email | Contraseña | Rol |
|---|---|---|
| `admin@ucab.edu.ve` | `Admin123!` | Administrador |
| `dev@ucab.edu.ve` | `Dev12345!` | Desarrollador |
| `auditor@ucab.edu.ve` | `Auditor123!` | Auditor |

Proyecto inicial: `proj_pagos_core` con entornos `dev`, `staging`, `prod`.

## Ejecutar

```bash
npm run dev     # node server.js
# GET http://localhost:8080/api/health
```

## Endpoints (15)

| Método | Endpoint | Roles |
|---|---|---|
| POST | `/api/auth/login` | Público |
| POST | `/api/auth/logout` | Admin, Dev, Auditor |
| GET | `/api/projects` | Admin, Dev, Auditor |
| POST | `/api/projects` | Administrador |
| PUT | `/api/projects/:projectId/members` | Administrador |
| POST | `/api/projects/:projectId/tokens` | Admin, Dev |
| DELETE | `/api/projects/:projectId/tokens/:tokenId` | Admin, Dev |
| GET | `/api/projects/:projectId/secrets?env=:env` | Admin, Dev, Auditor |
| POST | `/api/projects/:projectId/secrets` | Admin, Dev |
| PUT | `/api/projects/:projectId/secrets/:secretId` | Admin, Dev |
| POST | `/api/projects/:projectId/secrets/:secretId/reveal` | Admin, Dev, ServiceToken |
| GET | `/api/projects/:projectId/secrets/:secretId/versions` | Admin, Dev |
| POST | `/api/projects/:projectId/secrets/:secretId/rollback` | Admin, Dev |
| PATCH | `/api/projects/:projectId/secrets/:secretId/revoke` | Admin, Dev |
| GET | `/api/projects/:projectId/audit` | Admin, Auditor |

Errores uniformes: `{ "error": "Explicación clara del motivo" }`.

## Seguridad implementada

- Cifrado envolvente AES-256-GCM + Cloud KMS; DEK purgada de RAM con `fill(0)`.
- Nunca se persiste ni se loguea el valor en claro.
- RBAC por rol global + `projects.members`; Auditor no puede revelar.
- Service Tokens: 32 bytes aleatorios, solo se guarda el hash SHA-256, se muestran una vez.
- Auditoría **append-only** (`audit_logs`) escrita de forma síncrona antes de responder.
- TTL nativo de Firestore + verificación explícita (`410 Gone` si expira o se revoca).

## Despliegue en Cloud Run

La guía detallada está en [`docs/DESPLIEGUE_GCP.md`](docs/DESPLIEGUE_GCP.md).
Resumen una vez tengas `gcloud` autenticado y billing activo:

```bash
npm run setup:gcp -- <tu-project-id>   # APIs + KMS + Firestore + TTL + IAM
npm run seed                           # 3 usuarios + proyecto inicial
npm run deploy                         # Cloud Run
```

Despliegue manual equivalente:

```bash
gcloud run deploy secrets-manager-api \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --set-env-vars="JWT_SECRET=...,GCP_PROJECT_ID=...,KMS_LOCATION=us-central1,KMS_KEY_RING=secrets-keyring,KMS_CRYPTO_KEY=secrets-master-kek,CORS_ORIGIN=https://tu-frontend.web.app"
```
