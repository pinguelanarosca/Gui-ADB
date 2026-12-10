# Arquitetura Técnica — ADB Control Center

## 1. Visão Geral

O **ADB Control Center** é uma plataforma local de administração avançada para dispositivos Android via ADB (`Android Debug Bridge`) e `scrcpy`, projetada prioritariamente para Ubuntu Desktop sem exigir privilégios administrativos (`root`) no host ou no smartphone.

- **Frontend**: React 19 + TypeScript + Tailwind CSS v4.
- **Backend Local**: Node.js + Express (`server.ts`), servindo a SPA compilada (`dist/`) em produção ou Vite Middleware em desenvolvimento.
- **Comunicação em Tempo Real**: Server-Sent Events (`/api/events` e `/api/devices/:serial/logcat/stream`) para fila assíncrona, progresso de atualizações e Logcat.
- **Persistência Local**: Armazenamento atômico em JSON (`data/adb-control-center.json` ou `ADB_CC_DATA_DIR`) para configurações, favoritos do terminal, histórico de comandos, histórico de operações com metadados de reversão e histórico de atualizações.

---

## 2. Segurança e Isolamento de Rede

1. **Vínculo Estrito em Loopback**: Na instalação desktop Ubuntu (serviço `systemd --user` e lançador local), o backend vincula-se exclusivamente a `127.0.0.1:3040` (`ADB_CC_HOST=127.0.0.1`, `PORT=3040`) e aplica verificação de endereço de origem (`ADB_CC_LOCAL_ONLY=1`), bloqueando qualquer acesso remoto da rede local ou externa.
2. **Prevenção de Injeção de Comandos**: Todas as chamadas a `adb`, `scrcpy` e `git` utilizam `child_process.execFile` ou `spawn` com `shell: false` e arrays de argumentos validados. O Terminal ADB integrado rejeita metacaracteres de shell (`;`, `|`, `&`, `$`, `` ` ``, `>`, `<`).
3. **Confinamento de Caminhos**: Transferências (`adb push/pull`), exportações de APKs, gravações do `scrcpy` e exclusões de limpeza passam por normalização `path.resolve` com validação de prefixo e lista de diretórios proibidos.
4. **Proteção de Componentes Críticos**: `server/adb/safety.ts` mantém o catálogo de pacotes essenciais do sistema (`android`, `com.android.systemui`, `com.android.settings`, `com.google.android.gms`, launchers OEM, etc.), bloqueando desinstalação ou limpeza de dados acidental.

---

## 3. Camada Centralizada ADB & Fila Assíncrona

- **`server/adb/runner.ts`**: Centraliza detecção de binários (`adb`, `scrcpy`, `git`), listagem USB/Wi-Fi (`adb devices -l`), pareamento sem fio (`adb pair` / `adb connect`), detecção dinâmica de capacidades por `sdkLevel` e interface OEM (`MIUI/HyperOS`, `OneUI`, `Pixel/AOSP`, etc.), telemetria de bateria/RAM/armazenamento, listagem por usuário (`--user <id>`), inspeção de permissões, análise de armazenamento (arquivos grandes + duplicados via `md5sum`), configurações avançadas e captura instantânea (`screencap -p`).
- **`server/queue/operationQueue.ts`**: Executa lotes item a item de forma assíncrona, emite progresso em tempo real, suporta cancelamento de operações pendentes/ativas e registra payloads reversíveis (`cmd package install-existing`, `pm enable`, `pm grant/revoke`, restauração de `settings` e `wm`) para reversão em um clique no módulo **Histórico e Restauração**.

---

## 4. Atualizador Automático Integrado via Git (`server/updater/gitUpdater.ts`)

Pipeline autônomo completo: **detectar → baixar em staging → atualizar dependências → compilar → validar → aguardar ADB → preservar backup → instalar → reiniciar**.

### Fluxo de Confiabilidade e Rollback

1. **Verificação Automática e Periódica**: Habilitado por padrão (`autoUpdateEnabled: true`), verifica na inicialização e conforme intervalo configurável (`checkIntervalMinutes`), comparando `git rev-parse HEAD` com `<remote>/<branch>` independentemente de mudança na versão do `package.json`.
2. **Proteção de Alterações Locais**: Verifica `git status --porcelain`; caso existam alterações locais não versionadas, aborta silenciosamente a substituição e alerta na interface.
3. **Ambiente Isolado (Staging)**: Extrai o commit remoto para `.updater-staging/`, detecta alterações em `package.json`/`package-lock.json` para rodar `npm ci`/`npm install`, executa `npm run build` e valida os artefatos gerados antes de tocar na instalação ativa.
4. **Drenagem de Operações ADB**: Se houver operações ADB ativas ou na fila (`opQueue.getActiveCount() > 0`), entra no estado `waiting_adb` e aguarda `opQueue.waitUntilIdle()` antes de instalar e reiniciar.
5. **Preservação de Dados & Rollback Automático**: Copia a última versão funcional para `.updater-backup/` preservando `data/` (configurações, histórico e favoritos). Caso a instalação ou a inicialização da nova versão falhe, executa `performRollback()` restaurando os arquivos e o commit anterior automaticamente.
6. **Reinicialização Autônoma sem Terminal**: Em Ubuntu com `systemd --user` (`ADB_CC_MANAGED_BY_SYSTEMD=1`), encerra o processo limpo após validação para que o `systemd` reinicie a nova versão automaticamente, ou reinicia em processo desacoplado (`detached: true`) sem abrir janela de terminal.
7. **Repositório Oficial Padrão**: Configurado por padrão para `https://github.com/pinguelanarosca/Gui-ADB.git` (branch `main`), tanto no armazenamento inicial (`server/storage.ts`) quanto no instalador Ubuntu.

---

## 5. Instalador e Desinstalador Automatizados para Ubuntu

- **Instalador (`install.sh` / `scripts/install-ubuntu.sh`)**:
  - Instala pacotes de sistema ausentes via `apt-get` (`android-tools-adb`, `scrcpy`, `git`, `curl`, `rsync`, `ca-certificates`) e `Node.js 20 LTS` quando ausente ou inferior à versão 20.
  - Configura regras `udev` (`/etc/udev/rules.d/51-android.rules`) e adiciona o usuário ao grupo `plugdev` para acesso USB sem `root`.
  - Copia ou clona o código para `~/.local/share/adb-control-center/app`, configura o remoto `origin` como `https://github.com/pinguelanarosca/Gui-ADB.git`, executa `npm ci`/`npm install` e `npm run build`.
  - Instala o ícone SVG, o atalho `.desktop` no menu de aplicativos, os comandos `~/.local/bin/adb-control-center` e `~/.local/bin/adb-control-center-uninstall`, e o serviço `systemd --user` vinculado a `127.0.0.1:3040`.
  - Inicia `adb start-server` e o serviço da aplicação, validando `/api/health` ao final.
- **Desinstalador (`uninstall.sh` / `scripts/uninstall-ubuntu.sh`)**:
  - Interrompe e desabilita o serviço `systemd --user` e processos do servidor em execução.
  - Remove serviço, atalho `.desktop`, ícone, executáveis em `~/.local/bin`, temporários em `/tmp/adb-control-center-uploads` e todo o diretório `~/.local/share/adb-control-center` (suporta `--keep-data` para preservar `data/` e `--all`/`--purge-system` para remover a regra `udev` gerenciada).

