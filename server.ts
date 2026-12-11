import { execFileSync, spawn } from 'child_process';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { AdbRunner } from './server/adb/runner';
import { createApiApp } from './server/app';
import { DEFAULT_LOCAL_PORT } from './server/network/portManager';
import { OperationQueue } from './server/queue/operationQueue';
import { ScrcpyManager } from './server/scrcpy/manager';
import { LocalStore } from './server/storage';
import { GitAutoUpdater } from './server/updater/gitUpdater';
import { SupervisorHandoff } from './server/updater/supervisor';

const IS_AI_STUDIO_CONTAINER =
  process.env.DISABLE_HMR === 'true' ||
  (process.env.PORT === '3000' && process.env.ADB_CC_LOCAL_ONLY !== '1' && !process.env.ADB_CC_HOST);
const BIND_HOST = process.env.ADB_CC_HOST || (IS_AI_STUDIO_CONTAINER ? '0.0.0.0' : '127.0.0.1');
const LOCAL_ONLY = process.env.ADB_CC_LOCAL_ONLY === '1' || BIND_HOST === '127.0.0.1';

const appDir = process.cwd();
const store = new LocalStore();
const PORT = IS_AI_STUDIO_CONTAINER
  ? Number(process.env.PORT || 3000)
  : Number(process.env.PORT || store.getRuntimePort(DEFAULT_LOCAL_PORT));

function readBootCommit(dir: string): string {
  if (process.env.ADB_CC_EXPECTED_COMMIT) {
    return process.env.ADB_CC_EXPECTED_COMMIT;
  }
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, timeout: 4000, encoding: 'utf-8' }).trim();
  } catch {
    return 'sem-repositorio-git';
  }
}

