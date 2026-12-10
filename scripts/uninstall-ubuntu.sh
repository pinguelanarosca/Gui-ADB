#!/usr/bin/env bash
set -euo pipefail

APP_NAME="ADB Control Center"
APP_SLUG="adb-control-center"
INSTALL_ROOT="${HOME}/.local/share/${APP_SLUG}"
BIN_PATH="${HOME}/.local/bin/${APP_SLUG}"
UNINSTALL_BIN_PATH="${HOME}/.local/bin/${APP_SLUG}-uninstall"
DESKTOP_PATH="${HOME}/.local/share/applications/${APP_SLUG}.desktop"
ICON_PATH="${HOME}/.local/share/icons/hicolor/scalable/apps/${APP_SLUG}.svg"
SERVICE_PATH="${HOME}/.config/systemd/user/${APP_SLUG}.service"
UDEV_RULES="/etc/udev/rules.d/51-android.rules"

KEEP_DATA=0
PURGE_SYSTEM=0

for arg in "$@"; do
  case "${arg}" in
    --keep-data)
      KEEP_DATA=1
      ;;
    --purge-system|--all)
      PURGE_SYSTEM=1
      ;;
  esac
done

echo "============================================================"
echo "  Desinstalador Completo — ${APP_NAME}"
echo "============================================================"

# 1. Parar serviço systemd --user e processos em execução
if command -v systemctl >/dev/null 2>&1; then
  systemctl --user stop "${APP_SLUG}.service" >/dev/null 2>&1 || true
  systemctl --user disable "${APP_SLUG}.service" >/dev/null 2>&1 || true
fi

if command -v pkill >/dev/null 2>&1; then
  pkill -f "${INSTALL_ROOT}/app/server.ts" >/dev/null 2>&1 || true
fi

# 2. Remover atalhos, binários, ícone e serviço
rm -f "${SERVICE_PATH}" "${BIN_PATH}" "${UNINSTALL_BIN_PATH}" "${DESKTOP_PATH}" "${ICON_PATH}"

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload >/dev/null 2>&1 || true
  systemctl --user reset-failed >/dev/null 2>&1 || true
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "${HOME}/.local/share/applications" >/dev/null 2>&1 || true
fi

if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "${HOME}/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi

# 3. Remover aplicação e dados locais (limpeza completa por padrão, preservando apenas se --keep-data for informado)
if [[ "${KEEP_DATA}" -eq 1 ]]; then
  rm -rf "${INSTALL_ROOT}/app" "${INSTALL_ROOT}/uninstall.sh"
  echo "-> Aplicação removida. Dados preservados em ${INSTALL_ROOT}/data (--keep-data)."
else
  rm -rf "${INSTALL_ROOT}"
  echo "-> Aplicação, backups, cache e dados locais removidos completamente (${INSTALL_ROOT})."
fi

# 4. Limpar temporários do servidor (uploads)
rm -rf /tmp/adb-control-center-uploads

# 5. Remover regra udev gerenciada pelo instalador se solicitado (--all / --purge-system)
if [[ "${PURGE_SYSTEM}" -eq 1 && -f "${UDEV_RULES}" ]]; then
  if grep -q "# Managed by adb-control-center" "${UDEV_RULES}" 2>/dev/null; then
    if [[ "${EUID}" -eq 0 ]]; then
      rm -f "${UDEV_RULES}"
      udevadm control --reload-rules >/dev/null 2>&1 || true
    elif command -v sudo >/dev/null 2>&1; then
      sudo rm -f "${UDEV_RULES}" || true
      sudo udevadm control --reload-rules >/dev/null 2>&1 || true
    fi
    echo "-> Regra udev ${UDEV_RULES} removida."
  fi
fi

echo ""
echo "Desinstalação do ${APP_NAME} concluída com sucesso."
