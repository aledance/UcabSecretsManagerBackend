# Cloud Secrets Manager — API Backend

API REST para el **Sistema de Gestión de Secretos — UCAB**.
Node.js 22 + Express, stateless, Cloud Firestore, Google Cloud KMS y JWT/Service Tokens.
Se puede desplegar en **Cloud Run** (con billing) o en **Render** (plan Free, sin billing)
usando una KEK local como *fallback*.

## Documentación

- [`docs/ANALISIS_DIAGRAMAS.md`](docs/ANALISIS_DIAGRAMAS.md) — análisis descriptivo de los diagramas
  (actores/RBAC, C4 Niveles 1–3, secuencias, modelo de datos, trazabilidad RF → código).
- [`docs/FLUJOS_BACKEND.md`](docs/FLUJOS_BACKEND.md) — flujo paso a paso de cada endpoint con
  diagramas de secuencia Mermaid.
- [`docs/DESPLIEGUE_GCP.md`](docs/DESPLIEGUE_GCP.md) — aprovisionamiento en GCP (proyecto, APIs,
  KMS, Firestore, IAM), seed y despliegue en Cloud Run.
- [`docs/DESPLIEGUE_RENDER.md`](docs/DESPLIEGUE_RENDER.md) — despliegue gratuito en Render,
  autenticación con `FIREBASE_TOKEN` + service account y KEK local.

## Requisitos

- Node.js 20+ (el Dockerfile usa `node:22-alpine`).
- Proyecto de GCP con **Cloud Firestore** (Native Mode).
- **Cloud KMS** (recomendado) o una **KEK local** (`KEK_PROVIDER=local`).
- Credenciales: Application Default Credentials (`gcloud auth application-default login`)
  **o** un `FIREBASE_TOKEN` de Firebase CLI con una service account a impersonar.

## Configuración

```bash
cp .env.example .env
# editar .env con GCP_PROJECT_ID, JWT_SECRET y el modo de autenticación/KEK
npm install
```

### Autenticación de Firestore

| Modo | Variables | Uso |
|---|---|---|
| ADC | — | Local con `gcloud auth application-default login`, o Cloud Run con su service account |
| Firebase CLI | `FIREBASE_TOKEN` + `GCP_SERVICE_ACCOUNT` | Render u otros entornos sin ADC ni llaves JSON |
| Firebase CLI directo | `FIREBASE_TOKEN` | Solo si las reglas de Firestore lo permiten (no recomendado) |

Con `FIREBASE_TOKEN` + `GCP_SERVICE_ACCOUNT` el backend obtiene un access token y
**impersona** la service account. Así omite las reglas de Firestore, igual que el
Admin SDK, sin crear llaves de cuenta de servicio.

### Firestore

1. Crear la base en **Native Mode**.
2. Aplicar `firestore.rules`: bloquea **todo** acceso directo de clientes. El backend
   lo omite usando ADC o una service account impersonada.
3. Activar la política **TTL** sobre el grupo de colecciones `secrets` y el campo `ttl_timestamp`.

### Cifrado (KEK)

| `KEK_PROVIDER` | Requiere | Descripción |
|---|---|---|
| `kms` (defecto) | `KMS_*` + billing | Cifrado envolvente con Cloud KMS |
| `local` | `LOCAL_MASTER_KEY` (64 hex) | KEK local AES-256-GCM; fallback sin billing |

El campo `encrypted_dek` lleva el prefijo `local:v1:` cuando se usó la KEK local,
por lo que un mismo despliegue puede descifrar secretos de ambos proveedores.
Si cambias `LOCAL_MASTER_KEY`, los secretos existentes dejan de ser descifrables.

### IAM

**Cloud Run (service account de Compute Engine):**

- `roles/cloudkms.cryptoKeyEncrypterDecrypter`
- `roles/datastore.user`

**Render (service account impersonada, p. ej. `secrets-backend`):**

- `roles/datastore.user` sobre el proyecto.
- `roles/iam.serviceAccountTokenCreator` para el usuario dueño del `FIREBASE_TOKEN`.
- APIs `iam.googleapis.com` e `iamcredentials.googleapis.com` habilitadas.

## Datos iniciales (3 roles)

```bash
npm run seed
```

El seed usa el mismo modo de autenticación que la API (`FIREBASE_TOKEN` o ADC).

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

- Cifrado envolvente AES-256-GCM + Cloud KMS (o KEK local en modo sin billing);
  la DEK se purga de RAM con `fill(0)`.
- Nunca se persiste ni se loguea el valor en claro.
- RBAC por rol global + `projects.members`; Auditor no puede revelar.
- Service Tokens: 32 bytes aleatorios, solo se guarda el hash SHA-256, se muestran una vez.
- Auditoría **append-only** (`audit_logs`) escrita de forma síncrona antes de responder.
- TTL nativo de Firestore + verificación explícita (`410 Gone` si expira o se revoca).
- Reglas de Firestore deny-all: solo el backend (ADC o service account impersonada)
  puede leer/escribir.

## Despliegue en Render (gratis, sin Cloud Run/KMS)

Guía detallada: [`docs/DESPLIEGUE_RENDER.md`](docs/DESPLIEGUE_RENDER.md).
Resumen:

1. Aprovisionar Firestore, reglas, service account e IAM (sección anterior).
2. Ejecutar `npm run seed` con `FIREBASE_TOKEN` + `GCP_SERVICE_ACCOUNT`.
3. En Render: **New + → Web Service → Docker → plan Free**.
4. Variables: `GCP_PROJECT_ID`, `GCP_SERVICE_ACCOUNT`, `KEK_PROVIDER=local`,
   `LOCAL_MASTER_KEY`, `JWT_SECRET`, `FIREBASE_TOKEN`, `CORS_ORIGIN`.
5. Health check: `/api/health`. **No definas `PORT`**: Render lo inyecta.
6. La URL queda como `https://secrets-manager-api.onrender.com`.

También puedes usar el Blueprint incluido en `render.yaml`.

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
  --set-env-vars="JWT_SECRET=...,GCP_PROJECT_ID=...,KEK_PROVIDER=kms,KMS_LOCATION=us-central1,KMS_KEY_RING=secrets-keyring,KMS_CRYPTO_KEY=secrets-master-kek,CORS_ORIGIN=https://tu-frontend.web.app"
```
