# Guía de despliegue en Google Cloud Platform

> Pasos para llevar el backend **Cloud Native Secrets Manager** desde local hasta
> **Cloud Run** con **Cloud Firestore** + **Cloud KMS**.
>
> Corresponde al apartado **3. Aprovisionamiento en GCP (Paso a Paso)** de la guía del proyecto.
> Los pasos 1–4 se pueden automatizar con `npm run setup:gcp` (ver al final).
>
> **¿Sin facturación?** Cloud KMS y Cloud Run no se pueden habilitar sin billing.
> En ese caso usa la alternativa gratuita con Render + KEK local:
> [`DESPLIEGUE_RENDER.md`](DESPLIEGUE_RENDER.md). Firestore sí funciona sin billing.

---

## Requisitos previos

1. Una **cuenta de Google Cloud** con **facturación (billing) activa**.
   Sin billing no se pueden habilitar APIs ni desplegar en Cloud Run.
2. **Google Cloud CLI (`gcloud`)** instalado:
   - Linux/macOS: <https://cloud.google.com/sdk/docs/install>
   - Windows: instalador oficial del mismo enlace.
3. Autenticación:
   ```bash
   gcloud auth login
   ```
4. El archivo `.env` del proyecto con tus valores (ya existe una plantilla en `.env`);
   **actualiza `GCP_PROJECT_ID`** con el ID real.

---

## Paso 1 — Crear el proyecto y habilitar las 4 APIs

### Consola
1. Entra a <https://console.cloud.google.com/>.
2. Crea un proyecto nuevo, por ejemplo **`ucab-secrets-manager`**.
   - El **Project ID** debe ser único globalmente; si está ocupado, GCP te sugerirá uno
     (p. ej. `ucab-secrets-manager-123456`). **Anótalo** y ponlo en `.env`.
3. En **APIs y servicios → Biblioteca**, habilita:
   - Cloud Key Management Service (KMS) API
   - Cloud Firestore API
   - Cloud Run Admin API
   - Cloud Build API

### CLI (equivalente)
```bash
export PROJECT_ID="ucab-secrets-manager"   # tu Project ID real
gcloud config set project "$PROJECT_ID"
gcloud services enable \
  cloudkms.googleapis.com \
  firestore.googleapis.com \
  run.googleapis.com \
  cloudbuild.googleapis.com
```

---

## Paso 2 — Crear la Llave Maestra (KEK) en Cloud KMS

### Consola
1. **Seguridad → Administración de claves (KMS)**.
2. **Crear llavero (Key Ring)**:
   - Nombre: `secrets-keyring`
   - Ubicación: `us-central1`
3. Dentro del llavero, **Crear clave**:
   - Nombre: `secrets-master-kek`
   - Nivel de protección: **Software**
   - Propósito: **Cifrado/descifrado simétrico**

### CLI
```bash
gcloud kms keyrings create secrets-keyring --location=us-central1
gcloud kms keys create secrets-master-kek \
  --location=us-central1 \
  --keyring=secrets-keyring \
  --purpose=encryption \
  --protection-level=software
```

> La KEK nunca sale de KMS. El backend solo la usa para **envolver/desenvolver la DEK**.

---

## Paso 3 — Cloud Firestore (Native) + TTL + Reglas

### 3.1 Crear la base
Consola: **Firestore → Crear base de datos → Modo nativo → `us-central1`**.

CLI:
```bash
gcloud firestore databases create --location=us-central1 --type=firestore-native
```

### 3.2 Activar TTL (obligatorio para RF-06)
Consola: **Firestore → Tiempo de vida (TTL) → Crear política**
- Grupo de colecciones: `secrets`
- Campo: `ttl_timestamp` (exacto)

CLI:
```bash
gcloud firestore fields ttls update ttl_timestamp \
  --collection-group=secrets --enable-ttl --database="(default)"
```

> Sin esto, Firestore guarda la fecha pero **no borra** los documentos vencidos.

### 3.3 Aplicar reglas de seguridad (inmutabilidad desde clientes)
Consola: **Firestore → Reglas** → pega el contenido de [`firestore.rules`](../firestore.rules) → **Publicar**.

Con Firebase CLI (si prefieres):
```bash
firebase deploy --only firestore:rules
```

> Las reglas bloquean **todo** acceso directo de clientes. La API usa el Admin SDK
> (credenciales de la service account), que las omite, así que todo pasa por la API.

---

## Paso 4 — Autenticación local y permisos IAM

### 4.1 Local (sin descargar llaves JSON)
```bash
gcloud auth application-default login
```
Las librerías `@google-cloud/firestore` y `@google-cloud/kms` detectan estas
credenciales automáticamente.

