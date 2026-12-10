#!/usr/bin/env bash
set -euo pipefail

APP_SLUG="adb-control-center"
INSTALL_ROOT="${HOME}/.local/share/${APP_SLUG}"
BIN_PATH="${HOME}/.local/bin/${APP_SLUG}"
DESKTOP_PATH="${HOME}/.local/share/applications/${APP_SLUG}.desktop"
ICON_PATH="${HOME}/.local/share/icons/hicolor/scalable/apps/${APP_SLUG}.svg"
SERVICE_PATH="${HOME}/.config/systemd/user/${APP_SLUG}.service"

echo "Removendo ADB Control Center..."

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user stop "${APP_SLUG}.service" >/dev/null 2>&1 || true
  systemctl --user disable "${APP_SLUG}.service" >/dev/null 2>&1 || true
fi

rm -f "${SERVICE_PATH}" "${BIN_PATH}" "${DESKTOP_PATH}" "${ICON_PATH}"
rm -rf "${INSTALL_ROOT}/app"

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload >/dev/null 2>&1 || true
fi

if [[ "${1:-}" == "--purge-data" ]]; then
  rm -rf "${INSTALL_ROOT}"
  echo "Dados locais em ${INSTALL_ROOT} também foram removidos."
else
  echo "Configurações e histórico preservados em ${INSTALL_ROOT}/data (use --purge-data para apagar)."
fi

echo "Desinstalação concluída."
