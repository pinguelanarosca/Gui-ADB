# Plano e Matriz de Validação — ADB Control Center

## 1. Plano de Testes e Níveis de Evidência

| Nível | Escopo | Ferramenta / Suíte |
|-------|--------|--------------------|
| **V1** | Dispositivo Android físico via USB/Wi-Fi | `scripts/homologate-ubuntu.sh` + confirmação humana no Ubuntu |
| **V2** | Emulador Android real | `adb` + interface local |
| **V3** | Integração controlada (HTTP real, processos OS reais, Git real, FS real, sandbox bash) | `api.test.ts`, `supervisor.test.ts`, `gitUpdater.test.ts`, `installer.test.ts`, `portManager.test.ts` |
| **V4** | Unitário e simulado (`MockAdbRunner` / fixtures reais) | `parsers.test.ts`, `safety.test.ts`, `apkSplit.test.ts`, `runner.test.ts`, `operationQueue.test.ts`, `scrcpy/manager.test.ts`, `formatters.test.ts` |
| **V5** | Estático e sintaxe | `npm run lint` (`tsc --noEmit`), `npm run build` (`vite build`), `bash -n` |

---

## 2. Matriz de Validação Funcional e de Segurança

| Área / Módulo | Cenários Verificados | Suíte / Evidência | Limitações / Observações |
|---------------|----------------------|-------------------|--------------------------|
| **Segurança de Caminhos e Quoting (`V4`)** | `quotePosixShellArg` com espaços/aspas/`$()`, aliases por `userId`, proteção `/storage/enc_emulated`, `/mnt/pass_through`, `/mnt/androidwritable`, `/mnt/installer`, TOCTOU, timeout no probe, symlinks para `/system`, bloqueio de sobrescrita sem `overwrite: true` | `server/adb/safety.test.ts`, `server/adb/runner.test.ts` | Sem acesso a hardware real neste container (`V1`) |
| **Instalação Multi-APK (`V3`/`V4`)** | **APKs Independentes** enfileirados em `app_install` com staging isolado; **Split APKs (`install-multiple`)** bloqueando múltiplos apps avulsos (`400`) e ordenando `base.apk` antes dos splits | `server/adb/apkSplit.test.ts`, `server/api.test.ts` | Instalação final em smartphone requer `adb` físico (`V1`) |
| **Fila Assíncrona & Retry (`V4`/`V3`)** | Identificadores `itemId` e `resultStatus`, reconciliação `partial` vs `failed`, alvos duplicados, bloqueio de retry destrutivo `unknown_result` (HTTP `400`) sem `includeUnknownResult`, aborto em `device not found`/`offline`, scripts de limpeza sem glob no host | `server/queue/operationQueue.test.ts`, `server/api.test.ts` | — |
| **Parsers & Novos Recursos Android (`V4`)** | USB/Wi-Fi/`unauthorized`, bateria/RAM/`df`/`cpuinfo`/Wi-Fi SSID, usuários `work`/`private`/MIUI `Second Space`/`XSpace`, `parseUserIdFromPsUser`, `categorizeFileExtension`, `analyzeStorage` (`categoryBreakdown`, `oldFiles`, `SHA-256`), `scanCleanableItems` com `userId`, `getAppDetails`, `openAppSettings`, `sendPowerKeyEvent` | `server/adb/parsers.test.ts`, `server/adb/runner.test.ts` | Comportamento específico por fabricante deve ser conferido em aparelho real (`V1`) |
| **Capacidades `scrcpy` (`V4`/`V3`)** | `parseScrcpyCapabilities` diferenciando `v1.x` (`--orientation`) de `v2.x/3.x` (`--lock-video-orientation`, `--fullscreen`, `--no-audio`, `--no-control`, `--no-clipboard-autosync`) e endpoint `GET /api/scrcpy/capabilities` | `server/scrcpy/manager.test.ts`, `server/api.test.ts` | Janela gráfica `scrcpy` requer X11/Wayland no Ubuntu (`V1`) |
| **HTTP Security & Backups (`V3`)** | Bloqueio `403` para `Host` externo (DNS rebinding), `Sec-Fetch-Site: cross-site`, `Origin` cross-origin; `400` para traversal `..` e ações inválidas; upload multipart com `uploadDir` limpo; manifestos `.manifests/` e limpeza no `DELETE /api/backups/:id`; diff `settings-content` | `server/api.test.ts` | — |
| **Auto-Updater & Supervisor (`V3`)** | 14 cenários reais: `up_to_date`, commit sem bump, dependências + build, preservação `data/`, `waiting_adb`, árvore suja, locks concorrentes, handshake `readyFile`, rejeição de `/api/health` com commit/PID inválido, rollback completo e anti-loop | `server/updater/gitUpdater.test.ts`, `server/updater/supervisor.test.ts` | Daemon `systemd --user` indisponível no container |
| **Instalador, Porta `3040` e Homologação (`V3`/`V5`)** | Seleção de porta `3040`/fallback TCP real, migração segura de regras `0666` da app sem alterar terceiros, `uninstall.sh --keep-data`, sintaxe `bash -n` de `install.sh`, `uninstall.sh` e `scripts/*.sh` | `server/network/portManager.test.ts`, `scripts/installer.test.ts`, `scripts/homologate-ubuntu.sh` | Execução `apt`/NodeSource/`systemd --user`/`udevadm` somente no Ubuntu real |

---

## 3. Procedimento Manual para Operações que Exigem Confirmação Humana (Ubuntu)

Após confirmar que `bash scripts/homologate-ubuntu.sh` retornou **0 falhas**, execute manualmente pela interface (`http://127.0.0.1:3040`) com um aparelho de teste autorizado:
1. **Apps & Limpeza:** Testar `Forçar Parada`, `Abrir Config. no Sistema`, limpeza de `.thumbnails` ou cache global (`pm trim-caches`) verificando a variação de espaço livre.
2. **Arquivos & Backups:** Enviar arquivo/pasta para `/sdcard/Download`, testar aviso de colisão, calcular checksum, exportar snapshot de configurações JSON e excluir o snapshot criado.
3. **Perfis & Permissões:** Alternar/iniciar perfil secundário se suportado e conceder/revogar uma permissão `Runtime` em app de teste.
4. **Energia & `scrcpy`:** Testar `Acordar Tela` / `Suspender Tela`, iniciar sessão `scrcpy` em janela local e encerrá-la; testar reinicialização controlada apenas quando desejado.
