#!/usr/bin/env bash
set -euo pipefail

# Pinned version for reproducible builds (override via FACE_API_VERSION=...).
FACE_API_VERSION="${FACE_API_VERSION:-1.7.15}"
BASE_URL="https://cdn.jsdelivr.net/npm/@vladmandic/face-api@${FACE_API_VERSION}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
LIB_DIR="${ROOT_DIR}/lib"
MODELS_DIR="${ROOT_DIR}/models"

mkdir -p "${LIB_DIR}" "${MODELS_DIR}"

download() {
  local src="$1"
  local dst="$2"
  echo "Downloading ${dst#"${ROOT_DIR}/"} ..."
  curl -fsSL --retry 3 --retry-delay 1 -o "${dst}" "${src}"
}

download "${BASE_URL}/dist/face-api.js" "${LIB_DIR}/face-api.js"

MODEL_FILES=(
  "tiny_face_detector_model-weights_manifest.json"
  "tiny_face_detector_model.bin"
  "ssd_mobilenetv1_model-weights_manifest.json"
  "ssd_mobilenetv1_model.bin"
  "face_expression_model-weights_manifest.json"
  "face_expression_model.bin"
)

for file in "${MODEL_FILES[@]}"; do
  download "${BASE_URL}/model/${file}" "${MODELS_DIR}/${file}"
done

echo
echo "Done! Downloaded @vladmandic/face-api@${FACE_API_VERSION} and models:"
ls -lh "${LIB_DIR}/face-api.js" "${MODELS_DIR}"
