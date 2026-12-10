import { execFile, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { promisify } from 'util';
import { LocalStore } from '../storage';
import { GitCommitInfo } from '../types';

const execFileAsync = promisify(execFile);

export interface SupervisorHandoff {
  appDir: string;
  backupDir: string;
  dataDir: string;
  fromCommit: string;
  toCommit: string;
  healthUrl: string;
  oldPid?: number;
  expectedPort?: number;
  runtimeCopyDir?: string;
  systemdScopeUnit?: string;
  mode: 'systemd' | 'process';
  systemdService?: string;
  startCommand?: {
    cmd: string;
    args: string[];
    env?: Record<string, string>;
  };
  startupTimeoutMs?: number;
  pollIntervalMs?: number;
  changelog?: GitCommitInfo[];
  startedAt?: string;
  logFile?: string;
}

export interface SupervisorResult {
  ok: boolean;
  rolledBack: boolean;
  restoredHealthy: boolean;
  activeCommit?: string | null;
  error?: string;
}

const PRESERVED_APP_DIRS = new Set([
  'data',
  '.git',
  'node_modules',
  '.updater-staging',
  '.updater-backup',
  '.playwright-cli',
]);

export function copyTreeSync(srcDir: string, destDir: string, excludeNames: Set<string>): void {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (excludeNames.has(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeSync(srcPath, destPath, new Set());
    } else if (entry.isSymbolicLink()) {
      const link = fs.readlinkSync(srcPath);
      try {
        fs.unlinkSync(destPath);
      } catch {
        // ignore
      }
      fs.symlinkSync(link, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export function cleanAppFilesExceptPreserved(targetDir: string, preserveNames: Set<string>): void {
  if (!fs.existsSync(targetDir)) return;
  for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
    if (preserveNames.has(entry.name)) continue;
    fs.rmSync(path.join(targetDir, entry.name), { recursive: true, force: true });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitForPidExit(pid: number | undefined, timeoutMs = 10000): Promise<void> {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return;
    await sleep(120);
  }
  if (isPidAlive(pid)) {
    try {
      process.kill(pid, 'SIGTERM');
      await sleep(500);
    } catch {
      // ignore
    }
  }
}

export interface HealthProbeResponse {
  ok: boolean;
  service?: string;
  commit?: string | null;
  version?: string;
  port?: number;
  pid?: number;
}

export interface HealthProbeOptions {
  expectedPort?: number;
  forbidPid?: number;
  expectedPid?: number;
}

export async function probeHealth(
  healthUrl: string,
  expectedCommit: string,
  opts?: HealthProbeOptions,
): Promise<{ healthy: boolean; body?: HealthProbeResponse; error?: string }> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(healthUrl, { signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) {
      return { healthy: false, error: `HTTP ${res.status}` };
    }
    const json = (await res.json()) as HealthProbeResponse;
    if (!json || json.ok !== true) {
      return { healthy: false, body: json, error: 'Resposta /api/health não retornou ok=true.' };
    }
    if (json.service && json.service !== 'adb-control-center') {
      return {
        healthy: false,
        body: json,
        error: `Serviço inesperado em /api/health (${json.service}).`,
      };
    }
    if (opts?.expectedPort && Number(json.port) !== opts.expectedPort) {
      return {
        healthy: false,
        body: json,
        error: `Porta em /api/health (${json.port}) diverge da esperada (${opts.expectedPort}).`,
      };
    }
    if (opts?.forbidPid && json.pid === opts.forbidPid) {
      return {
        healthy: false,
        body: json,
        error: `Processo antigo (PID ${opts.forbidPid}) ainda respondeu em /api/health.`,
      };
    }
    if (opts?.expectedPid && json.pid && json.pid !== opts.expectedPid) {
      return {
        healthy: false,
        body: json,
        error: `PID em /api/health (${json.pid}) diverge do processo iniciado (${opts.expectedPid}).`,
      };
    }
    if (expectedCommit && json.commit && json.commit !== expectedCommit) {
      return {
        healthy: false,
        body: json,
        error: `Commit em execução (${json.commit.slice(0, 7)}) diverge do esperado (${expectedCommit.slice(0, 7)}).`,
      };
    }
    if (expectedCommit && !json.commit) {
      return {
        healthy: false,
        body: json,
        error: 'Endpoint /api/health não informou o commit em execução.',
      };
    }
    return { healthy: true, body: json };
  } catch (err) {
    return { healthy: false, error: err instanceof Error ? err.message : 'Falha de conexão em /api/health' };
  }
}

export async function restoreFromBackup(
  appDir: string,
  backupDir: string,
  previousCommit: string,
): Promise<void> {
  if (!fs.existsSync(backupDir)) {
    throw new Error(`Diretório de backup inexistente: ${backupDir}`);
  }

  // Restore source files, lockfiles and compiled dist/
  cleanAppFilesExceptPreserved(appDir, PRESERVED_APP_DIRS);
  copyTreeSync(backupDir, appDir, new Set(['node_modules', '.git', 'data', 'handoff.json']));

  // Restore previous node_modules when backed up (dependency changes)
  const backupNodeModules = path.join(backupDir, 'node_modules');
  const appNodeModules = path.join(appDir, 'node_modules');
  if (fs.existsSync(backupNodeModules)) {
    fs.rmSync(appNodeModules, { recursive: true, force: true });
    fs.cpSync(backupNodeModules, appNodeModules, { recursive: true });
  }

  if (previousCommit) {
    await execFileAsync('git', ['reset', '--hard', previousCommit], { cwd: appDir });
  }
}

function spawnDetachedServer(config: SupervisorHandoff, commitOverride?: string): { pid?: number; exited: () => { done: boolean; code: number | null } } {
  const cmd = config.startCommand;
  if (!cmd) {
    throw new Error('Comando de inicialização ausente para modo process.');
  }
  let done = false;
  let exitCode: number | null = null;

  const logFd = config.logFile ? fs.openSync(config.logFile, 'a') : 'ignore';
  const child = spawn(cmd.cmd, cmd.args, {
    cwd: config.appDir,
    detached: true,
    stdio: logFd === 'ignore' ? 'ignore' : ['ignore', logFd, logFd],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ...(cmd.env || {}),
      ...(commitOverride ? { ADB_CC_EXPECTED_COMMIT: commitOverride } : {}),
    },
  });

  child.on('exit', (code) => {
    done = true;
    exitCode = code;
  });
  child.on('error', () => {
    done = true;
    exitCode = 1;
  });

  child.unref();
  if (typeof logFd === 'number') {
    try {
      fs.closeSync(logFd);
    } catch {
      // ignore
    }
  }

  return {
    pid: child.pid,
    exited: () => ({ done, code: exitCode }),
  };
}

async function killProcessSafely(pid: number | undefined): Promise<void> {
  if (!pid || !isPidAlive(pid)) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return;
  }
  await waitForPidExit(pid, 3000);
  if (isPidAlive(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
  }
}

function cleanupRuntimeCopy(config: SupervisorHandoff): void {
  if (!config.runtimeCopyDir) return;
  const resolved = path.resolve(config.runtimeCopyDir);
  if (
    resolved !== path.resolve(config.appDir) &&
    resolved !== path.resolve(config.backupDir) &&
    resolved !== path.resolve(config.dataDir)
  ) {
    try {
      fs.rmSync(resolved, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
  }
}

export async function runSupervisedRestart(config: SupervisorHandoff): Promise<SupervisorResult> {
  const startupTimeoutMs = config.startupTimeoutMs ?? 25000;
  const pollIntervalMs = config.pollIntervalMs ?? 300;
  const startedMs = config.startedAt ? Date.parse(config.startedAt) : Date.now();
  const store = new LocalStore(config.dataDir);
  const serviceName = config.systemdService || 'adb-control-center.service';

  try {
    // 1. Wait for previous server process to release port cleanly
    await waitForPidExit(config.oldPid, 10000);

    let spawnedHandle: ReturnType<typeof spawnDetachedServer> | null = null;
    let bootError = '';

    // 2. Start or wait for systemd restart of the NEW commit
    try {
      if (config.mode === 'systemd') {
        await execFileAsync('systemctl', ['--user', 'restart', serviceName]);
      } else {
        spawnedHandle = spawnDetachedServer(config, config.toCommit);
      }

      const deadline = Date.now() + startupTimeoutMs;
      while (Date.now() < deadline) {
        if (spawnedHandle) {
          const state = spawnedHandle.exited();
          if (state.done) {
            bootError = `Novo processo encerrou prematuramente com código ${state.code ?? 'desconhecido'}.`;
            break;
          }
        }

        const probe = await probeHealth(config.healthUrl, config.toCommit, {
          expectedPort: config.expectedPort,
          forbidPid: config.oldPid,
          expectedPid: spawnedHandle?.pid,
        });
        if (probe.healthy) {
          // Success! Update store and clear pending verification / any prior failed marker on this commit
          store.clearFailedCommit(config.toCommit);
          store.updateUpdaterState({ pendingVerification: null });
          store.addUpdaterHistory({
            id: `upd-${Date.now()}`,
            timestamp: new Date().toISOString(),
            fromCommit: config.fromCommit,
            toCommit: config.toCommit,
            status: 'success',
            message: `Atualizado e validado em /api/health (${config.fromCommit.slice(0, 7)} → ${config.toCommit.slice(0, 7)}).`,
            changelog: config.changelog || [],
            durationMs: Math.max(0, Date.now() - startedMs),
          });
          return {
            ok: true,
            rolledBack: false,
            restoredHealthy: false,
            activeCommit: probe.body?.commit ?? config.toCommit,
          };
        }

        bootError = probe.error || 'Timeout aguardando /api/health da nova versão.';
        await sleep(pollIntervalMs);
      }
    } catch (err) {
      bootError = err instanceof Error ? err.message : 'Falha ao inicializar nova versão.';
    }

    // 3. Boot or health validation failed -> STOP broken process and perform FULL ROLLBACK
    const failedNewPid = spawnedHandle?.pid;
    if (config.mode === 'systemd') {
      await execFileAsync('systemctl', ['--user', 'stop', serviceName]).catch(() => undefined);
    } else if (failedNewPid) {
      await killProcessSafely(failedNewPid);
    }

    try {
      await restoreFromBackup(config.appDir, config.backupDir, config.fromCommit);
    } catch (restoreErr) {
      const restoreMsg = restoreErr instanceof Error ? restoreErr.message : 'Falha ao restaurar backup.';
      store.recordFailedCommit(config.toCommit, `${bootError} | Erro no rollback: ${restoreMsg}`);
      store.updateUpdaterState({ pendingVerification: null });
      return {
        ok: false,
        rolledBack: false,
        restoredHealthy: false,
        error: `${bootError} | ${restoreMsg}`,
      };
    }

    // Record rollback & block the failed commit to prevent infinite update/rollback loops
    store.recordFailedCommit(config.toCommit, bootError);
    store.updateUpdaterState({ pendingVerification: null });
    store.addUpdaterHistory({
      id: `upd-${Date.now()}`,
      timestamp: new Date().toISOString(),
      fromCommit: config.fromCommit,
      toCommit: config.toCommit,
      status: 'rolled_back',
      message: `Rollback automático após falha de inicialização/health-check: ${bootError}`,
      changelog: config.changelog || [],
      durationMs: Math.max(0, Date.now() - startedMs),
    });

    // 4. Restart the RESTORED previous version and confirm its /api/health matches fromCommit
    let restoredHealthy = false;
    let restoredHandle: ReturnType<typeof spawnDetachedServer> | null = null;

    try {
      if (config.mode === 'systemd') {
        await execFileAsync('systemctl', ['--user', 'start', serviceName]);
      } else {
        restoredHandle = spawnDetachedServer(config, config.fromCommit);
      }

      const rollbackDeadline = Date.now() + startupTimeoutMs;
      while (Date.now() < rollbackDeadline) {
        if (restoredHandle?.exited().done) break;
        const probe = await probeHealth(config.healthUrl, config.fromCommit, {
          expectedPort: config.expectedPort,
          forbidPid: failedNewPid,
          expectedPid: restoredHandle?.pid,
        });
        if (probe.healthy) {
          restoredHealthy = true;
          break;
        }
        await sleep(pollIntervalMs);
      }
    } catch {
      restoredHealthy = false;
    }

    return {
      ok: false,
      rolledBack: true,
      restoredHealthy,
      activeCommit: restoredHealthy ? config.fromCommit : null,
      error: bootError,
    };
  } finally {
    cleanupRuntimeCopy(config);
  }
}

async function main() {
  const idx = process.argv.indexOf('--config');
  if (idx === -1 || !process.argv[idx + 1]) {
    console.error('Uso: tsx server/updater/supervisor.ts --config <handoff.json>');
    process.exit(2);
  }
  const configPath = path.resolve(process.argv[idx + 1]);
  const raw = fs.readFileSync(configPath, 'utf-8');
  const config = JSON.parse(raw) as SupervisorHandoff;
  const result = await runSupervisedRestart(config);

  try {
    fs.unlinkSync(configPath);
  } catch {
    // ignore
  }

  if (!result.ok && !result.restoredHealthy) {
    process.exit(1);
  }
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  void main();
}
