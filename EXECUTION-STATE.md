# EXECUTION-STATE.md — ADB Control Center

## Commit Inicial e Origem
- **Repositório oficial:** `https://github.com/pinguelanarosca/Gui-ADB.git`
- **Branch:** `main`
- **Commit remoto verificado via `git ls-remote`:** `86283ff75eb32626e028f50b2d5fd30129359128` (`86283ff`)
- **Observação de ambiente:** O workspace foi importado sem diretório `.git` local; `git ls-remote` confirmou que `86283ff` é o HEAD atual de `main`. Todas as alterações abaixo estão no workspace local (não publicadas no GitHub).

## Estado Atual
- **Fase atual:** Concluído no escopo possível dentro do container (Etapas 1 a 13 executadas).
- **Resultados atuais da campanha de validação:**
  - `npm run lint` (`tsc --noEmit`): **aprovado (0 erros)**
  - `npm test`: **54/54 testes aprovados** (0 falhas, ~48.3s)
  - `npm run build` (`vite build`): **aprovado** (`dist/index.html` + assets gerados)
  - `npm audit --omit=dev`: **0 vulnerabilidades** (`package-lock.json` gerado)
  - `bash -n install.sh uninstall.sh scripts/*.sh`: **sintaxe válida**
  - **Smoke HTTP + Persistência + `dist/`:** aprovado (`LIVE_HTTP_PERSISTENCE_SMOKE_OK` em `127.0.0.1` efêmero com reload de `LocalStore`)

## Etapas Concluídas
- [x] **Etapa 1:** Confirmação da base (`86283ff`), remoção de `bun.lock`, padronização `npm` com `package-lock.json`, `allowedHosts: true as const` no Vite e `.env.example`.
- [x] **Etapa 2:** Criação e atualização contínua de `EXECUTION-STATE.md`.
- [x] **Etapa 3:** Segurança de caminhos Android fail-closed (`safety.ts`, `runner.ts`, TOCTOU/symlink/colisão, aliases por `userId`, proteção `/storage/enc_emulated`, `/mnt/pass_through`, `/mnt/androidwritable`, `/mnt/installer`).
- [x] **Etapa 4:** Dois modos explícitos de instalação múltipla de APKs: **APKs Independentes** (`/apps/install-independent` na fila `app_install` com staging isolado) vs **Split APKs** (`/apps/install-multiple` com validação e ordenação `base.apk` + Splits).
- [x] **Etapa 5:** Identificadores persistentes `itemId`, `resultStatus` (`success`, `confirmed_failure`, `unexecuted`, `unknown_result`), reconciliação segura (`partial` vs `failed`), reexecução seletiva por `itemId` e guarda explícita para itens destrutivos `unknown_result`.
- [x] **Etapa 6:** Contrato estrito de `/api/health` e `probeHealth` (HTTP 200, `ok: true`, `service`, `port`, `pid`, `commit`, `forbidPid`, `expectedPid`), alinhado no `install-ubuntu.sh` e `homologate-ubuntu.sh`.
- [x] **Etapa 7:** Handshake de prontidão (`readyFile`), locks PID-aware em disco (`updater-apply.lock`, `updater-supervisor.lock`), unidade `systemd --user` (`KillMode=process`), escopo isolado `systemd-run --user --scope` e rollback seguro com limpeza de `runtimeCopyDir`.
- [x] **Etapa 8:** Suíte de regressão expandida (`apkSplit.test.ts`, `operationQueue.test.ts`, `api.test.ts`, `gitUpdater.test.ts`, `supervisor.test.ts`).
- [x] **Etapa 9:** Completude funcional UI/backend em `AppsView`, `UsersView`, `CleanerView`, `FilesView`, `StorageView`, `PermissionsView`, `ProcessesView`, `AdvancedSettingsView`, `ScrcpyView`, `DiagnosticsView`, `BackupView` + testes em `parsers.test.ts`, `runner.test.ts`, `scrcpy/manager.test.ts` e `api.test.ts`.
- [x] **Etapa 10:** Documentação consolidada (`REQUIREMENTS-COVERAGE.md` granular `REQ-001`..`REQ-030`, `README.md`, `docs/TECHNICAL_ARCHITECTURE.md`, `docs/VALIDATION_MATRIX.md`).
- [x] **Etapa 11:** Script não destrutivo de homologação Ubuntu (`scripts/homologate-ubuntu.sh`).
- [x] **Etapas 12–13:** Campanha integral executada (`lint`, `test` 54/54, `build`, `audit`, `bash -n`, smoke HTTP/persistência) e registro de limitações reais do container.

