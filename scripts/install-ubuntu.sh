#!/usr/bin/env bash
set -euo pipefail

APP_NAME="ADB Control Center"
APP_SLUG="adb-control-center"
INSTALL_ROOT="${HOME}/.local/share/${APP_SLUG}"
APP_DIR="${INSTALL_ROOT}/app"
DATA_DIR="${INSTALL_ROOT}/data"
BIN_DIR="${HOME}/.local/bin"
DESKTOP_DIR="${HOME}/.local/share/applications"
ICON_DIR="${HOME}/.local/share/icons/hicolor/scalable/apps"
SYSTEMD_USER_DIR="${HOME}/.config/systemd/user"
SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${ADB_CC_PORT:-3000}"

echo "=================================================="
echo "  Instalador Automatizado — ${APP_NAME} (Ubuntu)"
echo "=================================================="

# 1. Verificar dependências de sistema (Node.js, npm, git, adb, scrcpy)
check_or_prompt_apt() {
  local missing=()
  command -v adb >/dev/null 2>&1 || missing+=("android-tools-adb")
  command -v scrcpy >/dev/null 2>&1 || missing+=("scrcpy")
  command -v git >/dev/null 2>&1 || missing+=("git")
  command -v curl >/dev/null 2>&1 || missing+=("curl")

  if [[ ${#missing[@]} -gt 0 ]]; then
    echo "Pacotes ausentes recomendados: ${missing[*]}"
    if command -v apt-get >/dev/null 2>&1 && [[ "${EUID}" -eq 0 || -n "${ADB_CC_AUTO_APT:-}" ]]; then
      sudo apt-get update -y
      sudo apt-get install -y "${missing[@]}"
    else
      echo "Dica: execute 'sudo apt update && sudo apt install -y ${missing[*]}' se algum recurso estiver ausente."
    fi
  fi
}

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Erro: Node.js (>= 20) e npm são obrigatórios para instalar o ${APP_NAME}."
  echo "Instale via NodeSource ou apt e execute este script novamente."
  exit 1
fi

NODE_MAJOR="$(node -v | sed 's/v\([0-9]*\).*/\1/')"
if [[ "${NODE_MAJOR}" -lt 20 ]]; then
  echo "Aviso: Node.js ${NODE_MAJOR} detectado. Recomenda-se Node.js >= 20."
fi

check_or_prompt_apt

# 2. Preparar diretórios sem exigir privilégios administrativos
mkdir -p "${INSTALL_ROOT}" "${APP_DIR}" "${DATA_DIR}" "${BIN_DIR}" "${DESKTOP_DIR}" "${ICON_DIR}" "${SYSTEMD_USER_DIR}"

echo "Copiando código-fonte para ${APP_DIR}..."
rsync -a --delete \
  --exclude 'node_modules' \
  --exclude 'dist' \
  --exclude 'data' \
  --exclude '.playwright-cli' \
  --exclude '.updater-staging' \
  --exclude '.updater-backup' \
  "${SOURCE_DIR}/" "${APP_DIR}/"

# 3. Instalar dependências e gerar build de produção
echo "Instalando dependências Node.js..."
cd "${APP_DIR}"
if [[ -f "package-lock.json" ]]; then
  npm ci --no-audit --no-fund
else
  npm install --no-audit --no-fund
fi

echo "Compilando build de produção..."
npm run build

# 4. Instalar ícone no sistema
cp "${APP_DIR}/public/icon.svg" "${ICON_DIR}/${APP_SLUG}.svg"

# 5. Criar serviço systemd --user (inicialização sem manter terminal aberto e restart autônomo do atualizador)
cat > "${SYSTEMD_USER_DIR}/${APP_SLUG}.service" <<EOF
[Unit]
Description=ADB Control Center Local Server
After=network.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
Environment=PORT=${PORT}
Environment=ADB_CC_HOST=127.0.0.1
Environment=ADB_CC_LOCAL_ONLY=1
Environment=ADB_CC_DATA_DIR=${DATA_DIR}
Environment=ADB_CC_MANAGED_BY_SYSTEMD=1
ExecStart=$(command -v npx) tsx ${APP_DIR}/server.ts
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
EOF

# 6. Criar lançador silencioso em ~/.local/bin/adb-control-center (sem terminal aberto)
cat > "${BIN_DIR}/${APP_SLUG}" <<EOF
#!/usr/bin/env bash
set -euo pipefail

URL="http://127.0.0.1:${PORT}"

# Garantir que o servidor esteja ativo em segundo plano sem abrir terminal
if command -v systemctl >/dev/null 2>&1 && systemctl --user is-enabled "${APP_SLUG}.service" >/dev/null 2>&1; then
  systemctl --user start "${APP_SLUG}.service" || true
else
  if ! curl -sf "\${URL}/api/health" >/dev/null 2>&1; then
    cd "${APP_DIR}"
    nohup env NODE_ENV=production PORT=${PORT} ADB_CC_HOST=127.0.0.1 ADB_CC_LOCAL_ONLY=1 ADB_CC_DATA_DIR="${DATA_DIR}" ADB_CC_ALLOW_SELF_RESTART=1 npx tsx "${APP_DIR}/server.ts" >/dev/null 2>&1 &
  fi
fi

# Aguardar servidor ficar pronto (máximo 12s)
for _ in \$(seq 1 24); do
  if curl -sf "\${URL}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

# Abrir interface em modo app (Chromium/Chrome/Brave/Edge) ou navegador padrão
for browser in google-chrome chromium chromium-browser brave-browser microsoft-edge; do
  if command -v "\${browser}" >/dev/null 2>&1; then
    nohup "\${browser}" --app="\${URL}" >/dev/null 2>&1 &
    exit 0
  fi
done

nohup xdg-open "\${URL}" >/dev/null 2>&1 &
EOF
chmod +x "${BIN_DIR}/${APP_SLUG}"

# 7. Criar atalho .desktop no menu de aplicativos do Ubuntu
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

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload >/dev/null 2>&1 || true
  systemctl --user enable "${APP_SLUG}.service" >/dev/null 2>&1 || true
  systemctl --user restart "${APP_SLUG}.service" >/dev/null 2>&1 || true
fi

echo ""
echo "Instalação concluída com sucesso!"
echo "- Atalho criado no menu de aplicativos: ${DESKTOP_DIR}/${APP_SLUG}.desktop"
echo "- Executável silencioso (sem terminal): ${BIN_DIR}/${APP_SLUG}"
echo "- Dados locais preservados em: ${DATA_DIR}"
echo "- Acesso local restrito a: http://127.0.0.1:${PORT}"
