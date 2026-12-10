import { execFile } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { DEFAULT_UPDATER_BRANCH, DEFAULT_UPDATER_REPO_URL, LocalStore } from '../storage';
import { GitCommitInfo, UpdaterConfig, UpdaterPhase, UpdaterStatus } from '../types';
import {
  acquireFileLock,
  cleanAppFilesExceptPreserved,
  copyTreeSync,
  isFileLockActive,
  releaseFileLock,
  restoreFromBackup,
} from './supervisor';

export { cleanAppFilesExceptPreserved, copyTreeSync };

const execFileAsync = promisify(execFile);

export interface CommandRunner {
  run(
    cmd: string,
    args: string[],
    opts?: { cwd?: string; timeoutMs?: number },
  ): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

export class DefaultCommandRunner implements CommandRunner {
  async run(
    cmd: string,
    args: string[],
    opts?: { cwd?: string; timeoutMs?: number },
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    try {
      const { stdout, stderr } = await execFileAsync(cmd, args, {
        cwd: opts?.cwd,
        timeout: opts?.timeoutMs ?? 180000,
        maxBuffer: 24 * 1024 * 1024,
        shell: false,
      });
      return { exitCode: 0, stdout: stdout ?? '', stderr: stderr ?? '' };
    } catch (err: unknown) {
      const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
      return {
        exitCode: typeof e.code === 'number' ? e.code : 1,
        stdout: e.stdout ?? '',
        stderr: e.stderr || e.message || 'Erro de execução',
      };
    }
  }
}

export interface RestartContext {
  appDir: string;
  backupDir: string;
  dataDir: string;
  fromCommit: string;
  toCommit: string;
  commit: string;
  changelog: GitCommitInfo[];
  startedAt: string;
}

export interface UpdaterHooks {
  waitForActiveAdbOps: () => Promise<void>;
  getActiveAdbOpsCount: () => number;
  restartApplication: (
    ctx: RestartContext,
  ) => Promise<{ ok: boolean; error?: string; supervisedAsync?: boolean; alreadyRolledBack?: boolean }>;
  verifyBuildArtifacts?: (stagingDir: string) => Promise<{ ok: boolean; error?: string }>;
}

const PRESERVED_DIRS = new Set([
  'data',
  '.git',
  'node_modules',
  '.updater-staging',
  '.updater-backup',
  '.playwright-cli',
]);

export function filterDirtyLines(porcelainOutput: string): string[] {
  return porcelainOutput
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((line) => {
      if (!line.trim()) return false;
      const filePart = line.slice(3).trim();
      const normalized = filePart.replace(/^"+|"+$/g, '');
      return !(
        normalized === 'data' ||
        normalized.startsWith('data/') ||
        normalized === 'dist' ||
        normalized.startsWith('dist/') ||
        normalized === 'build' ||
        normalized.startsWith('build/') ||
        normalized === 'coverage' ||
        normalized.startsWith('coverage/') ||
        normalized === 'node_modules' ||
        normalized.startsWith('node_modules/') ||
        normalized.startsWith('.updater-staging') ||
        normalized.startsWith('.updater-backup') ||
        normalized.startsWith('.playwright-cli') ||
        normalized === 'server.js' ||
        normalized === '.env' ||
        normalized.startsWith('.env.') && normalized !== '.env.example' ||
        normalized.endsWith('.log')
      );
    });
}

export function isValidRepoUrl(url: string): boolean {
  if (!url) return true; // empty means use configured git remote origin
  return /^(https:\/\/|git@|ssh:\/\/|file:\/\/|\/)/.test(url.trim());
}

export function isValidBranchName(branch: string): boolean {
  return /^[a-zA-Z0-9._\/-]+$/.test(branch) && !branch.includes('..') && branch.length <= 100;
}

export class GitAutoUpdater extends EventEmitter {
  private updateInProgress = false;
  private timer: NodeJS.Timeout | null = null;
  private phase: UpdaterPhase = 'idle';
  private progress = 0;
  private statusMessage = 'Pronto para verificar atualizações';
  private remoteCommit: string | null = null;
  private hasUpdate = false;
  private changelog: GitCommitInfo[] = [];
  private lastError: string | null = null;
  private isDirty = false;
  private dirtyFiles: string[] = [];

