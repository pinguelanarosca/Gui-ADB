# Arquitetura Técnica e Segurança — ADB Control Center

## 1. Visão Geral

O **ADB Control Center** é uma plataforma local de administração avançada para dispositivos Android via ADB (`Android Debug Bridge`) e `scrcpy`, projetada prioritariamente para **Ubuntu Desktop** sem exigir privilégios administrativos (`root`) no host ou no smartphone.

- **Frontend:** React 19 + TypeScript + Tailwind CSS v4 (16 views operacionais reutilizando tema escuro `#090A10` / `#121420`, tabelas densas, seleção múltipla e modais explícitos de confirmação).
- **Backend Local:** Node.js + Express (`server.ts` + fábrica testável `server/app.ts`), servindo o bundle compilado (`dist/`) em produção ou Vite Middleware em desenvolvimento.
- **Comunicação em Tempo Real:** Server-Sent Events (`GET /api/events` e `GET /api/devices/:serial/logcat/stream`) para atualização imediata de fila, estado de pausa, auto-updater e Logcat sem polling cego.
- **Persistência Local:** Armazenamento atômico em JSON (`data/adb-control-center.json` ou `ADB_CC_DATA_DIR`) para configurações, favoritos/histórico do terminal, histórico de atualizações e jobs da fila (`queuedItems` com `itemId` e `resultStatus`).

---

## 2. Segurança Transversal e Invariantes

1. **Vínculo em Loopback e Proteção HTTP Local (`/api/*`):** Na instalação desktop Ubuntu, o backend vincula-se exclusivamente a `127.0.0.1:3040` (`ADB_CC_HOST=127.0.0.1`, `PORT=3040`, `ADB_CC_LOCAL_ONLY=1`). O middleware em `server/app.ts` rejeita com HTTP `403` conexões não-loopback, cabeçalhos `Host` inválidos (anti-DNS rebinding), `Sec-Fetch-Site: cross-site` e cabeçalhos `Origin`/`Referer` cross-origin em métodos mutantes (`POST`, `PUT`, `PATCH`, `DELETE`).
2. **Prevenção de Injeção de Comandos e Quoting POSIX:** Todas as chamadas a `adb`, `scrcpy` e `git` usam `child_process.execFile` ou `spawn` com `shell: false`. Argumentos encaminhados ao shell Android são encapsulados por `quotePosixShellArg` e validados por `isValidDeviceSerial`, `isValidUserId`, `isValidPackageName`, `isValidPermissionName`, `isSafeUserName` e `isSafeAndroidPath`. O Terminal ADB bloqueia `; | & $ \` > < ( ) \`.
3. **Segurança Fail-Closed em Caminhos Android (TOCTOU e Symlinks):** `validateSafeAndroidPath`, `validateDestructiveAndroidPath` e `AdbRunner.probeAndValidateRemotePath` normalizam caminhos, aplicam aliases por `userId` (`/sdcard` ↔ `/storage/emulated/<uid>`), bloqueiam raízes sensíveis (`/storage/enc_emulated`, `/mnt/pass_through`, `/mnt/androidwritable`, `/mnt/installer`, `Android/data`, `Android/obb`) e recusam execução se o probe falhar, expirar (timeout) ou detectar desvio de symlink/pai efetivo.
4. **Confinamento de Backups e Limpeza de Uploads:** Backups em `backups/` e manifestos `.manifests/` são validados via `isSafeBackupId` e `resolveContainedPath`. Uploads multipart (`multer`, limite 1 GB) removem temporários em `finally`, exceto APKs enfileirados em `install-independent` / `reinstall-exported`, que ficam isolados em `<dataDir>/staged-apks` até concluir com `success`.
5. **Proteção de Componentes Essenciais:** `server/adb/safety.ts` cataloga pacotes e processos críticos do sistema (`android`, `com.android.systemui`, `com.android.settings`, `com.google.android.gms`, launchers OEM), bloqueando desinstalação, limpeza destrutiva ou `force-stop` acidental.

---

## 3. Camada Centralizada ADB, Multi-APK, scrcpy e Fila Assíncrona

- **`server/adb/runner.ts` & `server/adb/parsers.ts`:**
  - Detecção de binários (`adb`, `scrcpy`, `git`), capabilities dinâmicas por dispositivo/SDK, enriquecimento de usuários via `dumpsys user` (incluindo Private Space SDK 35+ e MIUI Second Space/XSpace), detalhes de APK (`firstInstallTime`, `lastUpdateTime`, tamanho e contagem de splits), `openAppSettings` e `sendPowerKeyEvent`.
  - Limpeza consciente do `userId` (`apk_leftovers`, `.thumbnails`, `.tmp/.log/.bak`, diretórios vazios com até 5000 `allPaths`) e análise de armazenamento com `categoryBreakdown`, `oldFiles` e verificação de duplicados `SHA-256` (com fallback para `MD5`).
  - Backups com manifestos laterais (`.manifests/<id>.json` + SHA-256), biblioteca de APKs exportados (`GET /api/apps/exported` e `POST /api/devices/:serial/apps/reinstall-exported`) e leitura de snapshots JSON (`GET /api/backups/:id/settings-content`).
- **`server/adb/apkSplit.ts`:** Separa **APKs Independentes** (`POST .../install-independent` na fila `app_install`) de **Split APKs** (`POST .../install-multiple`, validando e ordenando `base.apk` antes dos splits).
- **`server/scrcpy/manager.ts`:** Detecta dinamicamente `--fullscreen`, `--no-audio`, `--no-control`, `--no-clipboard-autosync` e `--lock-video-orientation` vs `--orientation` (v1.x vs v2.x/3.x), gerencia múltiplas sessões simultâneas e confirma encerramento seguro.
- **`server/queue/operationQueue.ts`:** Atribui `itemId` persistente e `resultStatus` (`success`, `confirmed_failure`, `unexecuted`, `unknown_result`), reconcilia jobs interrompidos (`partial` vs `failed`), suporta reexecução seletiva por `itemIds` com bloqueio explícito para itens destrutivos `unknown_result` (salvo `includeUnknownResult: true`), aborta lotes restantes se o aparelho ficar `offline`/`not found` e implementa reversão de operações tecnicamente reversíveis.

---

## 4. Atualizador Git, Supervisor Isolado, Instalador e Homologação Ubuntu

- **Auto-Updater & Supervisor (`server/updater/gitUpdater.ts`, `supervisor.ts`, `server.ts`):**
  - Pipeline: **detectar → staging → dependências → build → validação → aguardar ADB → backup → aplicar → reiniciar**.
  - Locks PID-aware em disco (`updater-apply.lock`, `updater-supervisor.lock`), handshake por `readyFile`, unidade `systemd --user` com `KillMode=process`, escopo isolado `systemd-run --user --scope` e `probeHealth` estrito (`ok: true`, `service === 'adb-control-center'`, `port`, `forbidPid`, `expectedPid`, `commit`).
  - Em falha, restaura código, `node_modules`, `dist/` e commit anterior (`git reset --hard`), registra `failedCommits` anti-loop e remove `runtimeCopyDir`.
- **Instalador, Desinstalador e Homologação (`install.sh`, `uninstall.sh`, `scripts/*.sh`):**
  - Porta padrão `127.0.0.1:3040` (`portManager.ts` com fallback `3041..3100`), migração exclusiva de regras udev legadas `0666` marcadas pela própria app para `0660 + plugdev + uaccess`, validação `bash -n`, `--keep-data` no desinstalador e homologação não destrutiva via `scripts/homologate-ubuntu.sh`.