### 4.2 Producción (Cloud Run)
Asigna a la service account por defecto de Compute Engine
(`<PROJECT_NUMBER>-compute@developer.gserviceaccount.com`):

| Rol | ID |
|---|---|
| Cifrador/Descifrador de CryptoKey de Cloud KMS | `roles/cloudkms.cryptoKeyEncrypterDecrypter` |
| Usuario de Cloud Datastore (lectura/escritura Firestore) | `roles/datastore.user` |

CLI:
```bash
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${SA}" \
  --role="roles/cloudkms.cryptoKeyEncrypterDecrypter"

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${SA}" \
  --role="roles/datastore.user"
```

---

## Paso 5 — Variables de entorno

El backend lee `.env` localmente y variables de entorno en Cloud Run.
Verifica que `.env` tenga:

```dotenv
PORT=8080
JWT_SECRET=<frase larga y aleatoria>
JWT_EXPIRES_IN=2h
AUDIT_TIMEOUT_MS=3000
GCP_PROJECT_ID=<tu-project-id>
KMS_LOCATION=us-central1
KMS_KEY_RING=secrets-keyring
KMS_CRYPTO_KEY=secrets-master-kek
CORS_ORIGIN=http://localhost:5173,https://<tu-frontend>.web.app
```

---

## Paso 6 — Crear los datos iniciales (cuentas + proyecto)

Con Firestore ya creado y las credenciales locales configuradas:

```bash
npm run seed
```

Esto crea (de forma **idempotente**):

| Email | Contraseña | Rol |
|---|---|---|
| `admin@ucab.edu.ve` | `Admin123!` | Administrador |
| `dev@ucab.edu.ve` | `Dev12345!` | Desarrollador |
| `auditor@ucab.edu.ve` | `Auditor123!` | Auditor |

Y el proyecto `proj_pagos_core` con entornos `dev`, `staging`, `prod`.

> Cambia estas contraseñas antes de una entrega real.

---

## Paso 7 — Desplegar la API en Cloud Run

```bash
npm run deploy
```
o directamente:
```bash
./scripts/deploy.sh
```

El script:
1. Lee `.env`.
2. Ejecuta `gcloud run deploy secrets-manager-api --source . --region us-central1 --allow-unauthenticated`.
3. Inyecta las variables de entorno (con delimitador `^@^` para que `CORS_ORIGIN` acepte comas).
4. Imprime la URL final y el endpoint de salud.

Verificación:
```bash
curl https://<URL>/api/health
# {"ok":true,"service":"secrets-manager-api"}
```

---

## Paso 8 — Frontend en Firebase Hosting (equipo de frontend)

- Desplegar la SPA (Vue 3 + Vite) en **Firebase Hosting**.
- Agregar el dominio `https://<proyecto>.web.app` a `CORS_ORIGIN` y **volver a desplegar** la API.
- El frontend debe guardar el JWT y los secretos **solo en memoria** (Zero Local Storage)
  y limpiar el portapapeles tras copiar un secreto.

---

## Atajo: automatizar pasos 1–4

```bash
chmod +x scripts/setup-gcp.sh scripts/deploy.sh
npm run setup:gcp -- <PROJECT_ID>
```

El script habilita APIs, crea el Key Ring/KEK, la base Firestore, el TTL y otorga los roles IAM.
Es **idempotente** (si algo ya existe, lo informa y continúa).

---

## Solución de problemas

| Síntoma | Causa probable | Solución |
|---|---|---|
| `403 The caller does not have permission` al cifrar | Falta rol KMS a la SA | Ejecuta el Paso 4.2 |
| `PERMISSION_DENIED` al leer Firestore | Falta `roles/datastore.user` | Ejecuta el Paso 4.2 |
| `KMS config incompleta` | Faltan variables en `.env` | Revisa Paso 5 |
| El TTL no borra documentos | Política TTL no creada | Paso 3.2 |
| `gcloud: command not found` | CLI no instalado | Instala gcloud y `gcloud auth login` |
| `billing` deshabilitado | Cuenta sin facturación | Activa billing en el proyecto |

---

## Limpieza (evitar costos)

Cuando termines la defensa, puedes borrar el servicio o el proyecto:

```bash
gcloud run services delete secrets-manager-api --region us-central1
# o todo el proyecto:
gcloud projects delete "$PROJECT_ID"
```

> KMS y Firestore en modo free tier suelen costar poco, pero Cloud Run/KMS pueden
> generar cargos mínimos. Revisa **Facturación → Presupuestos y alertas**.