  constructor(
    private appDir: string,
    private store: LocalStore,
    private runner: CommandRunner = new DefaultCommandRunner(),
    private hooks: UpdaterHooks,
  ) {
    super();
  }

  startScheduler(): void {
    this.stopScheduler();
    const cfg = this.store.getSettings().updater;
    if (!cfg.autoUpdateEnabled) return;

    const intervalMs = Math.max(1, cfg.checkIntervalMinutes) * 60 * 1000;
    this.timer = setInterval(() => {
      void this.checkAndMaybeUpdate(true);
    }, intervalMs);

    // Check automatically shortly after startup
    setTimeout(() => {
      void this.checkAndMaybeUpdate(true);
    }, 3500);
  }

  stopScheduler(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private setPhase(phase: UpdaterPhase, progress: number, message: string): void {
    this.phase = phase;
    this.progress = progress;
    this.statusMessage = message;
    this.emit('updater:status', this.getStatusSyncSnapshot());
  }

  private readPackageVersion(): string {
    try {
      const pkgPath = path.join(this.appDir, 'package.json');
      const raw = fs.readFileSync(pkgPath, 'utf-8');
      return (JSON.parse(raw) as { version?: string }).version || '1.0.0';
    } catch {
      return '1.0.0';
    }
  }

  private getStatusSyncSnapshot(): Partial<UpdaterStatus> {
    return {
      phase: this.phase,
      progress: this.progress,
      statusMessage: this.statusMessage,
      hasUpdate: this.hasUpdate,
      remoteCommit: this.remoteCommit,
      remoteShortCommit: this.remoteCommit ? this.remoteCommit.slice(0, 7) : null,
      changelog: this.changelog,
      lastError: this.lastError,
      isDirtyWorkingTree: this.isDirty,
      dirtyFiles: this.dirtyFiles,
      activeAdbOperations: this.hooks.getActiveAdbOpsCount(),
    };
  }

  async getStatus(): Promise<UpdaterStatus> {
    const db = this.store.getDb();
    const headRes = await this.runner.run('git', ['rev-parse', 'HEAD'], { cwd: this.appDir, timeoutMs: 5000 });
    const currentCommit = headRes.exitCode === 0 ? headRes.stdout.trim() : 'sem-repositorio-git';
    const statusRes = await this.runner.run('git', ['status', '--porcelain'], { cwd: this.appDir, timeoutMs: 5000 });
    const dirtyLines = statusRes.exitCode === 0 ? filterDirtyLines(statusRes.stdout) : [];
    this.isDirty = dirtyLines.length > 0;
    this.dirtyFiles = dirtyLines;

    const cfg = { ...db.settings.updater };
    if (!cfg.repoUrl) {
      cfg.repoUrl = DEFAULT_UPDATER_REPO_URL;
    }
    if (!cfg.branch) {
      cfg.branch = DEFAULT_UPDATER_BRANCH;
    }

    return {
      installedVersion: this.readPackageVersion(),
      currentCommit,
      currentShortCommit:
        currentCommit === 'sem-repositorio-git'
          ? 'Sem Git'
          : currentCommit.length >= 7
            ? currentCommit.slice(0, 7)
            : currentCommit,
      remoteCommit: this.remoteCommit,
      remoteShortCommit: this.remoteCommit ? this.remoteCommit.slice(0, 7) : null,
      hasUpdate: this.hasUpdate,
      phase: this.phase,
      progress: this.progress,
      statusMessage: this.statusMessage,
      lastCheckedAt: db.updaterState.lastCheckedAt,
      isDirtyWorkingTree: this.isDirty,
      dirtyFiles: this.dirtyFiles,
      changelog: this.changelog,
      config: cfg,
      history: db.updaterHistory,
      lastGoodBackupPath: db.updaterState.lastGoodBackupPath,
      lastError: this.lastError,
      activeAdbOperations: this.hooks.getActiveAdbOpsCount(),
      blockedCommits: db.updaterState.failedCommits,
    };
  }

  updateConfig(partial: Partial<UpdaterConfig>): UpdaterConfig {
    if (partial.repoUrl !== undefined && !isValidRepoUrl(partial.repoUrl)) {
      throw new Error('URL do repositório inválida. Use https://, ssh://, git@ ou caminho local.');
    }
    if (partial.branch !== undefined && !isValidBranchName(partial.branch)) {
      throw new Error('Nome de branch inválido.');
    }
    if (partial.checkIntervalMinutes !== undefined) {
      const mins = Number(partial.checkIntervalMinutes);
      if (Number.isNaN(mins) || mins < 1 || mins > 1440) {
        throw new Error('Intervalo deve estar entre 1 e 1440 minutos.');
      }
    }
    const updated = this.store.updateSettings({ updater: { ...this.store.getSettings().updater, ...partial } }).updater;
    this.startScheduler();
    return updated;
  }

  private async ensureRemoteConfigured(cfg: UpdaterConfig): Promise<{ remoteTarget: string; branch: string }> {
    const branch = cfg.branch || DEFAULT_UPDATER_BRANCH;
    const remoteName = cfg.remoteName || 'origin';
    const repoUrl = (cfg.repoUrl || DEFAULT_UPDATER_REPO_URL).trim();
    if (repoUrl) {
      const currentRemote = await this.runner.run('git', ['remote', 'get-url', remoteName], { cwd: this.appDir });
      if (currentRemote.exitCode !== 0) {
        await this.runner.run('git', ['remote', 'add', remoteName, repoUrl], { cwd: this.appDir });
      } else if (currentRemote.stdout.trim() !== repoUrl) {
        await this.runner.run('git', ['remote', 'set-url', remoteName, repoUrl], { cwd: this.appDir });
      }
    }
    return { remoteTarget: remoteName, branch };
  }

  async checkForUpdates(): Promise<UpdaterStatus> {
    const dataDir = this.store.getDataDirectory();
    if (
      this.updateInProgress ||
      isFileLockActive(path.join(dataDir, 'updater-apply.lock')) ||
      isFileLockActive(path.join(dataDir, 'updater-supervisor.lock'))
    ) {
      return this.getStatus();
    }

    const cfg = this.store.getSettings().updater;
    this.lastError = null;
    this.setPhase('checking', 10, 'Verificando repositório Git remoto...');

    // Verify git repo exists
    const gitCheck = await this.runner.run('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: this.appDir,
      timeoutMs: 5000,
    });
    if (gitCheck.exitCode !== 0 || gitCheck.stdout.trim() !== 'true') {
      this.hasUpdate = false;
      this.setPhase('idle', 0, 'Diretório atual não está vinculado a um repositório Git.');
      this.store.updateUpdaterState({ lastCheckedAt: new Date().toISOString() });
      return this.getStatus();
    }

    const { remoteTarget, branch } = await this.ensureRemoteConfigured(cfg);
    const fetchRes = await this.runner.run('git', ['fetch', remoteTarget, branch, '--quiet'], {
      cwd: this.appDir,
      timeoutMs: 30000,
    });

    const nowIso = new Date().toISOString();
    this.store.updateUpdaterState({ lastCheckedAt: nowIso });

    if (fetchRes.exitCode !== 0) {
      this.lastError = fetchRes.stderr || 'Falha de conexão ao buscar atualizações no repositório Git.';
      this.setPhase('error', 0, this.lastError);
      return this.getStatus();
    }

    const [localRes, remoteRes] = await Promise.all([
      this.runner.run('git', ['rev-parse', 'HEAD'], { cwd: this.appDir }),
      this.runner.run('git', ['rev-parse', `${remoteTarget}/${branch}`], { cwd: this.appDir }),
    ]);

    if (localRes.exitCode !== 0 || remoteRes.exitCode !== 0) {
      this.lastError = remoteRes.stderr || `Branch remota ${remoteTarget}/${branch} não encontrada.`;
      this.setPhase('error', 0, this.lastError);
      return this.getStatus();
    }

    const localCommit = localRes.stdout.trim();
    const remoteCommit = remoteRes.stdout.trim();
    this.remoteCommit = remoteCommit;

    if (localCommit === remoteCommit) {
      this.hasUpdate = false;
      this.changelog = [];
      this.setPhase('up_to_date', 100, 'Aplicação já está na versão mais recente.');
      return this.getStatus();
    }

    // Collect commit changelog between HEAD and remote/branch
    const logRes = await this.runner.run(
      'git',
      ['log', '--format=%H|%h|%s|%an|%ad', '--date=short', `${localCommit}..${remoteCommit}`],
      { cwd: this.appDir },
    );

    const commits: GitCommitInfo[] = [];
    if (logRes.exitCode === 0) {
      for (const line of logRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [hash, shortHash, subject, author, date] = line.split('|');
        if (hash && subject) {
          commits.push({ hash, shortHash, subject, author: author || '', date: date || '' });
        }
      }
    }

    this.hasUpdate = true;
    this.changelog = commits;
    this.setPhase('available', 15, `${commits.length || 1} novo(s) commit(s) disponível(is) em ${remoteTarget}/${branch}.`);
    return this.getStatus();
  }

