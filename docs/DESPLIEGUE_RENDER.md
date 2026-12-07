# Despliegue en Render (sin Cloud Run ni Cloud KMS)

Esta guía es la alternativa **gratuita** a `docs/DESPLIEGUE_GCP.md` para cuando el
proyecto de GCP no tiene facturación habilitada. Sustituye:

| Pieza original | Sustituto en esta guía |
|---|---|
| Cloud Build | Build de Docker de Render |
| Cloud Run | Web Service (Docker) de Render, plan Free |
| Cloud KMS | KEK local AES-256-GCM (`LOCAL_MASTER_KEY`) |
| Service Account JSON | `FIREBASE_TOKEN` + impersonación de service account |
| ADC de `gcloud` | Refresh token de Firebase CLI |

> **Importante:** el modo `KEK_PROVIDER=local` **no cumple** el requisito de usar
> Cloud KMS. Es un *fallback* funcional para la demo/entrega sin tarjeta. En
> cuanto haya facturación, cambia a `KEK_PROVIDER=kms` y aprovisiona KMS con
> `npm run setup:gcp -- <project-id>`.

---

## 1. Arquitectura del despliegue

```
Frontend (Firebase Hosting)
        │  HTTPS + JWT / X-Service-Token
        ▼
Render Web Service (Docker, free)
  Node 22 + Express
        │  Firestore API (service account impersonada)
        ▼
Cloud Firestore  ──  audit_logs (solo .add())
        │
        └─ Secretos cifrados con AES-256-GCM
             DEK envuelta con KEK local (LOCAL_MASTER_KEY)
```

- Las **reglas de Firestore siguen bloqueando todo** acceso directo de clientes
  (`firestore.rules`). El backend las omite porque usa una **service account**
  impersonada, igual que haría el Admin SDK.
- El **`FIREBASE_TOKEN`** solo se usa para obtener un access token y luego
  impersonar `secrets-backend@<project>.iam.gserviceaccount.com`.
- La **KEK local** vive en una variable de entorno de Render. Si la cambias,
  los secretos ya guardados **no se podrán descifrar**.

---

## 2. Aprovisionamiento que ya está hecho

En el proyecto `sistema-de-gestion-de-secretos` ya se creó:

- Firestore `(default)` en `us-central1`, modo Native.
- Reglas `firestore.rules` publicadas (deny-all para clientes).
- Service account `secrets-backend@sistema-de-gestion-de-secretos.iam.gserviceaccount.com`.
- Rol `roles/datastore.user` para esa service account.
- Rol `roles/iam.serviceAccountTokenCreator` para `aferreira.17@est.ucab.edu.ve`
  **sobre esa service account** (permiso mínimo; no se concede a nivel de proyecto).
- APIs `iam.googleapis.com` e `iamcredentials.googleapis.com` habilitadas.
- Seed ejecutado: 3 usuarios y `proj_pagos_core`.

Si necesitas reproducirlo desde cero:

```bash
export PATH="$HOME/google-cloud-sdk/bin:$PATH"
P=sistema-de-gestion-de-secretos
SA=secrets-backend@$P.iam.gserviceaccount.com

gcloud services enable iam.googleapis.com iamcredentials.googleapis.com --project="$P"

gcloud iam service-accounts create secrets-backend \
  --display-name="Secrets Manager Backend" --project="$P"

# La service account tarda unos segundos en ser visible para IAM.
sleep 10

gcloud projects add-iam-policy-binding "$P" \
  --member="serviceAccount:$SA" --role="roles/datastore.user"

# Permiso mínimo: impersonar SOLO esta service account.
gcloud iam service-accounts add-iam-policy-binding "$SA" \
  --member="user:aferreira.17@est.ucab.edu.ve" \
  --role="roles/iam.serviceAccountTokenCreator" \
  --project="$P"

npm run seed
```

> Si vuelves a ejecutar `npm run seed` es idempotente: actualiza usuarios y
> miembros sin duplicar documentos.

---

## 3. Variables de entorno

Genera los secretos localmente:

```bash
# KEK local: 32 bytes en hexadecimal (64 caracteres)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# JWT_SECRET: 48 bytes en hexadecimal
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

# FIREBASE_TOKEN (refresh token de Firebase CLI)
npx firebase-tools login:ci
```

En Render → tu servicio → **Environment** define:

| Variable | Valor | Secreto |
|---|---|---|
| `GCP_PROJECT_ID` | `sistema-de-gestion-de-secretos` | No |
| `GCP_SERVICE_ACCOUNT` | `secrets-backend@sistema-de-gestion-de-secretos.iam.gserviceaccount.com` | No |
| `KEK_PROVIDER` | `local` | No |
| `LOCAL_MASTER_KEY` | 64 caracteres hex del paso anterior | **Sí** |
| `JWT_SECRET` | cadena larga aleatoria | **Sí** |
| `FIREBASE_TOKEN` | token `1//...` de `login:ci` | **Sí** |
| `CORS_ORIGIN` | dominio del frontend, p. ej. `https://tu-app.web.app` | No |
| `JWT_EXPIRES_IN` | `2h` (opcional) | No |
| `AUDIT_TIMEOUT_MS` | `3000` (opcional) | No |

**No definas `PORT` en Render.** Render inyecta su propio `PORT` y enruta el
tráfico a ese puerto. `server.js` escucha en `0.0.0.0` y usa `process.env.PORT`
con fallback a `8080` para local.

---

## 4. Subir el código a GitHub

El repositorio ya existe y el commit está hecho. Solo falta el `push`:

