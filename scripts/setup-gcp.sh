#!/usr/bin/env bash
#
# Aprovisiona en Google Cloud lo necesario para el backend:
#   - Habilita las 4 APIs (Paso 1 de la guía)
#   - Crea el Key Ring + la KEK en Cloud KMS (Paso 2)
#   - Crea la base Firestore (Native) + política TTL (Paso 3)
#   - Otorga los roles IAM a la service account de Cloud Run (Paso 4)
#
# Requisitos:
#   - gcloud instalado y autenticado:  gcloud auth login
#   - Un proyecto de GCP con facturación (billing) activa.
#
# Uso:
#   ./scripts/setup-gcp.sh [PROJECT_ID]
#   (si no se pasa, toma GCP_PROJECT_ID del archivo .env)
#
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# Carga .env si existe (sin exportar comentarios).
if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

PROJECT_ID="${1:-${GCP_PROJECT_ID:-}}"
LOCATION="${KMS_LOCATION:-us-central1}"
KEY_RING="${KMS_KEY_RING:-secrets-keyring}"
CRYPTO_KEY="${KMS_CRYPTO_KEY:-secrets-master-kek}"

if [[ -z "${PROJECT_ID}" ]]; then
  echo "❌ Falta el Project ID. Pásalo como argumento o define GCP_PROJECT_ID en .env"
  echo "   Ejemplo: ./scripts/setup-gcp.sh mi-proyecto-123456"
  exit 1
fi

if ! command -v gcloud >/dev/null 2>&1; then
  echo "❌ gcloud no está instalado."
  echo "   Instálalo desde: https://cloud.google.com/sdk/docs/install"
  echo "   Luego ejecuta: gcloud auth login"
  exit 1
fi

echo "➡️  Proyecto: ${PROJECT_ID}"
echo "➡️  Región:   ${LOCATION}"

gcloud config set project "${PROJECT_ID}" >/dev/null

# ── Paso 1: habilitar APIs ─────────────────────────────────────────────
echo "\n[1/4] Habilitando APIs (KMS, Firestore, Cloud Run, Cloud Build)..."
gcloud services enable \
  cloudkms.googleapis.com \
  firestore.googleapis.com \
  run.googleapis.com \
  cloudbuild.googleapis.com

# ── Paso 2: KMS Key Ring + KEK ─────────────────────────────────────────
echo "\n[2/4] Creando Key Ring y KEK en Cloud KMS..."
if gcloud kms keyrings describe "${KEY_RING}" --location="${LOCATION}" >/dev/null 2>&1; then
  echo "   Key Ring '${KEY_RING}' ya existe."
else
  gcloud kms keyrings create "${KEY_RING}" --location="${LOCATION}"
fi

if gcloud kms keys describe "${CRYPTO_KEY}" --location="${LOCATION}" --keyring="${KEY_RING}" >/dev/null 2>&1; then
  echo "   Clave '${CRYPTO_KEY}' ya existe."
else
  gcloud kms keys create "${CRYPTO_KEY}" \
    --location="${LOCATION}" \
    --keyring="${KEY_RING}" \
    --purpose=encryption \
    --protection-level=software
fi

# ── Paso 3: Firestore Native + TTL ─────────────────────────────────────
echo "\n[3/4] Configurando Cloud Firestore (Native Mode) + TTL..."
if gcloud firestore databases describe --database="(default)" >/dev/null 2>&1; then
  echo "   Base Firestore '(default)' ya existe."
else
  gcloud firestore databases create --location="${LOCATION}" --type=firestore-native
fi

# Política TTL sobre secrets.ttl_timestamp (RF-06).
if gcloud firestore fields ttls describe ttl_timestamp \
    --collection-group=secrets --database="(default)" >/dev/null 2>&1; then
  echo "   Política TTL ya existe."
else
  gcloud firestore fields ttls update ttl_timestamp \
    --collection-group=secrets --enable-ttl --database="(default)" || \
    echo "   ⚠️  No se pudo crear el TTL por CLI. Hazlo en la consola: Firestore > TTL > colección 'secrets', campo 'ttl_timestamp'."
fi

# ── Paso 4: IAM para la service account de Cloud Run ───────────────────
echo "\n[4/4] Otorgando roles IAM a la service account de Compute Engine..."
PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"
SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"

for ROLE in roles/cloudkms.cryptoKeyEncrypterDecrypter roles/datastore.user; do
  echo "   -> ${SA} : ${ROLE}"
  gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
    --member="serviceAccount:${SA}" \
    --role="${ROLE}" \
    --condition=None >/dev/null
done

cat <<EOF

✅ Aprovisionamiento completado.

Siguientes pasos:
  1. Asegúrate de que .env tenga: GCP_PROJECT_ID=${PROJECT_ID}
  2. Autentica tu entorno local:  gcloud auth application-default login
  3. Crea los datos iniciales:    npm run seed
  4. Despliega la API:            npm run deploy
  5. Aplica las reglas Firestore (bloquean acceso de clientes):
       - Consola: Firestore > Reglas > pega el contenido de firestore.rules > Publicar
       - o con Firebase CLI: firebase deploy --only firestore:rules
EOF
