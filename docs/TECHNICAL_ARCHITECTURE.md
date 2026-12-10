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
3. **Ambiente Isolado (Staging)**: Extrai o commit remoto para `.updater-staging/`, detecta alterações em `package.json`, `package-lock.json` ou `bun.lock` para rodar instalação reproduzível (`npm ci` ou `bun install --frozen-lockfile`), executa `npm run build` e valida os artefatos gerados antes de tocar na instalação ativa.
4. **Drenagem de Operações ADB**: Se houver operações ADB ativas ou na fila (`opQueue.getActiveCount() > 0`), entra no estado `waiting_adb` e aguarda `opQueue.waitUntilIdle()` antes de instalar e reiniciar.
5. **Backup Integral & Supervisor Externo (`server/updater/supervisor.ts`)**: Copia a última versão funcional (código, `dist/` e `node_modules/` quando há alteração de dependências) para `.updater-backup/` preservando `data/`. Ao reiniciar (`systemd --user` ou processo desacoplado), um supervisor externo aguarda o encerramento do processo antigo, inicia a nova versão e consulta `/api/health` verificando `ok === true` e correspondência exata com `toCommit`.
6. **Rollback Completo & Proteção Anti-Loop**: Caso o novo processo encerre prematuramente, falhe no timeout ou retorne commit divergente em `/api/health`, o supervisor restaura código, `dist/`, `node_modules/` anteriores e `git reset --hard <fromCommit>`, reinicia a versão funcional anterior validando `/api/health` e registra o commit falho em `failedCommits` (`LocalStore`) para impedir ciclos infinitos de atualização/rollback.
7. **Repositório Oficial Padrão**: Configurado exclusivamente por padrão para `https://github.com/pinguelanarosca/Gui-ADB.git` (branch `main`), tanto no armazenamento inicial (`server/storage.ts`) quanto no instalador Ubuntu.

---

## 5. Instalador, Portas e Desinstalador para Ubuntu

- **Portas & Sincronização (`server/network/portManager.ts`)**:
  - Porta padrão desktop: **3040** (`127.0.0.1:3040`).
  - Antes da instalação, verifica disponibilidade TCP real em `127.0.0.1` e seleciona automaticamente a próxima porta livre (`3041..3100`) em caso de conflito com outro serviço.
  - Persiste a porta escolhida em `data/runtime-port` e mantém sincronizados serviço `systemd --user`, lançador `~/.local/bin/adb-control-center`, backend (`server.ts`) e verificações do supervisor/atualizador.
- **Instalador (`install.sh` / `scripts/install-ubuntu.sh`)**:
  - Instala pacotes de sistema (`android-tools-adb`, `scrcpy`, `git`, `curl`, `ca-certificates` e `android-sdk-platform-tools-common` quando disponível no `apt`) e valida compatibilidade estrita do Node.js com `engines.node` (`^20.19.0 || >=22.12.0`), instalando Node.js 22 LTS se necessário e validando as dependências após a instalação.
  - Aplica regras `udev` com menor privilégio: nunca sobrescreve regras existentes (`51-android.rules` de pacotes ou usuário); somente quando ausentes, grava `/etc/udev/rules.d/51-adb-control-center-android.rules` com IDs de fabricantes Android específicos (`MODE="0660", GROUP="plugdev", TAG+="uaccess"`).
  - Obtém o código via `git clone` limpo sem criar commits artificiais nem alterar permissões de scripts versionados, instala via `npm ci` (`package-lock.json`) ou `bun install --frozen-lockfile` (`bun.lock`), executa `npm run lint` e `npm run build` e verifica árvore Git limpa (`git status --porcelain`).
  - Só conclui com sucesso após validar o serviço ativo e `GET /api/health` retornando `ok: true` na porta configurada.
- **Desinstalador (`uninstall.sh` / `scripts/uninstall-ubuntu.sh`)**:
  - Interrompe e desabilita serviço `systemd --user` e processos do servidor/supervisor da aplicação, preservando dependências compartilhadas (`adb`, `scrcpy`, `git`, `nodejs` e regras `udev` não exclusivas).
  - Remove serviço, executáveis, `.desktop`, ícone, cache, `/tmp/adb-control-center-uploads`, regra `udev` exclusiva da aplicação (`51-adb-control-center-android.rules`) e `~/.local/share/adb-control-center` (suporta `--keep-data` para preservar `data/`), validando ausência de resíduos ao final.


