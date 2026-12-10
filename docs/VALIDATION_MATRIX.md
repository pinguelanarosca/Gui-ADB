# Matriz de Validação — ADB Control Center

## 1. Módulos Funcionais da Plataforma

| # | Módulo | Mecanismo Real ADB / Sistema | Estado / Validação |
|---|--------|------------------------------|--------------------|
| 1 | Dashboard | `adb devices -l`, `getprop`, `dumpsys battery`, `/proc/meminfo`, `df -k`, `ps -A`, `pm list users`, `screencap -p` | Implementado; exibe estado honesto sem dados fictícios |
| 2 | Aplicativos | `pm list packages -f/-d/-u/-s --user`, `adb install` / `install-multiple` (Split APKs), `pm uninstall`, `pm disable-user/enable`, `install-existing`, `adb pull`, `pm clear`, `am start`/`monkey` | Implementado com proteção de componentes críticos e confirmação por lote |
| 3 | Limpeza e Otimização | `pm trim-caches`, remoção segura (`allPaths` completo sem truncar em 30 itens) de `.thumbnails`, `.tmp/.log/.bak` e pastas vazias em `/sdcard` | Implementado; validado em `runner.test.ts` e `operationQueue.test.ts` |
| 4 | Armazenamento | `du -d 1 -k`, `find ... stat`, deduplicação `md5sum`, `sm list-volumes` + `df -k` e exclusão em lote | Implementado com limites explícitos do Android 11+ (Scoped Storage) |
| 5 | Arquivos (Transferência) | `ls -la`, `mkdir -p`, `mv`, `cp -r`, `rm -rf`, `md5sum`/`sha256sum`, `head -c` (prévia texto), `adb push`/`pull` com quoting POSIX | Implementado e validado em `runner.test.ts` e `safety.test.ts` |
| 6 | Usuários e Perfis | `pm list users`, `dumpsys user`, `pm create-user` (`secondary`, `managed`, `restricted`, `private`), `am start-user/stop-user/switch-user`, `pm remove-user` | Implementado; validado em `parsers.test.ts` e `runner.test.ts` |
| 7 | Permissões | `dumpsys package`, `pm grant/revoke --user`, `appops get/set` | Implementado; validado em `parsers.test.ts` |
| 8 | Processos | `ps -A` + `top -b -n 1`, `dumpsys activity services`, `dumpsys activity activities` (top activity), `am force-stop --user` | Implementado; validado em `parsers.test.ts` |
| 9 | Configurações Avançadas | `settings get/put system\|secure\|global`, `wm density/size`, `cmd uimode night`, `svc usb setFunctions`, `private_dns_*`, `adb reboot` | Implementado com reversão via fila (`operationQueue.test.ts`) |
| 10 | Espelhamento (scrcpy) | `scrcpy --serial` com bitrate, FPS, max-size, `--record`, `--turn-screen-off`, `--no-control`, `--always-on-top`, `--lock-video-orientation`, `--no-clipboard-autosync` | Implementado com detecção assíncrona de falha imediata |
| 11 | Diagnóstico | Bateria, thermal zones, `sensorservice`, `ip -o addr`, `dumpsys display`, `/proc/cpuinfo`, `cpufreq`, Wi-Fi/Bluetooth, exportação JSON e `adb bugreport` | Implementado; parsers validados em `parsers.test.ts` |
| 12 | Logs (Logcat) | `adb logcat -v threadtime` via SSE em tempo real, filtros e `.log` | Implementado; parser validado em `parsers.test.ts` |
| 13 | Terminal ADB | Execução direta (`shell: false`), bloqueio `; \| & $ \` > < ( ) \`, histórico e favoritos | Implementado; validado em `safety.test.ts` |
| 14 | Operações em Massa | Fila assíncrona, SSE, `pause`/`resume`, `retry` de falhos, ETA, reconciliação pós-queda e aborto automático se dispositivo desconectar | Implementado; validado em `operationQueue.test.ts` e `api.test.ts` |
| 15 | Histórico e Restauração | Histórico persistido com dispositivo/usuário, reexecução e reversão em 1 clique | Implementado; validado em `operationQueue.test.ts` |
| 16 | Backup e Restauração | Snapshots de pastas `/sdcard` (`adb pull`), bundle de APKs, JSON de configurações (export/restore), `.ab` legados e download/exclusão local confinada | Implementado; validado em `runner.test.ts` e `api.test.ts` |

---

## 2. Matriz de Segurança HTTP, Banco/Fila e Atualizador via Git

| Área / Cenário | Comportamento Verificado | Cobertura Automatizada |
|----------------|--------------------------|------------------------|
| **Segurança HTTP (`/api/*`)** | Loopback `127.0.0.1`/`::1`, bloqueio `403` para `Host` externo (DNS rebinding), `Sec-Fetch-Site: cross-site` e `Origin`/`Referer` cross-origin | `server/api.test.ts` |
| **Validação e Quoting POSIX** | Bloqueio `400` para serial/caminho/usuário malicioso; proteção contra traversal `..` em `/api/backups/*`; aspas POSIX em `AdbRunner` | `server/adb/safety.test.ts`, `server/adb/runner.test.ts`, `server/api.test.ts` |
| **Ciclo Completo do Atualizador (12 Cenários)** | `up_to_date`, novos commits sem bump, staging + deps + build + restart, falhas de rede/build/boot, rollback completo, dados preservados, drenagem ADB (`waiting_adb`), proteção contra árvore suja, origem `pinguelanarosca/Gui-ADB.git` | `server/updater/gitUpdater.test.ts` (**100% real em repos Git temporários**) |
| **Supervisor Externo & Anti-Loop** | Processos OS reais, validação `/api/health` (`ok`, `service`, `port`, `forbidPid`, `expectedPid`, `commit`), limpeza de `runtimeCopyDir`, rollback de código/deps/`dist`/`git` e bloqueio anti-loop | `server/updater/supervisor.test.ts` (**processos OS e HTTP reais**) |

---

## 3. Portas, Empacotamento e Limitações de Ambiente no Container

| Artefato / Fluxo | Responsabilidade | Evidência Executada | Limitação Conhecida de Ambiente |
|------------------|------------------|---------------------|--------------------------------|
| `server/network/portManager.ts` | Porta padrão `3040` e fallback automático em conflitos | `server/network/portManager.test.ts` (bind TCP real em `127.0.0.1`) | — |
| `install.sh` + `scripts/install-ubuntu.sh` | Node `^20.19.0 \|\| >=22.12.0`, migração segura de regras `0666` da própria app sem alterar terceiros, regras `0660`, unidade systemd (`KillMode=process`, `Restart=on-failure`), conflito de porta, árvore Git limpa e `/api/health` | `scripts/installer.test.ts` (4 testes reais em sandbox) + `bash -n` | Instalação real via `apt`, NodeSource, daemon `systemd --user`, `udevadm` e smartphone Android físico não executados no container por ausência de hardware/systemd ativo |
| `uninstall.sh` + `scripts/uninstall-ubuntu.sh` | Remoção integral (`--keep-data` e total), preservação de regras/dependências compartilhadas e verificação de resíduos | `scripts/installer.test.ts` + `bash -n` | — |



