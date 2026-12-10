# Arquitetura Técnica — ADB Control Center

## 1. Visão Geral

O **ADB Control Center** é uma plataforma local de administração avançada para dispositivos Android via ADB (`Android Debug Bridge`) e `scrcpy`, projetada prioritariamente para Ubuntu Desktop sem exigir privilégios administrativos (`root`) no host ou no smartphone.

- **Frontend**: React 19 + TypeScript + Tailwind CSS v4 (16 módulos operacionais incluindo Backup e Restauração).
- **Backend Local**: Node.js + Express (`server.ts` + fábrica testável `server/app.ts`), servindo a SPA compilada (`dist/`) em produção ou Vite Middleware em desenvolvimento.
- **Comunicação em Tempo Real**: Server-Sent Events (`/api/events` e `/api/devices/:serial/logcat/stream`) para fila assíncrona, estado de pausa, progresso de atualizações e Logcat.
- **Persistência Local**: Armazenamento atômico em JSON (`data/adb-control-center.json` ou `ADB_CC_DATA_DIR`) para configurações, favoritos do terminal, histórico de comandos, histórico de operações (`queuedItems` para reexecução e metadados de reversão) e histórico de atualizações.

---

## 2. Segurança e Isolamento de Rede

1. **Vínculo em Loopback e Proteção HTTP Local (`/api/*`)**: Na instalação desktop Ubuntu (serviço `systemd --user` e lançador local), o backend vincula-se exclusivamente a `127.0.0.1:3040` (`ADB_CC_HOST=127.0.0.1`, `PORT=3040`, `ADB_CC_LOCAL_ONLY=1`). O middleware em `server/app.ts` rejeita com HTTP `403` conexões não-loopback, cabeçalhos `Host` estranhos (anti-DNS rebinding), requisições `Sec-Fetch-Site: cross-site` e cabeçalhos `Origin`/`Referer` cross-origin em métodos mutantes.
2. **Prevenção de Injeção de Comandos e Quoting POSIX**: Todas as chamadas a `adb`, `scrcpy` e `git` utilizam `child_process.execFile` ou `spawn` com `shell: false`. Argumentos encaminhados ao shell interno do Android (`ls`, `mkdir`, `mv`, `cp`, `rm`, `head`, `md5sum`, `sha256sum`, `du`, `find`, `settings put`, `pm create-user`, `sh -c`) são encapsulados por `quotePosixShellArg` e validados por `isSafeAndroidPath` e `isSafeUserName`. O Terminal ADB integrado rejeita metacaracteres (`;`, `|`, `&`, `$`, `` ` ``, `>`, `<`, `(`, `)`, `\`, `\r`, `\n`).
3. **Confinamento de Caminhos e Uploads**: Transferências (`adb push/pull`), exportações de APKs, bugreports, backups locais (`/api/backups/*` via `isSafeBackupId` e `resolveContainedPath`) e exclusões de limpeza validam prefixo e bloqueiam `..` e raízes protegidas. Erros do `multer` retornam resposta JSON `400` via handler centralizado.
4. **Proteção de Componentes Críticos**: `server/adb/safety.ts` mantém o catálogo de pacotes essenciais (`android`, `com.android.systemui`, `com.android.settings`, `com.google.android.gms`, launchers OEM, etc.), bloqueando desinstalação ou limpeza de dados acidental.

---

## 3. Camada Centralizada ADB, Backup e Fila Assíncrona

- **`server/adb/runner.ts`**: Centraliza detecção de binários (`adb`, `scrcpy`, `git`), pareamento e conexão USB/Wi-Fi, telemetria de bateria/RAM/CPU/rede/térmica, usuários com enriquecimento de `dumpsys user` (incluindo Private Space no Android 15+, Work Profile e Clone), permissões + `appops`, serviços em execução (`dumpsys activity services`), top activity, análise de armazenamento + deduplicação `md5sum`, volumes (`sm list-volumes` + `df`), varredura de limpeza completa (`allPaths` até 5000 itens), pré-visualização truncada de arquivos texto, `bugreport`, `screencap`, e backups locais (`.ab`, snapshots `/sdcard`, pacotes APK e JSON de configurações).
- **`server/queue/operationQueue.ts`**: Reconcilia jobs interrompidos (`running`/`pending`) após reinicializações no construtor, executa lotes item a item com suporte a `pause()`, `resume()`, `cancelJob()`, `retryJob(id, onlyFailed)`, cálculo de ETA (`estimatedRemainingMs`), aborto seguro em desconexão (`device not found`/`offline`), scripts de limpeza sem expansão de glob no host e reversão em um clique (`install-existing`, `enable`, `disable`, `pm grant/revoke`, `settings put`, `wm`, `cmd uimode night`).

---

## 4. Atualizador Automático Integrado via Git (`server/updater/gitUpdater.ts`)

Pipeline autônomo completo: **detectar → baixar em staging → atualizar dependências → compilar → validar → aguardar ADB → preservar backup → instalar → reiniciar**.

### Confiabilidade, Isolamento no systemd e Rollback

1. **Verificação Automática e Proteção Local**: Compara `HEAD` com `<remote>/<branch>` (`https://github.com/pinguelanarosca/Gui-ADB.git`, branch `main`), respeitando `git status --porcelain` via `filterDirtyLines` para nunca sobrescrever alterações locais.
2. **Drenagem ADB e Backup**: Aguarda `opQueue.waitUntilIdle()` antes da troca, e preserva código anterior, `dist/` e `node_modules/` em `.updater-backup/`, mantendo `data/` intacto.
3. **Supervisor Externo Isolado (`server/updater/supervisor.ts` + `server.ts`)**: Copia os arquivos do supervisor para um diretório temporário isolado (`updater-runtime-*`, reutilizando código/dependências da versão anterior em `.updater-backup/` quando disponível) e o inicia em escopo independente via `systemd-run --user --scope` com unidade principal configurada com `KillMode=process` e `Restart=on-failure`, evitando terminação pelo cgroup ou disputa durante `systemctl --user restart`.
4. **Validação Estrita em `/api/health` e Anti-Loop**: `probeHealth` verifica `ok === true`, `service === 'adb-control-center'`, `expectedPort`, `forbidPid`, `expectedPid` e `commit === toCommit`. Em caso de falha, restaura código, dependências, `dist/` e `git reset --hard <fromCommit>`, reinicia a versão anterior validando `/api/health`, registra o commit em `failedCommits` para evitar loops infinitos e remove `runtimeCopyDir` no `finally`.

---

## 5. Instalador, Migração udev, Portas e Desinstalador Ubuntu

- **Portas & Sincronização (`server/network/portManager.ts`)**: Porta padrão `3040` em `127.0.0.1` com detecção de conflito e seleção automática (`3041..3100`), persistida em `data/runtime-port` e sincronizada entre unidade `systemd --user`, lançador e backend.
- **Instalador (`install.sh` / `scripts/install-ubuntu.sh`)**: Valida Node `^20.19.0 || >=22.12.0`, instala dependências do sistema, executa `migrate_legacy_app_udev_rules()` para remover regras antigas `MODE="0666"` comprovadamente marcadas por `# Managed (exclusively)? by adb-control-center` (sem tocar em regras do sistema ou de terceiros), instala regras `MODE="0660", GROUP="plugdev", TAG+="uaccess"` por fabricante quando ausentes, clona sem sujar o Git, compila, gera unidade systemd com `KillMode=process` e só finaliza após validar `GET /api/health`.
- **Desinstalador (`uninstall.sh` / `scripts/uninstall-ubuntu.sh`)**: Encerra serviço e processos da app, suporta `--keep-data`, remove exclusivamente artefatos da aplicação (`51-adb-control-center-android.rules`, unidade systemd, atalho, executáveis, uploads temporários) preservando dependências compartilhadas e regras de terceiros.



