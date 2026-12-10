#!/usr/bin/env bash
set -euo pipefail

APP_NAME="ADB Control Center"
APP_SLUG="adb-control-center"
DEFAULT_REPO_URL="https://github.com/pinguelanarosca/Gui-ADB.git"
DEFAULT_BRANCH="main"
INSTALL_ROOT="${HOME}/.local/share/${APP_SLUG}"
APP_DIR="${INSTALL_ROOT}/app"
DATA_DIR="${INSTALL_ROOT}/data"
BIN_DIR="${HOME}/.local/bin"
DESKTOP_DIR="${HOME}/.local/share/applications"
ICON_DIR="${HOME}/.local/share/icons/hicolor/scalable/apps"
SYSTEMD_USER_DIR="${HOME}/.config/systemd/user"
PORT="${ADB_CC_PORT:-3000}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CANDIDATE_SOURCE_DIR="$(cd "${SCRIPT_DIR}/.." 2>/dev/null && pwd || pwd)"

echo "============================================================"
echo "  Instalador Completo — ${APP_NAME} (Ubuntu)"
echo "  Repositório oficial: pinguelanarosca/Gui-ADB"
echo "============================================================"

run_privileged() {
  if [[ "${EUID}" -eq 0 ]]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    echo "Aviso: 'sudo' não encontrado. Execute como root ou instale manualmente: $*"
    return 1
  fi
}

