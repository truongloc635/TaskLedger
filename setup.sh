#!/usr/bin/env bash
# Cài đặt TaskLedger trên macOS, Linux, WSL. Chạy: bash setup.sh   (thêm --no-docker nếu tự cài MySQL)
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Chưa có Node.js. Cài Node 24 LTS (README mục 1) rồi mở terminal mới và chạy lại."
  exit 1
fi
# Có nvm và .nvmrc thì dùng đúng phiên bản Node của dự án
if [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "${NVM_DIR:-$HOME/.nvm}/nvm.sh" && nvm use >/dev/null 2>&1 || true
fi
exec node scripts/setup.mjs "$@"
