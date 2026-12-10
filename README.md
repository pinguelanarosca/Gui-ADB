# ADB Control Center

Central gráfica avançada de administração, limpeza, diagnóstico, espelhamento (`scrcpy`) e gerenciamento de dispositivos Android via ADB, projetada para **Ubuntu Desktop** (sem necessidade de `root` no computador ou no smartphone) e compatível com visualização web.

Repositório oficial de referência: `https://github.com/pinguelanarosca/Gui-ADB.git` (branch `main`, porta local padrão Ubuntu `3040`).

---

## Principais Módulos e Recursos

- **Dashboard & Capacidades Dinâmicas:** Telemetria real de CPU, RAM, bateria, armazenamento (`df` + `dumpsys diskstats`), rede/DNS privado, detecção de fabricante/OEM skin (`MIUI/HyperOS`, `OneUI`, `Pixel/AOSP`, `ColorOS/OxygenOS`, `Motorola`, `EMUI`), captura de tela (`screencap -p`) e adaptação automática à versão do Android/SDK e do `scrcpy`.
- **Gerenciador de Aplicativos:** Inventário por perfil de usuário (`--user`), classificação automática de risco/sistema, detalhes avançados (tamanho APK/splits, `firstInstallTime`, `lastUpdateTime`), **Abrir Configurações no Sistema**, **Forçar Parada**, exportação/importação de listas (`JSON`/`CSV`/`MD`/`.txt`), biblioteca local de **APKs Exportados** com reinstalação, além de dois modos explícitos de instalação múltipla:
  - **APKs Independentes:** fila item a item (`app_install`) com staging isolado para reexecução seletiva.
  - **Split APKs (`install-multiple`):** validação obrigatória e ordenação automática `base.apk` antes dos splits.
- **Central de Limpeza & Análise de Armazenamento:** Seleção consciente de perfil (`--user` / `/storage/emulated/<id>`), varredura completa sem truncamento em 30 itens, exclusão individual de caminhos antes da confirmação, comparação de espaço livre Antes/Depois, distribuição por categoria de arquivo, arquivos antigos (`> N dias`) e verificação de duplicados com `SHA-256` (fallback `MD5`).
- **Usuários & Perfis:** Criação (`Secundário`, `Trabalho/Managed`, `Restrito`, `Espaço Privado` Android 15+), inicialização/parada/alternância/remoção e **comparação de pacotes instalados entre perfis** (incluindo detecção de Second Space/XSpace).
- **Gerenciador de Arquivos Bidirecional:** Visualização em Lista ou Grade, envio de arquivos ou pastas inteiras (`webkitdirectory`) com drag-and-drop, verificação de colisão antes do envio (`Sobrescrever`/`Pular`/`Cancelar`), fila local com cancelamento, download em lote, prévia de texto truncada com segurança e checksums `MD5`/`SHA-256`.
- **Permissões, AppOps & Processos:** Distinção visual entre permissões `Runtime` vs `Instalação (Imutável)`, comparador de permissões entre dois aplicativos, controle de `AppOps`, proteção contra encerramento acidental de processos essenciais do sistema, atualização automática configurável e histórico temporário de consumo RAM/CPU.
- **Configurações Avançadas & Energia:** Escalas de animação, brilho e brilho automático, rotação automática, rotação de energia (`Acordar Tela`, `Suspender Tela`, `Botão Power`), DNS privado, resolução/densidade (`wm`), USB e energia (`Reiniciar`, `Recovery`, `Bootloader`, `Desligar` com confirmação).
- **Espelhamento (`scrcpy`), Diagnóstico, Logcat e Terminal:** Detecção dinâmica de flags suportadas pelo `scrcpy` instalado (`--fullscreen`, `--no-audio`, `--no-control`, `--lock-video-orientation`/`--orientation`), múltiplas sessões simultâneas, diagnóstico de hardware/sensores/térmica/rede exportável em `JSON`/`TXT`/`Markdown` com **ofuscação opcional de dados sensíveis**, streaming SSE de `logcat`, Terminal ADB validado (`shell: false`) e Backup/Restauração local com manifestos SHA-256 e comparador de snapshots JSON.

---

## Instalação e Uso no Ubuntu Desktop