function readBootVersion(dir: string): string {
  try {
    const raw = fs.readFileSync(path.join(dir, 'package.json'), 'utf-8');
    return (JSON.parse(raw) as { version?: string }).version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function prepareTrustedSupervisorRuntime(
  appRoot: string,
  backupDir: string,
  dataDir: string,
): { runtimeDir: string; entryFile: string; cwd: string } {
  const runtimeDir = path.join(dataDir, `updater-runtime-${Date.now()}`);
  const updaterDir = path.join(runtimeDir, 'server', 'updater');
  fs.mkdirSync(updaterDir, { recursive: true });

  const pickSource = (relPath: string): string => {
    const backupCandidate = path.join(backupDir, relPath);
    if (fs.existsSync(backupCandidate)) return backupCandidate;
    return path.join(appRoot, relPath);
  };

  fs.copyFileSync(pickSource('server/updater/supervisor.ts'), path.join(updaterDir, 'supervisor.ts'));
  fs.copyFileSync(pickSource('server/storage.ts'), path.join(runtimeDir, 'server', 'storage.ts'));
  fs.copyFileSync(pickSource('server/types.ts'), path.join(runtimeDir, 'server', 'types.ts'));

  const pkgSrc = pickSource('package.json');
  if (fs.existsSync(pkgSrc)) {
    fs.copyFileSync(pkgSrc, path.join(runtimeDir, 'package.json'));
  }

  const backupModules = path.join(backupDir, 'node_modules');
  const appModules = path.join(appRoot, 'node_modules');
  const targetModules = path.join(runtimeDir, 'node_modules');
  const resolvedModules = fs.existsSync(backupModules) ? backupModules : fs.existsSync(appModules) ? appModules : null;
  if (resolvedModules) {
    fs.symlinkSync(resolvedModules, targetModules, 'dir');
  }

  return {
    runtimeDir,
    entryFile: path.join(updaterDir, 'supervisor.ts'),
    cwd: runtimeDir,
  };
}

function hasSystemdRunUser(): boolean {
  try {
    execFileSync('systemd-run', ['--user', '--version'], { timeout: 2000, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function isSupervisorLockActive(lockPath: string): boolean {
  if (!fs.existsSync(lockPath)) return false;
  try {
    const data = JSON.parse(fs.readFileSync(lockPath, 'utf-8')) as { pid?: number };
    if (data?.pid) {
      process.kill(data.pid, 0);
      return true;
    }
  } catch {
    // stale or invalid lock
  }
  return false;
}

async function waitForSupervisorReady(
  readyFile: string,
  childState: { exited: boolean; code: number | null; error?: string },
  timeoutMs = 8000,
): Promise<{ ready: boolean; error?: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(readyFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(readyFile, 'utf-8')) as { ok?: boolean };
        if (parsed?.ok) return { ready: true };
      } catch {
        // file still settling
      }
    }
    if (childState.exited) {
      return {
        ready: false,
        error: childState.error || `Supervisor encerrou antes de confirmar prontidão (código ${childState.code ?? 'desconhecido'}).`,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  return { ready: false, error: 'Timeout aguardando sinal de prontidão do supervisor antes de encerrar servidor atual.' };
}

const BOOT_COMMIT = readBootCommit(appDir);
const BOOT_VERSION = readBootVersion(appDir);

const adb = new AdbRunner();
const scrcpy = new ScrcpyManager();
const opQueue = new OperationQueue(adb, store);

const updater = new GitAutoUpdater(appDir, store, undefined, {
  waitForActiveAdbOps: () => opQueue.waitUntilIdle(),
  getActiveAdbOpsCount: () => opQueue.getActiveCount(),
  restartApplication: async ({ appDir: dir, backupDir, dataDir, fromCommit, toCommit, changelog, startedAt }) => {
    try {
      const serverEntry = path.join(dir, 'server.ts');
      if (!fs.existsSync(serverEntry)) {
        return { ok: false, error: 'Arquivo server.ts ausente após atualização.' };
      }

      const supervisorEnabled =
        process.env.ADB_CC_MANAGED_BY_SYSTEMD === '1' || process.env.ADB_CC_ALLOW_SELF_RESTART === '1';

      if (supervisorEnabled) {
        const lockFile = path.join(dataDir, 'updater-supervisor.lock');
        if (isSupervisorLockActive(lockFile)) {
          return { ok: false, error: 'Já existe um supervisor de atualização em execução.' };
        }

        const handoffPath = path.join(dataDir, 'updater-handoff.json');
        const readyFile = path.join(dataDir, `updater-ready-${Date.now()}.json`);
        const trustedRuntime = prepareTrustedSupervisorRuntime(dir, backupDir, dataDir);
        const systemdMode = process.env.ADB_CC_MANAGED_BY_SYSTEMD === '1';
        const scopeUnit = `adb-cc-supervisor-${Date.now()}.scope`;
        const useSystemdScope = systemdMode && hasSystemdRunUser();

        const handoff: SupervisorHandoff = {
          appDir: dir,
          backupDir,
          dataDir,
          fromCommit,
          toCommit,
          healthUrl: `http://127.0.0.1:${PORT}/api/health`,
          oldPid: process.pid,
          expectedPort: PORT,
          runtimeCopyDir: trustedRuntime.runtimeDir,
          systemdScopeUnit: useSystemdScope ? scopeUnit : undefined,
          readyFile,
          lockFile,
          mode: systemdMode ? 'systemd' : 'process',
          systemdService: process.env.ADB_CC_SYSTEMD_SERVICE || 'adb-control-center.service',
          startCommand: {
            cmd: process.execPath,
            args: ['--import', 'tsx', serverEntry],
            env: {
              NODE_ENV: 'production',
              PORT: String(PORT),
              ADB_CC_HOST: BIND_HOST,
              ADB_CC_LOCAL_ONLY: process.env.ADB_CC_LOCAL_ONLY || '1',
              ADB_CC_DATA_DIR: dataDir,
              ADB_CC_ALLOW_SELF_RESTART: '1',
            },
          },
          startupTimeoutMs: 25000,
          pollIntervalMs: 300,
          changelog,
          startedAt,
          logFile: path.join(dataDir, 'updater-supervisor.log'),
        };

        fs.writeFileSync(handoffPath, JSON.stringify(handoff, null, 2), 'utf-8');

        const supLogFd = fs.openSync(path.join(dataDir, 'updater-supervisor.log'), 'a');
        let supCmd = process.execPath;
        let supArgs = ['--import', 'tsx', trustedRuntime.entryFile, '--config', handoffPath];

        if (useSystemdScope) {
          supCmd = 'systemd-run';
          supArgs = [
            '--user',
            '--scope',
            `--unit=${scopeUnit}`,
            '--quiet',
            '--collect',
            process.execPath,
            '--import',
            'tsx',
            trustedRuntime.entryFile,
            '--config',
            handoffPath,
          ];
        }

        const childState = { exited: false, code: null as number | null, error: undefined as string | undefined };
        const supChild = spawn(supCmd, supArgs, {
          cwd: trustedRuntime.cwd,
          detached: true,
          stdio: ['ignore', supLogFd, supLogFd],
          env: { ...process.env, NODE_ENV: 'production' },
        });
        supChild.on('exit', (code) => {
          childState.exited = true;
          childState.code = code;
        });
        supChild.on('error', (err) => {
          childState.exited = true;
          childState.code = 1;
          childState.error = err.message;
        });
        supChild.unref();
        try {
          fs.closeSync(supLogFd);
        } catch {
          // ignore
        }

        const readiness = await waitForSupervisorReady(readyFile, childState, 8000);
        if (!readiness.ready) {
          if (supChild.pid) {
            try {
              process.kill(supChild.pid, 'SIGTERM');
            } catch {
              // ignore
            }
          }
          fs.rmSync(readyFile, { force: true });
          fs.rmSync(handoffPath, { force: true });
          fs.rmSync(trustedRuntime.runtimeDir, { recursive: true, force: true });
          return {
            ok: false,
            error: readiness.error || 'Supervisor não ficou pronto a tempo; servidor atual mantido ativo.',
          };
        }

        setTimeout(() => {
          scrcpy.stopAll();
          process.exit(0);
        }, 250);

        return { ok: true, supervisedAsync: true };
      }

      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Erro ao reiniciar aplicação.' };
    }
  },
});

if (process.env.ADB_CC_DISABLE_UPDATER_SCHEDULER !== '1') {
  updater.startScheduler();
}

const app = createApiApp({
  adb,
  store,
  opQueue,
  scrcpy,
  updater,
  bootCommit: BOOT_COMMIT,
  bootVersion: BOOT_VERSION,
  port: PORT,
  bindHost: BIND_HOST,
  localOnly: LOCAL_ONLY,
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(appDir, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, BIND_HOST, () => {
    console.log(`ADB Control Center rodando em http://${BIND_HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Falha ao iniciar servidor:', err);
  process.exit(1);
});
