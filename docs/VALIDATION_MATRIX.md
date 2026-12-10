# Matriz de Validação — ADB Control Center

## 1. Módulos Funcionais da Plataforma

| # | Módulo | Mecanismo Real ADB / Sistema | Estado / Validação |
|---|--------|------------------------------|--------------------|
| 1 | Dashboard | `adb devices -l`, `getprop`, `dumpsys battery`, `/proc/meminfo`, `df -k`, `ps -A`, `pm list users`, `screencap -p` | Implementado; reporta honestamente ausência de dispositivo/ADB sem dados fictícios |
| 2 | Aplicativos | `pm list packages -f/-d/-u/-s --user`, `adb install`, `pm uninstall`, `pm disable-user/enable`, `install-existing`, `adb pull`, `pm clear` | Implementado com proteção de componentes críticos e confirmação única por lote |
| 3 | Limpeza e Otimização | `pm trim-caches`, remoção segura de `.thumbnails`, `.tmp/.log/.bak` e pastas vazias em `/sdcard` | Implementado diferenciando cache seguro de exclusão integral de dados |
| 4 | Armazenamento | `du -d 1 -k`, `find ... stat`, `md5sum` para deduplicação real e exclusão em lote | Implementado com limites explícitos do Android 11+ (Scoped Storage) |
| 5 | Arquivos (Transferência) | `ls -la`, `mkdir -p`, `mv`, `rm -rf`, `adb push` (upload), `adb pull` (download) | Implementado com caminho confinado e transferência bidirecional |
| 6 | Usuários e Perfis | `pm list users`, `pm create-user`, `pm remove-user`, filtragem `--user <id>` | Implementado com seletor global de perfil |
| 7 | Permissões | `dumpsys package`, `pm grant --user`, `pm revoke --user` | Implementado com diferenciação entre permissões de instalação e runtime |
| 8 | Processos | `ps -A -o USER,PID,VSZ,RSS,S,NAME`, `am force-stop --user` | Implementado com seleção múltipla e ordenação por RAM |
| 9 | Configurações Avançadas | `settings get/put system|secure|global`, `wm density/size`, `private_dns_*`, `adb reboot` | Implementado com registro de valor anterior para reversão |
| 10 | Espelhamento (scrcpy) | `scrcpy --serial` com bitrate, FPS, max-size, `--record`, `--turn-screen-off` | Implementado com gerenciamento de sessão ativa |
| 11 | Diagnóstico | Bateria, thermal zones, `sensorservice`, `ip -o addr`, `dumpsys display`, exportação JSON | Implementado |
| 12 | Logs (Logcat) | `adb logcat -v threadtime` via SSE em tempo real, filtros e `.log` | Implementado |
| 13 | Terminal ADB | Execução direta sem shell, validação de metacaracteres, histórico e favoritos persistidos | Implementado |
| 14 | Operações em Massa | Fila assíncrona, progresso SSE, cancelamento e resultados individuais | Implementado |
| 15 | Histórico e Restauração | Histórico persistido com dispositivo/usuário e reversão em 1 clique | Implementado |

---

## 2. Matriz Obrigatória do Atualizador Automático via Git

Todos os 12 cenários obrigatórios estão cobertos por testes automatizados reais com repositórios Git temporários em `server/updater/gitUpdater.test.ts` (executáveis via `npm test`):

| Cenário Obrigatório | Comportamento Verificado | Cobertura em `gitUpdater.test.ts` |
|---------------------|--------------------------|-----------------------------------|
| 1. Repositório sem alterações | Compara `HEAD` com `<remote>/<branch>` e retorna `up_to_date` sem rebuild | Teste `1 & 2` |
| 2. Disponibilidade de novos commits | Detecta novos commits mesmo sem alteração na versão do `package.json` e extrai changelog | Teste `1 & 2` |
| 3. Atualização completa | Executa ciclo completo: detectar → baixar em staging → compilar → validar → instalar → reiniciar | Teste `3, 4, 10, 11` |
| 4. Alterações nas dependências | Detecta diff em `package.json`/`package-lock.json` e executa `npm install`/`npm ci` em staging | Teste `3, 4, 10, 11` |
| 5. Falha de conexão | Falha no `git fetch` registra erro explícito sem afetar a execução atual | Teste `5 & 6` |
| 6. Falha no download | Falha no fetch/checkout aborta atualização e limpa staging sem afetar versão em execução | Teste `5 & 6` |
| 7. Falha no build | Erro em `npm run build` em staging interrompe antes da troca; versão funcional permanece intacta | Teste `7` |
| 8. Falha na inicialização | Falha retornada pelo hook de inicialização aciona rollback automático imediato | Teste `8 & 9` |
| 9. Rollback automático | Restaura arquivos do `.updater-backup/` e executa `git reset --hard` para o commit anterior | Teste `8 & 9` |
| 10. Preservação dos dados locais | Diretório `data/` (preferências, favoritos e histórico) permanece intocado após update e rollback | Testes `3, 4, 10, 11` e `8 & 9` |
| 11. Reinicialização automática | Aciona reinicialização automática controlada após validação do build | Teste `3, 4, 10, 11` |
| 12. Atualização durante ops ADB | Estado `waiting_adb` aguarda `OperationQueue.waitUntilIdle()` antes de substituir/reiniciar | Teste `12` |
| Extra: Árvore local modificada | Recusa sobrescrever alterações locais não versionadas (`git status --porcelain`) | Teste de proteção local |
| Extra: Repositório padrão | Configura `https://github.com/pinguelanarosca/Gui-ADB.git` como origem padrão | Teste de configuração padrão em `gitUpdater.test.ts` |

---

## 3. Empacotamento e Ciclo de Vida no Ubuntu

| Artefato | Responsabilidade | Validação |
|----------|------------------|-----------|
| `install.sh` + `scripts/install-ubuntu.sh` | Instala `adb`, `scrcpy`, `git`, `Node.js 20+`, `udev`, dependências npm, build, `systemd --user`, `.desktop` e valida `/api/health` | Sintaxe validada com `bash -n`; execução real depende de host Ubuntu desktop |
| `uninstall.sh` + `scripts/uninstall-ubuntu.sh` | Para serviços/processos e remove atalho, ícone, binários, temporários e `~/.local/share/adb-control-center` (`--keep-data`, `--all`) | Sintaxe validada com `bash -n`; execução real depende de host Ubuntu desktop |

