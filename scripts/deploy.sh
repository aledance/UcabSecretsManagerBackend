#!/usr/bin/env bash
#
# Despliega la API en Cloud Run usando el código fuente (Cloud Build + Buildpacks),
# inyectando las variables del archivo .env como variables de entorno del servicio.
#
# Requisitos:
#   - gcloud instalado y autenticado (gcloud auth login)
#   - APIs Cloud Run Admin + Cloud Build habilitadas (las habilita setup-gcp.sh)
#   - .env con GCP_PROJECT_ID, JWT_SECRET y configuración de KMS
#
# Uso:
#   ./scripts/deploy.sh [SERVICE_NAME] [REGION]
#   npm run deploy
#
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ ! -f .env ]]; then
  echo "❌ No existe .env. Copia .env.example y completa tus valores."
  exit 1
fi

set -a
# shellcheck disable=SC1091
source .env
set +a

if ! command -v gcloud >/dev/null 2>&1; then
  echo "❌ gcloud no está instalado. https://cloud.google.com/sdk/docs/install"
  exit 1
fi

SERVICE="${1:-secrets-manager-api}"
REGION="${2:-${KMS_LOCATION:-us-central1}}"

if [[ -z "${GCP_PROJECT_ID:-}" || -z "${JWT_SECRET:-}" ]]; then
  echo "❌ .env debe definir al menos GCP_PROJECT_ID y JWT_SECRET."
  exit 1
fi

gcloud config set project "${GCP_PROJECT_ID}" >/dev/null

# Delimitador ^@^ para que CORS_ORIGIN pueda contener comas sin romper el parseo.
ENV_VARS="^@^PORT=8080@JWT_SECRET=${JWT_SECRET}@JWT_EXPIRES_IN=${JWT_EXPIRES_IN:-2h}@AUDIT_TIMEOUT_MS=${AUDIT_TIMEOUT_MS:-3000}@GCP_PROJECT_ID=${GCP_PROJECT_ID}@KMS_LOCATION=${KMS_LOCATION}@KMS_KEY_RING=${KMS_KEY_RING}@KMS_CRYPTO_KEY=${KMS_CRYPTO_KEY}@CORS_ORIGIN=${CORS_ORIGIN:-}"

echo "➡️  Desplegando '${SERVICE}' en ${REGION} (proyecto ${GCP_PROJECT_ID})..."

gcloud run deploy "${SERVICE}" \
  --source . \
  --region "${REGION}" \
  --allow-unauthenticated \
  --set-env-vars="${ENV_VARS}"

echo "\n✅ Despliegue completado."
URL="$(gcloud run services describe "${SERVICE}" --region "${REGION}" --format='value(status.url)')"
echo "   URL: ${URL}"
echo "   Health: ${URL}/api/health"