## Arquivos Criados e Modificados
- **Criados:** `.env.example`, `EXECUTION-STATE.md`, `README.md`, `package-lock.json`, `server/adb/apkSplit.ts`, `server/adb/apkSplit.test.ts`, `server/scrcpy/manager.test.ts`, `scripts/homologate-ubuntu.sh`
- **Removidos:** `bun.lock`
- **Modificados:**
  - Infra/Build/Docs: `vite.config.ts`, `REQUIREMENTS-COVERAGE.md`, `docs/TECHNICAL_ARCHITECTURE.md`, `docs/VALIDATION_MATRIX.md`, `scripts/install-ubuntu.sh`
  - Backend: `server.ts`, `server/app.ts`, `server/types.ts`, `server/adb/safety.ts`, `server/adb/parsers.ts`, `server/adb/runner.ts`, `server/scrcpy/manager.ts`, `server/queue/operationQueue.ts`, `server/updater/supervisor.ts`, `server/updater/gitUpdater.ts`
  - Testes: `server/adb/safety.test.ts`, `server/adb/parsers.test.ts`, `server/adb/runner.test.ts`, `server/queue/operationQueue.test.ts`, `server/api.test.ts`, `server/updater/supervisor.test.ts`, `server/updater/gitUpdater.test.ts`
  - Frontend: `src/types/adb.ts`, `src/api/client.ts`, `src/App.tsx`, `src/views/AppsView.tsx`, `src/views/UsersView.tsx`, `src/views/CleanerView.tsx`, `src/views/FilesView.tsx`, `src/views/StorageView.tsx`, `src/views/PermissionsView.tsx`, `src/views/ProcessesView.tsx`, `src/views/AdvancedSettingsView.tsx`, `src/views/ScrcpyView.tsx`, `src/views/DiagnosticsView.tsx`, `src/views/BackupView.tsx`, `src/views/BatchOpsView.tsx`, `src/views/HistoryView.tsx`

## Bloqueios e Limitações Reais do Ambiente (Container)
- **Ausência de `adb`, `scrcpy` e hardware Android físico/emulador:** Verificado no container (`NO_ADB`, `NO_SCRCPY`); validações de dispositivo (`V1`/`V2`) dependem de homologação em Ubuntu Desktop com `bash scripts/homologate-ubuntu.sh`.
- **Ausência de daemon `systemd --user` ativo no container:** Fluxos do instalador e do supervisor isolado foram testados com processos OS reais, HTTP real e sandbox bash, ficando o ciclo com `systemctl --user` real para execução no Ubuntu.
- **Ausência de Playwright/Chromium headless no container:** Verificado no container (`NO_HEADLESS_BROWSER`); a UI React foi validada via `tsc --noEmit`, `vite build` e smoke HTTP servindo `dist/index.html`, mas sem renderização interativa em browser headless (`REQ-030`).

## Próxima Ação Objetiva (Em Ubuntu Desktop Real)
1. Executar `bash install.sh` em Ubuntu Desktop ou validar instalação existente com `bash scripts/homologate-ubuntu.sh` com um smartphone Android conectado via Depuração USB.
2. Realizar a homologação manual das operações destrutivas documentada em `docs/VALIDATION_MATRIX.md` (Seção 3).
