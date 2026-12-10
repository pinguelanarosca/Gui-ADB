#!/usr/bin/env bash
set -euo pipefail

# Homologação Automatizada e Não Destrutiva — ADB Control Center (Ubuntu)
# Verifica dependências, serviço systemd --user, porta, /api/health, commit, ADB, scrcpy,
# capacidades, inventário, armazenamento, atualizador e integridade de arquivos sem executar
# nenhuma operação destrutiva (exclusão, limpeza, desinstalação, alteração de permissões ou reboot).

APP_SLUG="adb-control-center"
INSTALL_ROOT="${ADB_CC_INSTALL_ROOT:-${HOME}/.local/share/${APP_SLUG}}"
APP_DIR="${ADB_CC_APP_DIR:-${INSTALL_ROOT}/app}"
DATA_DIR="${ADB_CC_DATA_DIR:-${INSTALL_ROOT}/data}"
SYSTEMD_SERVICE="${APP_SLUG}.service"
PORT_FILE="${DATA_DIR}/runtime-port"
HOST="127.0.0.1"
PORT="${ADB_CC_PORT:-3040}"

if [[ -f "${PORT_FILE}" ]]; then
  READ_PORT="$(tr -d '[:space:]' < "${PORT_FILE}")"
  if [[ "${READ_PORT}" =~ ^[0-9]+$ ]]; then
    PORT="${READ_PORT}"
  fi
fi

BASE_URL="http://${HOST}:${PORT}"
FAILURES=0
WARNINGS=0

ok() {
  echo "[PASS] $1"
}

warn() {
  echo "[WARN] $1"
  WARNINGS=$((WARNINGS + 1))
}

fail() {
  echo "[FAIL] $1"
  FAILURES=$((FAILURES + 1))
}

echo "============================================================"
echo "  Homologação Não Destrutiva — ADB Control Center (Ubuntu)"
echo "  Alvo local : ${BASE_URL}"
echo "  App dir    : ${APP_DIR}"
echo "  Data dir   : ${DATA_DIR}"
echo "============================================================"
echo ""

# 1. Dependências instaladas
echo "--- 1. Dependências do Sistema ---"
if command -v node >/dev/null 2>&1; then
  if node -e 'const [M,m]=process.versions.node.split(".").map(Number); process.exit(((M===20&&m>=19)||(M===22&&m>=12)||M>=23)?0:1);'; then
    ok "Node.js compatível ($(node -v))"
  else
    fail "Node.js incompatível ($(node -v)); exigido ^20.19.0 || >=22.12.0"
  fi
else
  fail "Node.js não encontrado no PATH"
fi

for bin in npm git curl adb scrcpy; do
  if command -v "${bin}" >/dev/null 2>&1; then
    VER_STR="$("${bin}" --version 2>/dev/null | head -n 1 || true)"
    if [[ "${bin}" == "adb" ]]; then
      VER_STR="$(adb version 2>/dev/null | head -n 1 || true)"
    fi
    ok "${bin} disponível (${VER_STR:-ok})"
  else
    fail "Binário obrigatório ausente: ${bin}"
  fi
done

if getent group plugdev >/dev/null 2>&1; then
  if id -nG "${USER}" | grep -qw plugdev; then
    ok "Usuário '${USER}' pertence ao grupo plugdev"
  else
    warn "Usuário '${USER}' ainda não pertence ao grupo plugdev (regras USB podem exigir sudo usermod -aG plugdev ${USER} && relogin)"
  fi
else
  warn "Grupo plugdev não encontrado no sistema"
fi

# 2. Integridade de arquivos e árvore Git limpa
echo ""
echo "--- 2. Integridade dos Arquivos ---"
INSTALLED_COMMIT=""
if [[ -d "${APP_DIR}" && -f "${APP_DIR}/package.json" && -f "${APP_DIR}/server.ts" ]]; then
  ok "Diretório da aplicação íntegro (${APP_DIR})"
  if [[ -f "${APP_DIR}/dist/index.html" ]]; then
    ok "Build de produção presente (${APP_DIR}/dist/index.html)"
  else
    fail "dist/index.html ausente em ${APP_DIR}"
  fi
  if [[ -d "${APP_DIR}/.git" ]]; then
    INSTALLED_COMMIT="$(git -C "${APP_DIR}" rev-parse HEAD 2>/dev/null || true)"
    DIRTY="$(git -C "${APP_DIR}" status --porcelain 2>/dev/null || true)"
    if [[ -n "${INSTALLED_COMMIT}" ]]; then
      ok "Commit Git instalado: ${INSTALLED_COMMIT}"
    else
      warn "Não foi possível ler HEAD do repositório em ${APP_DIR}"
    fi
    if [[ -z "${DIRTY}" ]]; then
      ok "Árvore Git instalada está limpa"
    else
      fail "Árvore Git instalada possui alterações não versionadas"
    fi
  else
    warn "Diretório .git ausente em ${APP_DIR}; auto-updater Git não operará sem repositório"
  fi
else
  fail "Diretório da aplicação instalado não encontrado em ${APP_DIR}"
fi

# 3. Serviço systemd --user e porta
echo ""
echo "--- 3. Serviço systemd --user & Porta ---"
if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  if systemctl --user is-active "${SYSTEMD_SERVICE}" >/dev/null 2>&1; then
    ok "Serviço ${SYSTEMD_SERVICE} ativo"
  else
    fail "Serviço ${SYSTEMD_SERVICE} não está ativo"
  fi
  UNIT_FILE="${HOME}/.config/systemd/user/${SYSTEMD_SERVICE}"
  if [[ -f "${UNIT_FILE}" ]] && grep -q "KillMode=process" "${UNIT_FILE}"; then
    ok "Unidade systemd configurada com KillMode=process"
  else
    warn "KillMode=process não detectado na unidade ${UNIT_FILE}"
  fi
