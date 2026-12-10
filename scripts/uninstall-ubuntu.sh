#!/usr/bin/env bash
set -euo pipefail

APP_NAME="ADB Control Center"
APP_SLUG="adb-control-center"
INSTALL_ROOT="${HOME}/.local/share/${APP_SLUG}"
CACHE_DIR="${HOME}/.cache/${APP_SLUG}"
BIN_PATH="${HOME}/.local/bin/${APP_SLUG}"
UNINSTALL_BIN_PATH="${HOME}/.local/bin/${APP_SLUG}-uninstall"
DESKTOP_PATH="${HOME}/.local/share/applications/${APP_SLUG}.desktop"
ICON_PATH="${HOME}/.local/share/icons/hicolor/scalable/apps/${APP_SLUG}.svg"
SERVICE_PATH="${HOME}/.config/systemd/user/${APP_SLUG}.service"
UDEV_DIR="${ADB_CC_UDEV_DIR:-/etc/udev/rules.d}"
APP_UDEV_RULES="${UDEV_DIR}/51-adb-control-center-android.rules"
LEGACY_UDEV_RULES="${UDEV_DIR}/51-android.rules"
UPLOAD_TMP_DIR="${ADB_CC_UPLOAD_DIR:-/tmp/adb-control-center-uploads}"

KEEP_DATA=0

for arg in "$@"; do
  case "${arg}" in
    --keep-data)
      KEEP_DATA=1
      ;;
    --purge-system|--all)
      # Mantido por compatibilidade; regras exclusivas do app já são removidas automaticamente
      ;;
  esac
done

echo "============================================================"
echo "  Desinstalador — ${APP_NAME}"
echo "============================================================"

# 1. Parar serviço systemd --user e encerrar processos pertencentes à aplicação
if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  systemctl --user stop "${APP_SLUG}.service" >/dev/null 2>&1 || true
  systemctl --user disable "${APP_SLUG}.service" >/dev/null 2>&1 || true
fi

if command -v pkill >/dev/null 2>&1; then
  pkill -f "${INSTALL_ROOT}/app/server.ts" >/dev/null 2>&1 || true
  pkill -f "${INSTALL_ROOT}/app/server/updater/supervisor.ts" >/dev/null 2>&1 || true
  sleep 0.3
  pkill -9 -f "${INSTALL_ROOT}/app/server.ts" >/dev/null 2>&1 || true
  pkill -9 -f "${INSTALL_ROOT}/app/server/updater/supervisor.ts" >/dev/null 2>&1 || true
fi

# 2. Remover serviço, executáveis, atalho .desktop e ícone
rm -f "${SERVICE_PATH}" "${BIN_PATH}" "${UNINSTALL_BIN_PATH}" "${DESKTOP_PATH}" "${ICON_PATH}"

if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  systemctl --user daemon-reload >/dev/null 2>&1 || true
  systemctl --user reset-failed >/dev/null 2>&1 || true
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "${HOME}/.local/share/applications" >/dev/null 2>&1 || true
fi

if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "${HOME}/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi

# 3. Remover regras udev criadas exclusivamente pela aplicação (preservando regras do sistema/terceiros e pacotes compartilhados)
remove_exclusive_udev_rule() {
  local rule_file="$1"
  local marker="$2"
  [[ -f "${rule_file}" ]] || return 0

  if ! grep -q "${marker}" "${rule_file}" 2>/dev/null; then
    echo "-> Regra ${rule_file} preservada (não pertence exclusivamente ao ${APP_NAME})."
    return 0
  fi

  if command -v dpkg >/dev/null 2>&1 && dpkg -S "${rule_file}" >/dev/null 2>&1; then
    echo "-> Regra ${rule_file} preservada (gerenciada por pacote do sistema)."
    return 0
  fi

  if [[ -w "${rule_file}" || -w "$(dirname "${rule_file}")" ]]; then
    rm -f "${rule_file}"
  elif [[ "${EUID}" -eq 0 ]]; then
    rm -f "${rule_file}"
  elif command -v sudo >/dev/null 2>&1; then
    sudo rm -f "${rule_file}" || return 1
  else
    echo "Erro: sem permissão para remover ${rule_file}." >&2
    return 1
  fi

  if command -v udevadm >/dev/null 2>&1 && [[ "${UDEV_DIR}" == "/etc/udev/rules.d" ]]; then
    if [[ "${EUID}" -eq 0 ]]; then
      udevadm control --reload-rules >/dev/null 2>&1 || true
    elif command -v sudo >/dev/null 2>&1; then
      sudo udevadm control --reload-rules >/dev/null 2>&1 || true
    fi
  fi
  echo "-> Regra udev exclusiva removida: ${rule_file}"
}

remove_exclusive_udev_rule "${APP_UDEV_RULES}" "# Managed exclusively by adb-control-center"
remove_exclusive_udev_rule "${LEGACY_UDEV_RULES}" "# Managed by adb-control-center"

# 4. Remover arquivos da aplicação, backups, staging, cache e temporários
rm -rf "${UPLOAD_TMP_DIR}" "${CACHE_DIR}"

if [[ "${KEEP_DATA}" -eq 1 ]]; then
  rm -rf "${INSTALL_ROOT}/app" "${INSTALL_ROOT}/uninstall.sh"
  echo "-> Aplicação removida; dados locais preservados em ${INSTALL_ROOT}/data (--keep-data)."
else
  rm -rf "${INSTALL_ROOT}"
  echo "-> Aplicação, backups, cache e dados locais removidos (${INSTALL_ROOT})."
fi

# 5. Verificar ausência de resíduos específicos da aplicação
RESIDUES=()
for target in "${SERVICE_PATH}" "${BIN_PATH}" "${UNINSTALL_BIN_PATH}" "${DESKTOP_PATH}" "${ICON_PATH}" "${UPLOAD_TMP_DIR}" "${CACHE_DIR}" "${INSTALL_ROOT}/app" "${INSTALL_ROOT}/uninstall.sh"; do
  if [[ -e "${target}" || -L "${target}" ]]; then
    RESIDUES+=("${target}")
  fi
done

if [[ "${KEEP_DATA}" -eq 0 && -e "${INSTALL_ROOT}" ]]; then
  RESIDUES+=("${INSTALL_ROOT}")
fi

if [[ -f "${APP_UDEV_RULES}" ]] && grep -q "# Managed exclusively by adb-control-center" "${APP_UDEV_RULES}" 2>/dev/null; then
  RESIDUES+=("${APP_UDEV_RULES}")
fi

if command -v pgrep >/dev/null 2>&1; then
  if pgrep -f "${INSTALL_ROOT}/app/server.ts" >/dev/null 2>&1; then
    RESIDUES+=("processo:${INSTALL_ROOT}/app/server.ts")
  fi
fi

if [[ ${#RESIDUES[@]} -gt 0 ]]; then
  echo "ERRO: Resíduos detectados após desinstalação: ${RESIDUES[*]}" >&2
  exit 1
fi

echo ""
echo "Desinstalação do ${APP_NAME} concluída sem resíduos (dependências compartilhadas preservadas)."
