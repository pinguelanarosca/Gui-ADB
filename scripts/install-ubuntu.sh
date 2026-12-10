#!/usr/bin/env bash
set -euo pipefail

APP_NAME="ADB Control Center"
APP_SLUG="adb-control-center"
OFFICIAL_REPO_URL="https://github.com/pinguelanarosca/Gui-ADB.git"
if [[ "${ADB_CC_ALLOW_CUSTOM_REMOTE:-0}" == "1" && -n "${ADB_CC_REPO_URL:-}" ]]; then
  DEFAULT_REPO_URL="${ADB_CC_REPO_URL}"
else
  DEFAULT_REPO_URL="${OFFICIAL_REPO_URL}"
fi
DEFAULT_BRANCH="main"

INSTALL_ROOT="${HOME}/.local/share/${APP_SLUG}"
APP_DIR="${INSTALL_ROOT}/app"
DATA_DIR="${INSTALL_ROOT}/data"
CACHE_DIR="${HOME}/.cache/${APP_SLUG}"
BIN_DIR="${HOME}/.local/bin"
DESKTOP_DIR="${HOME}/.local/share/applications"
ICON_DIR="${HOME}/.local/share/icons/hicolor/scalable/apps"
SYSTEMD_USER_DIR="${HOME}/.config/systemd/user"
UDEV_DIR="${ADB_CC_UDEV_DIR:-/etc/udev/rules.d}"
SYSTEM_UDEV_DIR="${ADB_CC_SYSTEM_UDEV_DIR:-/lib/udev/rules.d}"
PREFERRED_PORT="${ADB_CC_PORT:-3040}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CANDIDATE_SOURCE_DIR="$(cd "${SCRIPT_DIR}/.." 2>/dev/null && pwd || pwd)"

echo "============================================================"
echo "  Instalador — ${APP_NAME} (Ubuntu)"
echo "  Repositório oficial: ${DEFAULT_REPO_URL} (${DEFAULT_BRANCH})"
echo "============================================================"

run_privileged() {
  if [[ "${EUID}" -eq 0 ]]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    echo "Aviso: 'sudo' não encontrado para comando privilegiado: $*" >&2
    return 1
  fi
}

is_node_version_compatible() {
  if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    return 1
  fi
  node -e '
    const [major, minor] = process.versions.node.split(".").map(Number);
    const ok = (major === 20 && minor >= 19) || (major === 22 && minor >= 12) || (major >= 23);
    process.exit(ok ? 0 : 1);
  ' >/dev/null 2>&1
}