```bash
cd /home/aledance/Documents/UcabSecretsManagerBackend

# Cargar la llave SSH (pide la passphrase una vez)
eval "$(ssh-agent -s)"
ssh-add ~/.ssh/id_ed25519

git push origin main
```

Si aparece `Permission denied (publickey)`, registra la llave pública en
**GitHub → Settings → SSH and GPG keys**:

```bash
cat ~/.ssh/id_ed25519.pub
```

Alternativa con HTTPS + Personal Access Token:

```bash
git remote set-url origin https://github.com/aledance/UcabSecretsManagerBackend.git
git push origin main
```

Cuando pida contraseña, usa un **PAT** con permiso `Contents: Read and write`
(no la contraseña de GitHub).

---

## 5. Despliegue

### Opción A — Blueprint (`render.yaml`)

El repositorio incluye `render.yaml`. En Render:

1. **New +** → **Blueprint**.
2. Conecta el repositorio `UcabSecretsManagerBackend`.
3. Render detecta `render.yaml` y crea el servicio `secrets-manager-api`.
4. Rellena las variables marcadas con `sync: false` (`JWT_SECRET`,
   `LOCAL_MASTER_KEY`, `FIREBASE_TOKEN`, `CORS_ORIGIN`).
5. **Apply**.

### Opción B — Manual

1. **New +** → **Web Service**.
2. Conecta el repositorio.
3. Configura:
   - **Name:** `secrets-manager-api`
   - **Runtime:** Docker
   - **Instance Type:** Free
   - **Health Check Path:** `/api/health`
4. Agrega las variables de la tabla anterior.
5. **Create Web Service**.

Render construye con el `Dockerfile` (Node 22 Alpine, `npm ci --omit=dev`) y
publica una URL tipo:

```
https://secrets-manager-api.onrender.com
```

Cada `git push` a `main` vuelve a desplegar automáticamente (`autoDeploy: true`).

---

## 6. Verificación

```bash
BASE=https://secrets-manager-api.onrender.com

curl -s $BASE/api/health
# {"ok":true,"service":"secrets-manager-api"}

# Login
curl -s -X POST $BASE/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@ucab.edu.ve","password":"Admin123!"}'
```

Guarda el `token` y prueba el flujo completo:

```bash
TOKEN=...

# Crear
curl -s -X POST $BASE/api/projects/proj_pagos_core/secrets \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"environment":"dev","key_name":"DEMO_KEY","value":"hola-mundo"}'

# Revelar (usa el secret_id devuelto)
curl -s -X POST $BASE/api/projects/proj_pagos_core/secrets/<SECRET_ID>/reveal \
  -H "Authorization: Bearer $TOKEN"
```

En los logs de Render debe aparecer:

```
Servidor Secrets Manager corriendo en http://0.0.0.0:<PORT> (auth=firebase-token+impersonation, kek=local)
```

---

## 7. Limitaciones del plan Free

- El servicio **se duerme** tras ~15 minutos sin tráfico. La primera petición
  después de dormir tarda ~30–60 s (cold start).
- No hay shell interactivo ni trabajos en segundo plano.
- El disco es efímero: no guardes archivos; todo el estado vive en Firestore.
- Hay un límite mensual de horas de instancia. Para la demo es suficiente.
- La **política TTL nativa de Firestore requiere billing**. Sin ella, la API
  sigue aplicando la expiración (responde `410 Gone` al revelar/rotar un secreto
  vencido), pero los documentos no se eliminan automáticamente. Al activar
  billing, `npm run setup:gcp` configura el TTL sobre `secrets.ttl_timestamp`.

---

## 8. Seguridad y operación

1. **Rota el `FIREBASE_TOKEN`** que se compartió por chat:
   ```bash
   npx firebase-tools logout
   npx firebase-tools login:ci
   ```
   Actualiza la variable en Render y redespliega.
2. **No cambies `LOCAL_MASTER_KEY`** después de guardar secretos. Si necesitas
   rotarla, primero descifra y vuelve a cifrar con la nueva clave.
3. **Nunca subas `.env`** al repositorio. Ya está en `.gitignore` y
   `.dockerignore`.
4. El token JWT y los secretos **no deben persistirse en el navegador**
   (Zero Local Storage); el frontend debe mantenerlos solo en memoria.
5. Cuando el proyecto tenga facturación:
   - ejecuta `npm run setup:gcp -- sistema-de-gestion-de-secretos`;
   - cambia `KEK_PROVIDER=kms`;
   - elimina `LOCAL_MASTER_KEY` de Render;
   - otorga `roles/cloudkms.cryptoKeyEncrypterDecrypter` a `secrets-backend`;
   - vuelve a desplegar.

---

## 9. Diferencias con la guía original de 3 fases

| Guía original | Este repositorio |
|---|---|
| `require(...)` / CommonJS | ESM (`"type": "module"`, `import`) |
| `CMD ["node", "src/app.js"]` | `CMD ["node", "server.js"]` (Express se levanta en `server.js`) |
| `PORT=3000` fijo | Render inyecta `PORT`; el código usa `0.0.0.0` |
| `firebase-admin` + `FIREBASE_TOKEN` | `@google-cloud/firestore` + `GoogleAuth`/`Impersonated` (el Admin SDK no acepta refresh tokens para Firestore) |
| `admin.initializeApp({ projectId })` sin credencial | Requiere credencial explícita o ADC; aquí se usa impersonación |
| Reglas de Firestore abiertas | Deny-all; el backend las omite con service account |
| Cloud KMS obligatorio | `KEK_PROVIDER=local` como fallback documentado |

Con esto, el backend queda desplegado y funcional sin tarjeta, manteniendo el
diseño de cifrado envolvente y la auditoría síncrona.