  async checkAndMaybeUpdate(isAutomatic: boolean): Promise<UpdaterStatus> {
    const status = await this.checkForUpdates();
    if (status.hasUpdate && (!isAutomatic || status.config.autoUpdateEnabled)) {
      if (isAutomatic && status.remoteCommit) {
        const failed = this.store.getFailedCommit(status.remoteCommit);
        if (failed) {
          this.lastError = `Atualização automática bloqueada para ${status.remoteCommit.slice(0, 7)} para evitar loop após falha anterior: ${failed.reason}`;
          this.setPhase('rolled_back', 100, this.lastError);
          return this.getStatus();
        }
      }
      return this.applyUpdate();
    }
    return status;
  }

  async applyUpdate(opts?: { force?: boolean }): Promise<UpdaterStatus> {
    const dataDir = this.store.getDataDirectory();
    const applyLockPath = path.join(dataDir, 'updater-apply.lock');
    const supervisorLockPath = path.join(dataDir, 'updater-supervisor.lock');

    if (this.updateInProgress || isFileLockActive(supervisorLockPath)) {
      throw new Error('Uma atualização ou reinício supervisionado já está em andamento.');
    }

    if (
      !acquireFileLock(applyLockPath, {
        pid: process.pid,
        startedAt: new Date().toISOString(),
      })
    ) {
      throw new Error('Outra atualização já detém o lock de aplicação em disco.');
    }

    this.updateInProgress = true;
    const startMs = Date.now();
    const startedAt = new Date(startMs).toISOString();
    const cfg = this.store.getSettings().updater;
    const stagingDir = path.join(this.appDir, '.updater-staging');
    const backupDir = path.join(this.appDir, '.updater-backup');

    let fromCommit = '';
    let toCommit = '';

    try {
      this.lastError = null;
      const headRes = await this.runner.run('git', ['rev-parse', 'HEAD'], { cwd: this.appDir });
      fromCommit = headRes.stdout.trim();

      // 1. Refuse to silently overwrite dirty local changes
      const dirtyRes = await this.runner.run('git', ['status', '--porcelain'], { cwd: this.appDir });
      const dirtyLines = dirtyRes.exitCode === 0 ? filterDirtyLines(dirtyRes.stdout) : [];
      if (dirtyLines.length > 0) {
        this.isDirty = true;
        this.dirtyFiles = dirtyLines;
        throw new Error(
          `Atualização abortada: existem ${dirtyLines.length} alteração(ões) local(is) não versionada(s).`,
        );
      }

      // 2. Fetch and verify remote target commit
      this.setPhase('downloading', 20, 'Baixando atualização em ambiente isolado...');
      const { remoteTarget, branch } = await this.ensureRemoteConfigured(cfg);
      const fetchRes = await this.runner.run('git', ['fetch', remoteTarget, branch, '--quiet'], {
        cwd: this.appDir,
        timeoutMs: 45000,
      });
      if (fetchRes.exitCode !== 0) {
        throw new Error(fetchRes.stderr || 'Falha no download da atualização remota.');
      }

      const remoteRes = await this.runner.run('git', ['rev-parse', `${remoteTarget}/${branch}`], {
        cwd: this.appDir,
      });
      if (remoteRes.exitCode !== 0) {
        throw new Error(remoteRes.stderr || 'Commit remoto inválido.');
      }
      toCommit = remoteRes.stdout.trim();
      this.remoteCommit = toCommit;

      if (fromCommit === toCommit) {
        this.hasUpdate = false;
        this.setPhase('up_to_date', 100, 'Nenhuma alteração pendente para aplicar.');
        return this.getStatus();
      }

      // Anti-loop check: refuse to re-install a commit that already failed startup & caused rollback unless forced
      if (!opts?.force) {
        const failedBefore = this.store.getFailedCommit(toCommit);
        if (failedBefore) {
          throw new Error(
            `Atualização bloqueada para ${toCommit.slice(0, 7)} (anti-loop): falhou na inicialização anterior (${failedBefore.attempts}x) — ${failedBefore.reason}`,
          );
        }
      }

      // Collect changelog before swap
      const logRes = await this.runner.run(
        'git',
        ['log', '--format=%H|%h|%s|%an|%ad', '--date=short', `${fromCommit}..${toCommit}`],
        { cwd: this.appDir },
      );
      const commits: GitCommitInfo[] = [];
      for (const line of logRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [hash, shortHash, subject, author, date] = line.split('|');
        if (hash && subject) commits.push({ hash, shortHash, subject, author: author || '', date: date || '' });
      }
      this.changelog = commits;

      // 3. Prepare isolated staging workspace using git checkout into stagingDir
      fs.rmSync(stagingDir, { recursive: true, force: true });
      fs.mkdirSync(stagingDir, { recursive: true });

      const cloneStageRes = await this.runner.run(
        'git',
        ['--work-tree', stagingDir, 'checkout', toCommit, '--', '.'],
        { cwd: this.appDir, timeoutMs: 30000 },
      );
      // Reset index in main repo back to HEAD immediately so main repo index is never polluted
      await this.runner.run('git', ['reset', '--mixed', fromCommit, '--quiet'], { cwd: this.appDir });

      if (cloneStageRes.exitCode !== 0) {
        throw new Error(cloneStageRes.stderr || 'Falha ao extrair arquivos da nova versão para staging.');
      }

      // 4. Detect dependency changes between fromCommit and toCommit
      const diffFilesRes = await this.runner.run(
        'git',
        ['diff', '--name-only', fromCommit, toCommit],
        { cwd: this.appDir },
      );
      const changedFiles = diffFilesRes.stdout.split(/\r?\n/).map((s) => s.trim());
      const depsChanged = changedFiles.some(
        (f) => f === 'package.json' || f === 'package-lock.json' || f === 'bun.lock',
      );

      const mainNodeModules = path.join(this.appDir, 'node_modules');
      const stagingNodeModules = path.join(stagingDir, 'node_modules');

      if (depsChanged) {
        this.setPhase('installing_deps', 45, 'Atualizando dependências em staging...');
        if (fs.existsSync(mainNodeModules)) {
          fs.cpSync(mainNodeModules, stagingNodeModules, { recursive: true });
        }
        const hasNpmLock = fs.existsSync(path.join(stagingDir, 'package-lock.json'));
        const hasBunLock = fs.existsSync(path.join(stagingDir, 'bun.lock'));
        let pkgCmd = 'npm';
        let pkgArgs: string[];
        if (hasNpmLock) {
          pkgArgs = ['ci', '--no-audit', '--no-fund'];
        } else if (hasBunLock) {
          const bunCheck = await this.runner.run('bun', ['--version'], { cwd: stagingDir, timeoutMs: 3000 });
          if (bunCheck.exitCode === 0) {
            pkgCmd = 'bun';
            pkgArgs = ['install', '--frozen-lockfile'];
          } else {
            pkgArgs = ['install', '--no-audit', '--no-fund'];
          }
        } else {
          pkgArgs = ['install', '--no-audit', '--no-fund'];
        }
        const pkgRes = await this.runner.run(pkgCmd, pkgArgs, { cwd: stagingDir, timeoutMs: 180000 });
        if (pkgRes.exitCode !== 0) {
          throw new Error(`Falha ao atualizar dependências: ${pkgRes.stderr || pkgRes.stdout}`);
        }
      } else if (fs.existsSync(mainNodeModules)) {
        fs.symlinkSync(mainNodeModules, stagingNodeModules, 'dir');
      }

      // 5. Run production build in staging environment
      this.setPhase('building', 65, 'Executando build de produção em staging...');
      const buildRes = await this.runner.run('npm', ['run', 'build'], { cwd: stagingDir, timeoutMs: 180000 });
      if (buildRes.exitCode !== 0) {
        throw new Error(`Falha no build de produção: ${buildRes.stderr || buildRes.stdout}`);
      }

      // 6. Validate integrity of the new version
      this.setPhase('validating', 80, 'Validando integridade da nova versão...');
      if (this.hooks.verifyBuildArtifacts) {
        const check = await this.hooks.verifyBuildArtifacts(stagingDir);
        if (!check.ok) {
          throw new Error(check.error || 'Falha na validação de integridade do build.');
        }
      } else {
        const builtIndex = path.join(stagingDir, 'dist', 'index.html');
        if (!fs.existsSync(builtIndex)) {
          throw new Error('Artefato dist/index.html não encontrado após o build.');
        }
      }

      // 7. Wait for active ADB operations to complete before swapping & restarting
      if (this.hooks.getActiveAdbOpsCount() > 0) {
        this.setPhase(
          'waiting_adb',
          85,
          `Aguardando conclusão de ${this.hooks.getActiveAdbOpsCount()} operação(ões) ADB em andamento...`,
        );
        await this.hooks.waitForActiveAdbOps();
      }

      // 8. Preserve last functional version (including dist/ and node_modules when deps changed)
      this.setPhase('installing', 90, 'Preservando versão funcional anterior e instalando atualização...');
      fs.rmSync(backupDir, { recursive: true, force: true });
      copyTreeSync(this.appDir, backupDir, PRESERVED_DIRS);
      if (depsChanged && fs.existsSync(mainNodeModules)) {
        fs.cpSync(mainNodeModules, path.join(backupDir, 'node_modules'), { recursive: true });
      }
      this.store.updateUpdaterState({ lastGoodBackupPath: backupDir });

      // Remove old app files (preserving data/, .git/, node_modules/, backups) and install from staging
      try {
        cleanAppFilesExceptPreserved(this.appDir, PRESERVED_DIRS);
        copyTreeSync(stagingDir, this.appDir, new Set(['node_modules', '.git']));

        if (depsChanged && fs.existsSync(stagingNodeModules)) {
          fs.rmSync(mainNodeModules, { recursive: true, force: true });
          fs.cpSync(stagingNodeModules, mainNodeModules, { recursive: true });
        }

        // Advance git branch/HEAD cleanly to toCommit
        const mergeRes = await this.runner.run('git', ['reset', '--hard', toCommit], { cwd: this.appDir });
        if (mergeRes.exitCode !== 0) {
          throw new Error(mergeRes.stderr || 'Falha ao atualizar ponteiro Git local.');
        }
      } catch (installErr) {
        await this.performRollback(backupDir, fromCommit, 'Falha durante a substituição dos arquivos.');
        throw installErr;
      }

      // 9. Restart application under supervision and verify startup health; rollback if startup fails!
      this.setPhase('restarting', 96, 'Reiniciando aplicação sob supervisão com validação de /api/health...');
      this.store.updateUpdaterState({
        pendingVerification: {
          fromCommit,
          toCommit,
          startedAt,
          changelog: commits,
          backupDir,
        },
      });

      const restartRes = await this.hooks.restartApplication({
        appDir: this.appDir,
        backupDir,
        dataDir: this.store.getDataDirectory(),
        fromCommit,
        toCommit,
        commit: toCommit,
        changelog: commits,
        startedAt,
      });

      if (restartRes.supervisedAsync) {
        // External supervisor is taking over process restart, /api/health verification, and rollback if needed.
        return this.getStatus();
      }

      if (!restartRes.ok) {
        if (!restartRes.alreadyRolledBack) {
          await this.performRollback(backupDir, fromCommit, restartRes.error || 'Falha ao inicializar nova versão.');
          this.store.recordFailedCommit(toCommit, restartRes.error || 'Falha ao inicializar nova versão.');
          this.store.updateUpdaterState({ pendingVerification: null });
          this.store.addUpdaterHistory({
            id: `upd-${Date.now()}`,
            timestamp: new Date().toISOString(),
            fromCommit,
            toCommit,
            status: 'rolled_back',
            message: `Rollback automático executado após falha de inicialização: ${restartRes.error || 'erro desconhecido'}`,
            changelog: commits,
            durationMs: Date.now() - startMs,
          });
        }
        this.lastError = restartRes.error || 'Falha na inicialização; rollback automático aplicado.';
        this.setPhase('rolled_back', 100, this.lastError);
        return this.getStatus();
      }

      this.hasUpdate = false;
      this.store.clearFailedCommit(toCommit);
      this.store.updateUpdaterState({ pendingVerification: null });
      this.store.addUpdaterHistory({
        id: `upd-${Date.now()}`,
        timestamp: new Date().toISOString(),
        fromCommit,
        toCommit,
        status: 'success',
        message: `Atualizado com sucesso de ${fromCommit.slice(0, 7)} para ${toCommit.slice(0, 7)}.`,
        changelog: commits,
        durationMs: Date.now() - startMs,
      });
      this.setPhase('up_to_date', 100, `Atualizado para ${toCommit.slice(0, 7)} com sucesso.`);
      return this.getStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro desconhecido durante atualização.';
      this.lastError = msg;

      const rolledBack = this.phase === 'rolled_back';
      if (!rolledBack) {
        this.store.addUpdaterHistory({
          id: `upd-${Date.now()}`,
          timestamp: new Date().toISOString(),
          fromCommit: fromCommit || 'desconhecido',
          toCommit: toCommit || 'desconhecido',
          status: 'failed',
          message: msg,
          changelog: this.changelog,
          durationMs: Date.now() - startMs,
        });
        this.setPhase('error', 0, msg);
      }
      return this.getStatus();
    } finally {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      releaseFileLock(applyLockPath);
      this.updateInProgress = false;
    }
  }

  private async performRollback(backupDir: string, previousCommit: string, reason: string): Promise<void> {
    if (fs.existsSync(backupDir)) {
      await restoreFromBackup(this.appDir, backupDir, previousCommit);
    } else if (previousCommit) {
      await this.runner.run('git', ['reset', '--hard', previousCommit], { cwd: this.appDir });
      await this.runner.run(
        'git',
        [
          'clean',
          '-fd',
          '-e',
          'data',
          '-e',
          '.git',
          '-e',
          'node_modules',
          '-e',
          '.updater-staging',
          '-e',
          '.updater-backup',
          '-e',
          '.playwright-cli',
          '-e',
          '.env',
        ],
        { cwd: this.appDir },
      );
    }
    this.setPhase('rolled_back', 100, `Rollback automático concluído: ${reason}`);
  }
}