```bash
git clone https://github.com/pinguelanarosca/Gui-ADB.git
cd Gui-ADB
bash install.sh
```

O instalador `scripts/install-ubuntu.sh` automatiza:
1. Verificação do Node.js (`^20.19.0 || >=22.12.0`), `npm`, `android-tools-adb`, `scrcpy`, `git` e `curl`.
2. Regras `udev` específicas para fabricantes Android (`MODE="0660", GROUP="plugdev", TAG+="uaccess"`), migrando eventuais regras legadas `0666` criadas pela própria aplicação sem alterar regras do sistema ou de terceiros.
3. Build limpo com `package-lock.json`, seleção de porta livre a partir de `127.0.0.1:3040` (`data/runtime-port`), serviço `systemd --user` (`KillMode=process`, `Restart=on-failure`), atalho `.desktop` e validação estrita de `GET /api/health`.

### Desinstalação

```bash
bash uninstall.sh              # Remoção completa
bash uninstall.sh --keep-data  # Preserva histórico e backups locais
```

### Homologação Não Destrutiva (Ubuntu)

Para auditar dependências, serviço `systemd --user`, porta, `/api/health`, commit instalado, ADB, `scrcpy` e endpoints somente leitura em um aparelho conectado sem executar nenhuma ação destrutiva:

```bash
bash scripts/homologate-ubuntu.sh
```

Operações destrutivas (desinstalar app, excluir arquivos, limpar cache/dados, remover perfil secundário, desligar/reiniciar) **devem ser homologadas manualmente** na interface web após confirmação humana explícita no modal de confirmação.

---

## Limitações Conhecidas (ADB sem Root)

- Partições `/system`, `/vendor` e dados privados `/data/data/<pacote>` são inacessíveis ou somente leitura sem root.
- No Android 11+ (Scoped Storage), `/sdcard/Android/data` e `/sdcard/Android/obb` podem ter listagem limitada via shell ADB.
- No Android 12+, `adb backup (.ab)` é restringido por `allowBackup=false` na maioria dos aplicativos modernos; snapshots `/sdcard`, exportação de APKs e snapshots JSON de `settings` permanecem disponíveis, mas **não substituem** backup completo de dados privados internos dos apps.
- O Espaço Privado nativo exige Android 15+ (`SDK >= 35`); recursos do `scrcpy` dependem de servidor gráfico local (X11/Wayland) e das flags suportadas pela versão instalada do binário.

---

## Desenvolvimento e Verificação Local

Consulte [`.env.example`](.env.example), [`REQUIREMENTS-COVERAGE.md`](REQUIREMENTS-COVERAGE.md), [`docs/TECHNICAL_ARCHITECTURE.md`](docs/TECHNICAL_ARCHITECTURE.md) e [`docs/VALIDATION_MATRIX.md`](docs/VALIDATION_MATRIX.md).

```bash
npm install
npm run lint     # TypeScript (tsc --noEmit)
npm test         # Suíte automatizada (node:test via tsx)
npm run build    # Bundle de produção Vite
```

---

## Resumo de Alterações (Changelog Recente)

- **Segurança & Estabilidade:** Normalização para `npm` (`package-lock.json`), validação fail-closed + proteção TOCTOU/symlink em caminhos Android (`safety.ts`/`runner.ts`), guarda CSRF/Host/Origin em `/api/*`, contrato estrito de `/api/health`, locks em disco e handshake `readyFile` no supervisor do auto-updater (`supervisor.ts`/`gitUpdater.ts`).
- **Instalação Multi-APK & Fila:** Separação explícita entre **APKs Independentes** e **Split APKs (`install-multiple`)**, identificadores persistentes `itemId` e `resultStatus`, reconciliação `partial` vs `failed` e guarda explícita para itens destrutivos `unknown_result`.
- **Completude Funcional dos Módulos UI/Backend:** Expansão de `AppsView`, `UsersView`, `CleanerView`, `FilesView`, `StorageView`, `PermissionsView`, `ProcessesView`, `AdvancedSettingsView`, `ScrcpyView`, `DiagnosticsView`, `BackupView` + criação de `scripts/homologate-ubuntu.sh`.