install_system_packages() {
  if [[ "${ADB_CC_SKIP_SYSTEM_PACKAGES:-0}" == "1" ]]; then
    echo "-> Verificação de pacotes apt ignorada (ADB_CC_SKIP_SYSTEM_PACKAGES=1)."
    return 0
  fi

  local missing=()
  command -v adb >/dev/null 2>&1 || missing+=("android-tools-adb")
  command -v scrcpy >/dev/null 2>&1 || missing+=("scrcpy")
  command -v git >/dev/null 2>&1 || missing+=("git")
  command -v curl >/dev/null 2>&1 || missing+=("curl")
  dpkg -s ca-certificates >/dev/null 2>&1 || missing+=("ca-certificates")

  if command -v apt-get >/dev/null 2>&1; then
    if ! dpkg -s android-sdk-platform-tools-common >/dev/null 2>&1; then
      if apt-cache show android-sdk-platform-tools-common >/dev/null 2>&1; then
        missing+=("android-sdk-platform-tools-common")
      fi
    fi
  fi

  if [[ ${#missing[@]} -gt 0 ]]; then
    echo "-> Instalando dependências de sistema: ${missing[*]}"
    if command -v apt-get >/dev/null 2>&1; then
      run_privileged apt-get update -y
      run_privileged env DEBIAN_FRONTEND=noninteractive apt-get install -y "${missing[@]}"
    else
      echo "Erro: apt-get não encontrado. Instale manualmente: ${missing[*]}" >&2
      exit 1
    fi
  else
    echo "-> Dependências de sistema já instaladas."
  fi
}

install_nodejs_if_needed() {
  if ! is_node_version_compatible; then
    local current="ausente"
    command -v node >/dev/null 2>&1 && current="$(node -v)"
    echo "-> Node.js atual (${current}) não atende ao requisito (^20.19.0 || >=22.12.0). Instalando Node.js 22 LTS..."
    if [[ "${ADB_CC_SKIP_SYSTEM_PACKAGES:-0}" == "1" ]]; then
      echo "Erro: Node.js incompatível (${current}) e instalação de sistema desabilitada." >&2
      exit 1
    fi
    if command -v apt-get >/dev/null 2>&1; then
      if [[ "${EUID}" -eq 0 ]]; then
        curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
        apt-get install -y nodejs
      elif command -v sudo >/dev/null 2>&1; then
        curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
        sudo apt-get install -y nodejs
      else
        echo "Erro: Node.js ^20.19.0 ou >=22.12.0 é obrigatório e 'sudo' não está disponível." >&2
        exit 1
      fi
    else
      echo "Erro: Instale Node.js ^20.19.0 ou >=22.12.0 e execute novamente." >&2
      exit 1
    fi
  fi

  if ! is_node_version_compatible; then
    echo "Erro: versão instalada do Node.js ($(node -v)) permanece incompatível com ^20.19.0 || >=22.12.0." >&2
    exit 1
  fi
  echo "-> Node.js $(node -v) e npm $(npm -v) compatíveis."
}

has_existing_android_udev_rules() {
  local dir
  for dir in "${SYSTEM_UDEV_DIR}" "/usr/lib/udev/rules.d" "${UDEV_DIR}"; do
    [[ -d "${dir}" ]] || continue
    if compgen -G "${dir}/*android*.rules" >/dev/null 2>&1; then
      return 0
    fi
  done
  return 1
}

migrate_legacy_app_udev_rules() {
  local rule_file
  [[ -d "${UDEV_DIR}" ]] || return 0
  shopt -s nullglob
  for rule_file in "${UDEV_DIR}"/*android*.rules "${UDEV_DIR}"/*adb-control-center*.rules; do
    [[ -f "${rule_file}" ]] || continue
    # Nunca alterar regras gerenciadas por pacotes oficiais (dpkg)
    if command -v dpkg >/dev/null 2>&1 && dpkg -S "${rule_file}" >/dev/null 2>&1; then
      continue
    fi
    # Detectar exclusivamente regras criadas anteriormente pelo próprio ADB Control Center
    local is_app_owned=0
    if grep -Eq '# Managed (exclusively )?by adb-control-center' "${rule_file}" 2>/dev/null; then
      is_app_owned=1
    fi
    if [[ "${is_app_owned}" -eq 1 ]] && grep -q '0666' "${rule_file}" 2>/dev/null; then
      echo "-> Migrando regra udev legada insegura (0666) da própria aplicação: ${rule_file}"
      if [[ -w "${rule_file}" || -w "${UDEV_DIR}" ]]; then
        rm -f "${rule_file}"
      elif [[ "${EUID}" -eq 0 ]]; then
        rm -f "${rule_file}"
      elif command -v sudo >/dev/null 2>&1; then
        sudo rm -f "${rule_file}" || true
      fi
    fi
  done
  shopt -u nullglob
}

configure_android_udev() {
  local app_rule_file="${UDEV_DIR}/51-adb-control-center-android.rules"

  # Primeiro migrar regras antigas inseguras comprovadamente criadas pela própria aplicação
  migrate_legacy_app_udev_rules

  # Nunca sobrescrever regras existentes (oficiais ou configuradas pelo usuário)
  if has_existing_android_udev_rules; then
    echo "-> Regras udev para Android já presentes no sistema; mantendo regras existentes sem sobrescrita."
  else
    echo "-> Aplicando regras udev específicas por fabricante Android (menor privilégio: MODE=0660, plugdev, uaccess)..."
    local rule_content
    rule_content='# Managed exclusively by adb-control-center
# Specific Android USB vendor rules following least privilege (0660 + plugdev + uaccess)
SUBSYSTEM=="usb", ATTR{idVendor}=="18d1", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="04e8", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="2717", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="22b8", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="0bb4", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="12d1", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="0fce", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="1004", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="2a70", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="22d9", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="2d95", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="0b05", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="19d2", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="17ef", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="0e8d", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="05c6", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="2ae5", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="2b4c", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="0489", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="1ebf", MODE="0660", GROUP="plugdev", TAG+="uaccess"
'
    if [[ -w "${UDEV_DIR}" ]] || mkdir -p "${UDEV_DIR}" 2>/dev/null; then
      printf '%s' "${rule_content}" > "${app_rule_file}"
      chmod 0644 "${app_rule_file}" || true
    elif run_privileged bash -c "mkdir -p '${UDEV_DIR}' && cat > '${app_rule_file}' && chmod 0644 '${app_rule_file}'" <<< "${rule_content}"; then
      true
    else
      echo "Aviso: não foi possível gravar ${app_rule_file}." >&2
    fi

    if command -v udevadm >/dev/null 2>&1 && [[ "${UDEV_DIR}" == "/etc/udev/rules.d" ]]; then
      run_privileged udevadm control --reload-rules >/dev/null 2>&1 || true
      run_privileged udevadm trigger --subsystem-match=usb >/dev/null 2>&1 || true
    fi
  fi

  if [[ "${ADB_CC_SKIP_SYSTEM_PACKAGES:-0}" != "1" ]] && getent group plugdev >/dev/null 2>&1; then
    if ! id -nG "${USER}" | grep -qw plugdev; then
      run_privileged usermod -aG plugdev "${USER}" >/dev/null 2>&1 || true
    fi
  fi
}

stop_existing_instance() {
  if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
    systemctl --user stop "${APP_SLUG}.service" >/dev/null 2>&1 || true
  fi
  if command -v pkill >/dev/null 2>&1; then
    pkill -f "${APP_DIR}/server.ts" >/dev/null 2>&1 || true
  fi
}

pick_available_port() {
  node -e '
    const net = require("net");
    const start = Number(process.argv[1]) || 3040;
    const host = "127.0.0.1";
    function check(p) {
      return new Promise((resolve) => {
        const s = net.createServer();
        s.once("error", () => resolve(false));
        s.once("listening", () => s.close(() => resolve(true)));
        s.listen(p, host);
      });
    }
    (async () => {
      for (let p = start; p <= Math.min(65535, start + 60); p++) {
        if (await check(p)) {
          process.stdout.write(String(p));
          process.exit(0);
        }
      }
      process.exit(1);
    })();
  ' "$1"
}

verify_installed_engines_compatibility() {
  node -e '
    const fs = require("fs");
    const path = require("path");
    const [curMaj, curMin, curPat] = process.versions.node.split(".").map(Number);

    function satisfiesPart(part) {
      part = part.trim();
      if (!part) return true;
      const m = part.match(/^(>=|>|<=|<|\^)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/);
      if (!m) return true; // ignore complex non-standard expressions safely
      const op = m[1] || ">=";
      const maj = Number(m[2]);
      const min = Number(m[3] || 0);
      const pat = Number(m[4] || 0);
      const cmp = curMaj !== maj ? curMaj - maj : curMin !== min ? curMin - min : curPat - pat;
      if (op === ">=") return cmp >= 0;
      if (op === ">") return cmp > 0;
      if (op === "<=") return cmp <= 0;
      if (op === "<") return cmp < 0;
      if (op === "^") return curMaj === maj && cmp >= 0;
      return true;
    }

    function satisfiesRange(range) {
      return String(range)
        .split("||")
        .some((branch) => branch.trim().split(/\s+/).every(satisfiesPart));
    }

    const rootPkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    if (rootPkg.engines && rootPkg.engines.node && !satisfiesRange(rootPkg.engines.node)) {
      console.error(`Incompatibilidade com package.json engines.node (${rootPkg.engines.node}) vs ${process.version}`);
      process.exit(1);
    }

    const nmDir = path.resolve("node_modules");
    if (fs.existsSync(nmDir)) {
      const scanDirs = [];
      for (const entry of fs.readdirSync(nmDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        if (entry.name.startsWith("@")) {
          const scopeDir = path.join(nmDir, entry.name);
          for (const sub of fs.readdirSync(scopeDir, { withFileTypes: true })) {
            if (sub.isDirectory()) scanDirs.push(path.join(scopeDir, sub.name));
          }
        } else {
          scanDirs.push(path.join(nmDir, entry.name));
        }
      }
      for (const pkgDir of scanDirs) {
        const pkgFile = path.join(pkgDir, "package.json");
        if (!fs.existsSync(pkgFile)) continue;
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
          if (pkg.engines && pkg.engines.node && !satisfiesRange(pkg.engines.node)) {
            console.error(`Dependência incompatível: ${pkg.name} exige Node ${pkg.engines.node}, atual ${process.version}`);
            process.exit(1);
          }
        } catch {}
      }
    }
  '
}

# 1. Validar e instalar dependências de sistema + Node.js + udev
install_system_packages
install_nodejs_if_needed
configure_android_udev

# 2. Preparar diretórios locais
mkdir -p "${INSTALL_ROOT}" "${DATA_DIR}" "${CACHE_DIR}" "${BIN_DIR}" "${DESKTOP_DIR}" "${ICON_DIR}" "${SYSTEMD_USER_DIR}"

# Parar instância prévia do ADB Control Center antes de verificar porta e atualizar arquivos
stop_existing_instance

# 3. Obter código-fonte via Git sem criar commits artificiais nem sujar permissões
rm -rf "${APP_DIR}"
if [[ -d "${CANDIDATE_SOURCE_DIR}/.git" && -f "${CANDIDATE_SOURCE_DIR}/package.json" && -f "${CANDIDATE_SOURCE_DIR}/server.ts" ]]; then
  echo "-> Clonando repositório Git local limpo para ${APP_DIR}..."
  git clone --no-hardlinks --branch "${DEFAULT_BRANCH}" "${CANDIDATE_SOURCE_DIR}" "${APP_DIR}"
  git -C "${APP_DIR}" remote set-url origin "${DEFAULT_REPO_URL}"
else
  echo "-> Clonando ${DEFAULT_REPO_URL} (branch ${DEFAULT_BRANCH}) para ${APP_DIR}..."
  git clone --branch "${DEFAULT_BRANCH}" --single-branch "${DEFAULT_REPO_URL}" "${APP_DIR}"
fi

cd "${APP_DIR}"

# Garantir árvore Git limpa antes da instalação de dependências
if [[ -d "${APP_DIR}/.git" ]]; then
  DIRTY_BEFORE="$(git status --porcelain)"
  if [[ -n "${DIRTY_BEFORE}" ]]; then
    echo "Erro: árvore Git local possui alterações pendentes em ${APP_DIR}:" >&2
    echo "${DIRTY_BEFORE}" >&2
    exit 1
  fi
fi

# 4. Instalar dependências de forma reproduzível mediante lockfile
echo "-> Instalando dependências de forma reproduzível..."
if [[ "${ADB_CC_SKIP_NPM_INSTALL:-0}" == "1" && -d "${CANDIDATE_SOURCE_DIR}/node_modules" ]]; then
  echo "-> Reaproveitando node_modules de origem em modo de teste offline..."
  cp -a "${CANDIDATE_SOURCE_DIR}/node_modules" "${APP_DIR}/node_modules"
elif [[ -f "package-lock.json" ]]; then
  npm ci --no-audit --no-fund
elif [[ -f "bun.lock" ]] && command -v bun >/dev/null 2>&1; then
  bun install --frozen-lockfile
else
  echo "Erro: nenhum lockfile compatível (package-lock.json ou bun.lock com bun) encontrado para instalação reproduzível." >&2
  exit 1
fi

echo "-> Validando compatibilidade efetiva do Node.js com todas as dependências..."
verify_installed_engines_compatibility

echo "-> Validando TypeScript (lint) e compilando build de produção..."
npm run lint
npm run build
if [[ ! -f "${APP_DIR}/dist/index.html" ]]; then
  echo "Erro: build falhou; dist/index.html não foi gerado." >&2
  exit 1
fi

# Confirmar que arquivos gerados (node_modules, dist) mantêm árvore Git 100% limpa
if [[ -d "${APP_DIR}/.git" ]]; then
  DIRTY_AFTER="$(git status --porcelain)"
  if [[ -n "${DIRTY_AFTER}" ]]; then
    echo "Erro: a instalação gerou alterações não ignoradas no repositório Git:" >&2
    echo "${DIRTY_AFTER}" >&2
    exit 1
  fi
  echo "-> Árvore Git verificada: limpa."
fi

# 5. Detectar conflito de porta e escolher porta livre (padrão 3040)
SELECTED_PORT="$(pick_available_port "${PREFERRED_PORT}")" || {
  echo "Erro: não foi possível encontrar nenhuma porta livre a partir de ${PREFERRED_PORT}." >&2
  exit 1
}
if [[ "${SELECTED_PORT}" != "${PREFERRED_PORT}" ]]; then
  echo "-> Aviso: porta ${PREFERRED_PORT} já está ocupada por outro processo; selecionada porta alternativa ${SELECTED_PORT}."
else
  echo "-> Porta ${SELECTED_PORT} disponível e selecionada."
fi
printf '%s' "${SELECTED_PORT}" > "${DATA_DIR}/runtime-port"

# 6. Instalar ícone e desinstalador fora da árvore Git do app
cp "${APP_DIR}/public/icon.svg" "${ICON_DIR}/${APP_SLUG}.svg"
cp "${APP_DIR}/scripts/uninstall-ubuntu.sh" "${INSTALL_ROOT}/uninstall.sh"
chmod +x "${INSTALL_ROOT}/uninstall.sh"
ln -sf "${INSTALL_ROOT}/uninstall.sh" "${BIN_DIR}/${APP_SLUG}-uninstall"

# 7. Iniciar servidor ADB local
if command -v adb >/dev/null 2>&1; then
  adb start-server >/dev/null 2>&1 || true
fi

# 8. Configurar serviço systemd --user sincronizado com SELECTED_PORT
NODE_BIN="$(command -v node)"
NODE_BIN_DIR="$(dirname "${NODE_BIN}")"

cat > "${SYSTEMD_USER_DIR}/${APP_SLUG}.service" <<EOF
[Unit]
Description=ADB Control Center Local Server
After=network.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
Environment=PATH=${NODE_BIN_DIR}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=NODE_ENV=production
Environment=PORT=${SELECTED_PORT}
Environment=ADB_CC_HOST=127.0.0.1
Environment=ADB_CC_LOCAL_ONLY=1
Environment=ADB_CC_DATA_DIR=${DATA_DIR}
Environment=ADB_CC_MANAGED_BY_SYSTEMD=1
Environment=ADB_CC_SYSTEMD_SERVICE=${APP_SLUG}.service
ExecStart=${NODE_BIN} --import tsx ${APP_DIR}/server.ts
KillMode=process
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
EOF

# 9. Criar lançador silencioso e atalho .desktop sincronizados com SELECTED_PORT
cat > "${BIN_DIR}/${APP_SLUG}" <<EOF
#!/usr/bin/env bash
set -euo pipefail

PORT="${SELECTED_PORT}"
if [[ -f "${DATA_DIR}/runtime-port" ]]; then
  PORT="\$(tr -d '[:space:]' < "${DATA_DIR}/runtime-port")"
fi
URL="http://127.0.0.1:\${PORT}"

if command -v systemctl >/dev/null 2>&1 && systemctl --user is-enabled "${APP_SLUG}.service" >/dev/null 2>&1; then
  systemctl --user start "${APP_SLUG}.service" || true
else
  if ! curl -sf "\${URL}/api/health" >/dev/null 2>&1; then
    cd "${APP_DIR}"
    nohup env PATH="${NODE_BIN_DIR}:\${PATH}" NODE_ENV=production PORT="\${PORT}" ADB_CC_HOST=127.0.0.1 ADB_CC_LOCAL_ONLY=1 ADB_CC_DATA_DIR="${DATA_DIR}" ADB_CC_ALLOW_SELF_RESTART=1 "${NODE_BIN}" --import tsx "${APP_DIR}/server.ts" >>"${DATA_DIR}/server.log" 2>&1 &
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

# 10. Iniciar aplicação e validar obrigatoriamente serviço + /api/health
SERVICE_MODE="standalone"
if [[ "${ADB_CC_DISABLE_SYSTEMD:-0}" != "1" ]] && command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  systemctl --user daemon-reload
  systemctl --user enable "${APP_SLUG}.service"
  systemctl --user restart "${APP_SLUG}.service"
  SERVICE_MODE="systemd"
else
  nohup env PATH="${NODE_BIN_DIR}:${PATH}" NODE_ENV=production PORT="${SELECTED_PORT}" ADB_CC_HOST=127.0.0.1 ADB_CC_LOCAL_ONLY=1 ADB_CC_DATA_DIR="${DATA_DIR}" ADB_CC_ALLOW_SELF_RESTART=1 ADB_CC_DISABLE_UPDATER_SCHEDULER="${ADB_CC_DISABLE_UPDATER_SCHEDULER:-0}" "${NODE_BIN}" --import tsx "${APP_DIR}/server.ts" >"${DATA_DIR}/server.log" 2>&1 &
fi

HEALTH_URL="http://127.0.0.1:${SELECTED_PORT}/api/health"
HEALTH_OK=0
HEALTH_PAYLOAD=""

for _ in $(seq 1 40); do
  if HEALTH_PAYLOAD="$(curl -sf "${HEALTH_URL}" 2>/dev/null)"; then
    if node -e '
      const data = JSON.parse(process.argv[1]);
      const expectedPort = Number(process.argv[2]);
      process.exit(
        data &&
          data.ok === true &&
          data.service === "adb-control-center" &&
          Number.isInteger(data.port) &&
          data.port === expectedPort &&
          Number.isInteger(data.pid) &&
          data.pid > 0 &&
          typeof data.commit === "string" &&
          data.commit.length > 0
          ? 0
          : 1
      );
    ' "${HEALTH_PAYLOAD}" "${SELECTED_PORT}" >/dev/null 2>&1; then
      HEALTH_OK=1
      break
    fi
  fi
  sleep 0.5
done

if [[ "${HEALTH_OK}" -ne 1 ]]; then
  echo "ERRO: O servidor não respondeu de forma saudável em ${HEALTH_URL}." >&2
  if [[ "${SERVICE_MODE}" == "systemd" ]]; then
    systemctl --user status "${APP_SLUG}.service" --no-pager >&2 || true
    journalctl --user -u "${APP_SLUG}.service" -n 40 --no-pager >&2 || true
  elif [[ -f "${DATA_DIR}/server.log" ]]; then
    cat "${DATA_DIR}/server.log" >&2 || true
  fi
  exit 1
fi

if [[ "${SERVICE_MODE}" == "systemd" ]]; then
  if ! systemctl --user is-active "${APP_SLUG}.service" >/dev/null 2>&1; then
    echo "ERRO: O serviço systemd --user ${APP_SLUG}.service não permaneceu ativo." >&2
    systemctl --user status "${APP_SLUG}.service" --no-pager >&2 || true
    exit 1
  fi
fi

echo ""
echo "============================================================"
echo "  Instalação concluída e validada com sucesso!"
echo "============================================================"
echo "- URL local                     : http://127.0.0.1:${SELECTED_PORT}"
echo "- Health check                  : ${HEALTH_PAYLOAD}"
echo "- Modo de execução              : ${SERVICE_MODE}"
echo "- Atalho no menu                : ${DESKTOP_DIR}/${APP_SLUG}.desktop"
echo "- Executável silencioso         : ${BIN_DIR}/${APP_SLUG}"
echo "- Desinstalador                 : ${BIN_DIR}/${APP_SLUG}-uninstall (ou bash uninstall.sh)"
echo "- Repositório de atualizações   : ${DEFAULT_REPO_URL} (${DEFAULT_BRANCH})"
echo "- Dados locais                  : ${DATA_DIR}"
echo ""