install_system_packages() {
  local missing=()
  command -v adb >/dev/null 2>&1 || missing+=("android-tools-adb")
  command -v scrcpy >/dev/null 2>&1 || missing+=("scrcpy")
  command -v git >/dev/null 2>&1 || missing+=("git")
  command -v curl >/dev/null 2>&1 || missing+=("curl")
  command -v rsync >/dev/null 2>&1 || missing+=("rsync")
  dpkg -s ca-certificates >/dev/null 2>&1 || missing+=("ca-certificates")

  if [[ ${#missing[@]} -gt 0 ]]; then
    echo "-> Instalando dependências de sistema necessárias: ${missing[*]}"
    if command -v apt-get >/dev/null 2>&1; then
      run_privileged apt-get update -y
      run_privileged env DEBIAN_FRONTEND=noninteractive apt-get install -y "${missing[@]}"
    else
      echo "Erro: apt-get não encontrado. Instale manualmente: ${missing[*]}"
      exit 1
    fi
  else
    echo "-> Dependências de sistema (adb, scrcpy, git, curl, rsync) já instaladas."
  fi
}

install_nodejs_if_needed() {
  local need_node=0
  if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    need_node=1
  else
    local node_major
    node_major="$(node -v | sed 's/v\([0-9]*\).*/\1/')"
    if [[ "${node_major}" -lt 20 ]]; then
      echo "-> Node.js $(node -v) detectado (mínimo recomendado: v20). Atualizando..."
      need_node=1
    fi
  fi

  if [[ "${need_node}" -eq 1 ]]; then
    echo "-> Instalando Node.js 20 LTS..."
    if command -v apt-get >/dev/null 2>&1; then
      if [[ "${EUID}" -eq 0 ]]; then
        curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
        apt-get install -y nodejs
      elif command -v sudo >/dev/null 2>&1; then
        curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
        sudo apt-get install -y nodejs
      else
        echo "Erro: Node.js >= 20 é obrigatório e 'sudo' não está disponível."
        exit 1
      fi
    else
      echo "Erro: Instale Node.js >= 20 e npm e execute o instalador novamente."
      exit 1
    fi
  else
    echo "-> Node.js $(node -v) e npm $(npm -v) prontos."
  fi
}

configure_android_udev() {
  if command -v udevadm >/dev/null 2>&1; then
    local rules_file="/etc/udev/rules.d/51-android.rules"
    if [[ ! -f "${rules_file}" ]]; then
      echo "-> Configurando permissões USB (udev) para dispositivos Android..."
      if run_privileged bash -c "cat > '${rules_file}' <<'RULES'
# Managed by adb-control-center
SUBSYSTEM==\"usb\", ENV{DEVTYPE}==\"usb_device\", MODE=\"0666\", GROUP=\"plugdev\"
RULES
chmod a+r '${rules_file}' && udevadm control --reload-rules && udevadm trigger" 2>/dev/null; then
        if getent group plugdev >/dev/null 2>&1 && ! id -nG "${USER}" | grep -qw plugdev; then
          run_privileged usermod -aG plugdev "${USER}" || true
        fi
      else
        echo "Aviso: não foi possível configurar ${rules_file}; caso haja erro de permissão USB, adicione o usuário ao grupo plugdev."
      fi
    fi
  fi
}

# 1. Instalar dependências do sistema e Node.js
install_system_packages
install_nodejs_if_needed
configure_android_udev

# 2. Preparar diretórios locais sem exigir root para a aplicação
mkdir -p "${INSTALL_ROOT}" "${APP_DIR}" "${DATA_DIR}" "${BIN_DIR}" "${DESKTOP_DIR}" "${ICON_DIR}" "${SYSTEMD_USER_DIR}"

# 3. Obter ou sincronizar código-fonte
if [[ -f "${CANDIDATE_SOURCE_DIR}/package.json" && -f "${CANDIDATE_SOURCE_DIR}/server.ts" ]]; then
  echo "-> Copiando código-fonte local de ${CANDIDATE_SOURCE_DIR} para ${APP_DIR}..."
  rsync -a --delete \
    --exclude 'node_modules' \
    --exclude 'dist' \
    --exclude 'data' \
    --exclude '.playwright-cli' \
    --exclude '.updater-staging' \
    --exclude '.updater-backup' \
    "${CANDIDATE_SOURCE_DIR}/" "${APP_DIR}/"
else
  echo "-> Clonando ${DEFAULT_REPO_URL} para ${APP_DIR}..."
  rm -rf "${APP_DIR}"
  git clone --branch "${DEFAULT_BRANCH}" "${DEFAULT_REPO_URL}" "${APP_DIR}"
fi

cd "${APP_DIR}"

# Garantir que o repositório Git local aponte para pinguelanarosca/Gui-ADB para o atualizador automático
if [[ ! -d "${APP_DIR}/.git" ]]; then
  echo "-> Inicializando rastreamento Git para atualizações automáticas (${DEFAULT_REPO_URL})..."
  git init -b "${DEFAULT_BRANCH}" >/dev/null 2>&1 || git init >/dev/null 2>&1
  git remote add origin "${DEFAULT_REPO_URL}" >/dev/null 2>&1 || git remote set-url origin "${DEFAULT_REPO_URL}"
  git config user.email "local@adb-control-center"
  git config user.name "ADB Control Center Local"
  git add -A >/dev/null 2>&1
  git commit -m "Instalação inicial local" >/dev/null 2>&1 || true
  git fetch origin "${DEFAULT_BRANCH}" --quiet >/dev/null 2>&1 || true
else
  if git remote get-url origin >/dev/null 2>&1; then
    git remote set-url origin "${DEFAULT_REPO_URL}"
  else
    git remote add origin "${DEFAULT_REPO_URL}"
  fi
fi

# Garantir que configurações locais apontem para o repositório oficial caso ainda não existam
if [[ ! -f "${DATA_DIR}/adb-control-center.json" ]]; then
  echo "-> Criando configuração inicial com repositório de atualização ${DEFAULT_REPO_URL}..."
fi

# 4. Instalar dependências Node.js e compilar build de produção
echo "-> Instalando dependências Node.js..."
if [[ -f "package-lock.json" ]]; then
  npm ci --no-audit --no-fund
else
  npm install --no-audit --no-fund
fi

echo "-> Compilando build de produção..."
npm run build

# Tornar scripts executáveis
chmod +x "${APP_DIR}/scripts/install-ubuntu.sh" "${APP_DIR}/scripts/uninstall-ubuntu.sh" || true
[[ -f "${APP_DIR}/install.sh" ]] && chmod +x "${APP_DIR}/install.sh" || true
[[ -f "${APP_DIR}/uninstall.sh" ]] && chmod +x "${APP_DIR}/uninstall.sh" || true

# 5. Instalar ícone no sistema
cp "${APP_DIR}/public/icon.svg" "${ICON_DIR}/${APP_SLUG}.svg"

# 6. Iniciar servidor ADB local
if command -v adb >/dev/null 2>&1; then
  adb start-server >/dev/null 2>&1 || true
fi

# 7. Criar serviço systemd --user (sem terminal aberto e compatível com reinício do atualizador)
NPX_BIN="$(command -v npx)"
NODE_BIN_DIR="$(dirname "$(command -v node)")"

cat > "${SYSTEMD_USER_DIR}/${APP_SLUG}.service" <<EOF
[Unit]
Description=ADB Control Center Local Server
After=network.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
Environment=PATH=${NODE_BIN_DIR}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=NODE_ENV=production
Environment=PORT=${PORT}
Environment=ADB_CC_HOST=127.0.0.1
Environment=ADB_CC_LOCAL_ONLY=1
Environment=ADB_CC_DATA_DIR=${DATA_DIR}
Environment=ADB_CC_MANAGED_BY_SYSTEMD=1
ExecStart=${NPX_BIN} tsx ${APP_DIR}/server.ts
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
EOF

# 8. Criar lançador silencioso e atalho de desinstalação em ~/.local/bin
cat > "${BIN_DIR}/${APP_SLUG}" <<EOF
#!/usr/bin/env bash
set -euo pipefail

URL="http://127.0.0.1:${PORT}"

if command -v systemctl >/dev/null 2>&1 && systemctl --user is-enabled "${APP_SLUG}.service" >/dev/null 2>&1; then
  systemctl --user start "${APP_SLUG}.service" || true
else
  if ! curl -sf "\${URL}/api/health" >/dev/null 2>&1; then
    cd "${APP_DIR}"
    nohup env PATH="${NODE_BIN_DIR}:\${PATH}" NODE_ENV=production PORT=${PORT} ADB_CC_HOST=127.0.0.1 ADB_CC_LOCAL_ONLY=1 ADB_CC_DATA_DIR="${DATA_DIR}" ADB_CC_ALLOW_SELF_RESTART=1 "${NPX_BIN}" tsx "${APP_DIR}/server.ts" >/dev/null 2>&1 &
  fi
fi

for _ in \$(seq 1 30); do
  if curl -sf "\${URL}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

for browser in google-chrome chromium chromium-browser brave-browser microsoft-edge; do
  if command -v "\${browser}" >/dev/null 2>&1; then
    nohup "\${browser}" --app="\${URL}" >/dev/null 2>&1 &
    exit 0
  fi
done

nohup xdg-open "\${URL}" >/dev/null 2>&1 &
EOF
chmod +x "${BIN_DIR}/${APP_SLUG}"

cp "${APP_DIR}/scripts/uninstall-ubuntu.sh" "${INSTALL_ROOT}/uninstall.sh"
chmod +x "${INSTALL_ROOT}/uninstall.sh"
ln -sf "${INSTALL_ROOT}/uninstall.sh" "${BIN_DIR}/${APP_SLUG}-uninstall"

# 9. Criar atalho .desktop no menu de aplicativos do Ubuntu
cat > "${DESKTOP_DIR}/${APP_SLUG}.desktop" <<EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=ADB Control Center
GenericName=Gerenciador Android ADB
Comment=Central gráfica avançada de administração, limpeza e diagnóstico Android via ADB e scrcpy
Exec=${BIN_DIR}/${APP_SLUG}
Icon=${ICON_DIR}/${APP_SLUG}.svg
Terminal=false
Categories=Utility;Development;System;
StartupNotify=true
Keywords=android;adb;scrcpy;smartphone;backup;logcat;
EOF

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "${DESKTOP_DIR}" >/dev/null 2>&1 || true
fi

if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "${HOME}/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi

# 10. Habilitar e iniciar serviço em segundo plano + validar /api/health
SERVICE_STARTED=0
if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  systemctl --user daemon-reload
  systemctl --user enable "${APP_SLUG}.service"
  systemctl --user restart "${APP_SLUG}.service"
  SERVICE_STARTED=1
else
  nohup env PATH="${NODE_BIN_DIR}:${PATH}" NODE_ENV=production PORT="${PORT}" ADB_CC_HOST=127.0.0.1 ADB_CC_LOCAL_ONLY=1 ADB_CC_DATA_DIR="${DATA_DIR}" ADB_CC_ALLOW_SELF_RESTART=1 "${NPX_BIN}" tsx "${APP_DIR}/server.ts" >/dev/null 2>&1 &
fi

READY=0
for _ in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.5
done

echo ""
echo "============================================================"
if [[ "${READY}" -eq 1 ]]; then
  echo "  Instalação concluída e aplicação PRONTA para uso!"
else
  echo "  Instalação concluída (inicie pelo menu de aplicativos)."
fi
echo "============================================================"
echo "- Atalho no menu de aplicativos : ADB Control Center (${DESKTOP_DIR}/${APP_SLUG}.desktop)"
echo "- Executável silencioso         : ${BIN_DIR}/${APP_SLUG}"
echo "- Desinstalador completo        : ${BIN_DIR}/${APP_SLUG}-uninstall (ou bash uninstall.sh)"
echo "- Repositório de atualizações   : ${DEFAULT_REPO_URL} (branch ${DEFAULT_BRANCH})"
echo "- Dados e histórico locais      : ${DATA_DIR}"
echo "- Endereço local (loopback)     : http://127.0.0.1:${PORT}"
if [[ "${SERVICE_STARTED}" -eq 1 ]]; then
  echo "- Serviço systemd --user        : ${APP_SLUG}.service (ativo)"
fi
echo ""