else
  warn "Daemon systemd --user inacessível nesta sessão (execução standalone ou sem sessão de usuário systemd)"
fi

if [[ -f "${PORT_FILE}" ]]; then
  ok "Arquivo runtime-port encontrado (porta=${PORT})"
else
  warn "Arquivo ${PORT_FILE} ausente; usando porta ${PORT}"
fi

# 4. Health check estrito & commit correspondente
echo ""
echo "--- 4. Contrato /api/health e Atualizador ---"
HEALTH_JSON=""
if HEALTH_JSON="$(curl -sf "${BASE_URL}/api/health" 2>/dev/null)"; then
  if node -e '
    const data = JSON.parse(process.argv[1]);
    const expectedPort = Number(process.argv[2]);
    const expectedCommit = process.argv[3];
    if (!data || data.ok !== true || data.service !== "adb-control-center") process.exit(1);
    if (!Number.isInteger(data.port) || data.port !== expectedPort) process.exit(1);
    if (!Number.isInteger(data.pid) || data.pid <= 0) process.exit(1);
    if (typeof data.commit !== "string" || !data.commit) process.exit(1);
    if (expectedCommit && data.commit !== expectedCommit) process.exit(2);
  ' "${HEALTH_JSON}" "${PORT}" "${INSTALLED_COMMIT}" 2>/dev/null; then
    ok "Contrato estrito de /api/health validado (${HEALTH_JSON})"
  else
    fail "Contrato /api/health inválido ou commit divergente: ${HEALTH_JSON} (esperado commit=${INSTALLED_COMMIT})"
  fi
else
  fail "Falha ao consultar ${BASE_URL}/api/health"
fi

if UPDATER_JSON="$(curl -sf "${BASE_URL}/api/updater/status" 2>/dev/null)"; then
  ok "Endpoint /api/updater/status respondeu (${UPDATER_JSON:0:120}...)"
else
  fail "Falha ao consultar ${BASE_URL}/api/updater/status"
fi

if SCRCPY_CAPS="$(curl -sf "${BASE_URL}/api/scrcpy/capabilities" 2>/dev/null)"; then
  ok "Endpoint /api/scrcpy/capabilities respondeu (${SCRCPY_CAPS})"
else
  fail "Falha ao consultar ${BASE_URL}/api/scrcpy/capabilities"
fi

# 5. Dispositivos ADB e leitura não destrutiva de APIs
echo ""
echo "--- 5. Dispositivos ADB, Autorização e Módulos (Somente Leitura) ---"
AUTHORIZED_SERIAL=""
if command -v adb >/dev/null 2>&1; then
  ADB_LIST="$(adb devices -l 2>/dev/null || true)"
  echo "${ADB_LIST}" | sed 's/^/  /'
  AUTHORIZED_SERIAL="$(echo "${ADB_LIST}" | awk 'NR>1 && $2=="device" {print $1; exit}')"
  UNAUTH_COUNT="$(echo "${ADB_LIST}" | awk 'NR>1 && $2=="unauthorized" {c++} END {print c+0}')"
  if [[ -n "${AUTHORIZED_SERIAL}" ]]; then
    ok "Dispositivo autorizado detectado: ${AUTHORIZED_SERIAL}"
  elif [[ "${UNAUTH_COUNT}" -gt 0 ]]; then
    warn "Há ${UNAUTH_COUNT} dispositivo(s) aguardando confirmação RSA de Depuração USB na tela do aparelho"
  else
    warn "Nenhum dispositivo Android conectado no momento; testes ao vivo de aparelho foram ignorados"
  fi
fi

if [[ -n "${AUTHORIZED_SERIAL}" && -n "${HEALTH_JSON}" ]]; then
  ENC_SERIAL="$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "${AUTHORIZED_SERIAL}")"

  for ep_label in \
    "overview|/api/devices/${ENC_SERIAL}/overview" \
    "capabilities|/api/devices/${ENC_SERIAL}/capabilities" \
    "users|/api/devices/${ENC_SERIAL}/users" \
    "apps|/api/devices/${ENC_SERIAL}/apps?userId=0" \
    "volumes|/api/devices/${ENC_SERIAL}/files/volumes" \
    "storage|/api/devices/${ENC_SERIAL}/storage/analyze?path=%2Fsdcard&minLargeMb=25&userId=0" \
    "processes|/api/devices/${ENC_SERIAL}/processes" \
    "settings|/api/devices/${ENC_SERIAL}/settings"; do
    LABEL="${ep_label%%|*}"
    EP_PATH="${ep_label#*|}"
    if curl -sf "${BASE_URL}${EP_PATH}" >/dev/null 2>&1; then
      ok "Leitura ${LABEL} (${EP_PATH}) OK"
    else
      fail "Falha na leitura ${LABEL} (${EP_PATH})"
    fi
  done
fi

echo ""
echo "============================================================"
echo "  Resumo da Homologação: ${FAILURES} falha(s), ${WARNINGS} aviso(s)"
echo "============================================================"
if [[ "${FAILURES}" -gt 0 ]]; then
  exit 1
fi
exit 0
