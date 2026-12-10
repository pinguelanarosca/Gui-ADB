import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { LocalStore } from '../storage';
import { CommandRunner, DefaultCommandRunner, GitAutoUpdater } from './gitUpdater';
import { probeHealth, runSupervisedRestart, SupervisorHandoff } from './supervisor';

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Falha ao alocar porta livre'));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHttpHealth(
  url: string,
  expectedCommit?: string,
  timeoutMs = 15000,
): Promise<{ ok: boolean; commit?: string; depVersion?: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const json = (await res.json()) as { ok: boolean; commit?: string; depVersion?: string };
        if (json.ok && (!expectedCommit || json.commit === expectedCommit)) {
          return json;
        }
      }
    } catch {
      // wait and retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timeout aguardando ${url} (commit esperado: ${expectedCommit || 'qualquer'})`);
}

async function killTreeByPortCheck(pid: number | undefined) {
  if (!pid) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return;
  }
  await new Promise((r) => setTimeout(r, 300));
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // ignore
  }
}

async function setupRealProcessEnv(t: test.TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-real-sup-'));
  const remoteDir = path.join(base, 'remote.git');
  const authorDir = path.join(base, 'author');
  const appDir = path.join(base, 'app');
  const dataDir = path.join(appDir, 'data');
  const port = await getFreePort();

  const spawnedPids: number[] = [];
  t.after(async () => {
    for (const pid of spawnedPids) {
      await killTreeByPortCheck(pid);
    }
    // Also clean any restored server listening on `port`
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) {
        const json = (await res.json()) as { pid?: number };
        await killTreeByPortCheck(json.pid);
      }
    } catch {
      // already stopped
    }
    fs.rmSync(base, { recursive: true, force: true });
  });

  fs.mkdirSync(remoteDir, { recursive: true });
  await git(remoteDir, ['init', '--bare', '--initial-branch=main']);
  await execFileAsync('git', ['clone', remoteDir, authorDir]);
  await git(authorDir, ['config', 'user.email', 'ci@adbcontrol.local']);
  await git(authorDir, ['config', 'user.name', 'CI']);

  const createServerScript = (commitMode: 'from-env' | 'crash' | 'wrong-commit') => `
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

if (${JSON.stringify(commitMode)} === 'crash') {
  console.error('Simulated boot crash in updated v2 server');
  process.exit(1);
}

const port = Number(process.env.PORT);
const cwd = process.cwd();
let commit = 'unknown';
try {
  commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
} catch {}
if (${JSON.stringify(commitMode)} === 'wrong-commit') {
  commit = '0000000deadbeefwrongcommit';
}

let depVersion = 'none';
try {
  depVersion = fs.readFileSync(path.join(cwd, 'node_modules/fake-dep/version.txt'), 'utf8').trim();
} catch {}

const server = http.createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'adb-control-center', commit, depVersion, port, pid: process.pid }));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(port, '127.0.0.1', () => {
  console.log('Test server listening on', port, 'commit', commit);
});
`;

  fs.writeFileSync(
    path.join(authorDir, 'package.json'),
    JSON.stringify({
      name: 'adb-control-center-test',
      version: '1.0.0',
      type: 'module',
      scripts: { build: 'node build.mjs' },
    }),
  );
  fs.writeFileSync(
    path.join(authorDir, 'build.mjs'),
    `import fs from 'node:fs'; fs.mkdirSync('dist', { recursive: true }); fs.writeFileSync('dist/index.html', '<h1>v1-dist</h1>');`,
  );
  fs.writeFileSync(path.join(authorDir, 'server.mjs'), createServerScript('from-env'));
  fs.writeFileSync(path.join(authorDir, '.gitignore'), 'node_modules/\ndist/\ndata/\n.updater-staging/\n.updater-backup/\n');

  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'Release v1']);
  await git(authorDir, ['push', '-u', 'origin', 'main']);

  await execFileAsync('git', ['clone', remoteDir, appDir]);
  await git(appDir, ['config', 'user.email', 'local@adbcontrol.local']);
  await git(appDir, ['config', 'user.name', 'Local']);

  // Build v1 dist and seed v1 node_modules/fake-dep
  await execFileAsync('node', ['build.mjs'], { cwd: appDir });
  fs.mkdirSync(path.join(appDir, 'node_modules/fake-dep'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'node_modules/fake-dep/version.txt'), 'v1-dep');

  fs.mkdirSync(dataDir, { recursive: true });
  const store = new LocalStore(dataDir);
  store.updateSettings({
    defaultExportDir: '/persisted/exports',
    updater: {
      autoUpdateEnabled: true,
      checkIntervalMinutes: 30,
      remoteName: 'origin',
      repoUrl: remoteDir,
      branch: 'main',
    },
  });

  const v1Commit = await git(appDir, ['rev-parse', 'HEAD']);

  // Start REAL v1 server child process
  const v1Proc = spawn(process.execPath, [path.join(appDir, 'server.mjs')], {
    cwd: appDir,
    env: { ...process.env, PORT: String(port) },
    stdio: 'ignore',
  });
  if (v1Proc.pid) spawnedPids.push(v1Proc.pid);

  const h1 = await waitForHttpHealth(`http://127.0.0.1:${port}/api/health`, v1Commit);
  assert.equal(h1.depVersion, 'v1-dep');

  return { base, remoteDir, authorDir, appDir, dataDir, port, store, v1Commit, v1Proc, createServerScript, spawnedPids };
}

test('Supervisor externo real: falha de inicialização com mudança de dependências restaura código, dist, node_modules, git e bloqueia loop', async (t) => {
  const { authorDir, appDir, dataDir, port, store, v1Commit, v1Proc, createServerScript } = await setupRealProcessEnv(t);

  // Push broken v2 commit that ALSO changes package.json (deps) and dist/
  fs.writeFileSync(
    path.join(authorDir, 'package.json'),
    JSON.stringify({
      name: 'adb-control-center-test',
      version: '1.0.1',
      type: 'module',
      dependencies: { 'fake-dep': '^2.0.0' },
      scripts: { build: 'node build.mjs' },
    }),
  );
  fs.writeFileSync(
    path.join(authorDir, 'build.mjs'),
    `import fs from 'node:fs'; fs.mkdirSync('dist', { recursive: true }); fs.writeFileSync('dist/index.html', '<h1>v2-broken-dist</h1>');`,
  );
  fs.writeFileSync(path.join(authorDir, 'server.mjs'), createServerScript('crash'));
  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'Broken v2 with dep bump']);
  await git(authorDir, ['push', 'origin', 'main']);
  const v2Commit = await git(authorDir, ['rev-parse', 'HEAD']);

  const baseRunner = new DefaultCommandRunner();
  const runner: CommandRunner = {
    async run(cmd, args, opts) {
      if (cmd === 'npm' && (args[0] === 'install' || args[0] === 'ci')) {
        // Simulate dependency upgrade inside staging node_modules
        const stageDepDir = path.join(opts?.cwd || '', 'node_modules/fake-dep');
        fs.mkdirSync(stageDepDir, { recursive: true });
        fs.writeFileSync(path.join(stageDepDir, 'version.txt'), 'v2-broken-dep');
        return { exitCode: 0, stdout: 'installed v2-broken-dep', stderr: '' };
      }
      if (cmd === 'npm' && args[0] === 'run' && args[1] === 'build') {
        return baseRunner.run('node', ['build.mjs'], opts);
      }
      return baseRunner.run(cmd, args, opts);
    },
  };

  const supervisorScript = path.resolve(process.cwd(), 'server/updater/supervisor.ts');
  let supExitCode: number | null = null;
  let supDonePromise: Promise<void> | null = null;

  const updater = new GitAutoUpdater(appDir, store, runner, {
    waitForActiveAdbOps: async () => {},
    getActiveAdbOpsCount: () => 0,
    restartApplication: async (ctx) => {
      const handoffPath = path.join(ctx.dataDir, 'test-handoff.json');
      const handoff: SupervisorHandoff = {
        appDir: ctx.appDir,
        backupDir: ctx.backupDir,
        dataDir: ctx.dataDir,
        fromCommit: ctx.fromCommit,
        toCommit: ctx.toCommit,
        healthUrl: `http://127.0.0.1:${port}/api/health`,
        oldPid: v1Proc.pid,
        mode: 'process',
        startCommand: {
          cmd: process.execPath,
          args: [path.join(ctx.appDir, 'server.mjs')],
          env: { PORT: String(port) },
        },
        startupTimeoutMs: 4000,
        pollIntervalMs: 120,
        changelog: ctx.changelog,
        startedAt: ctx.startedAt,
        logFile: path.join(ctx.dataDir, 'supervisor-test.log'),
      };
      fs.writeFileSync(handoffPath, JSON.stringify(handoff, null, 2), 'utf-8');

      // Spawn REAL external supervisor OS process, then terminate old v1 process
      const supProc = spawn(process.execPath, ['--import', 'tsx', supervisorScript, '--config', handoffPath], {
        cwd: process.cwd(),
        stdio: 'ignore',
      });
      supDonePromise = new Promise<void>((resolve) => {
        supProc.on('exit', (code) => {
          supExitCode = code;
          resolve();
        });
      });

      v1Proc.kill('SIGTERM');
      return { ok: true, supervisedAsync: true };
    },
  });

  await updater.applyUpdate();
  assert.ok(supDonePromise);
  await supDonePromise;
  assert.equal(supExitCode, 0);

  // Verify REAL restored v1 process is listening on /api/health with v1Commit & v1-dep!
  const restoredHealth = await waitForHttpHealth(`http://127.0.0.1:${port}/api/health`, v1Commit, 5000);
  assert.equal(restoredHealth.commit, v1Commit);
  assert.equal(restoredHealth.depVersion, 'v1-dep');

  // Verify Git HEAD, dist/, node_modules/, and local data/ were ALL restored cleanly
  assert.equal(await git(appDir, ['rev-parse', 'HEAD']), v1Commit);
  assert.equal(fs.readFileSync(path.join(appDir, 'dist/index.html'), 'utf-8'), '<h1>v1-dist</h1>');
  assert.equal(fs.readFileSync(path.join(appDir, 'node_modules/fake-dep/version.txt'), 'utf-8'), 'v1-dep');

  // Verify rollback history and anti-loop record in persisted LocalStore
  const reloadedStore = new LocalStore(dataDir);
  assert.equal(reloadedStore.getSettings().defaultExportDir, '/persisted/exports');
  assert.equal(reloadedStore.getUpdaterHistory()[0].status, 'rolled_back');
  const blocked = reloadedStore.getFailedCommit(v2Commit);
  assert.ok(blocked);
  assert.equal(blocked.commit, v2Commit);

  // Anti-loop check: automatic update check MUST NOT re-attempt broken v2Commit!
  const autoUpdater = new GitAutoUpdater(appDir, reloadedStore, runner, {
    waitForActiveAdbOps: async () => {},
    getActiveAdbOpsCount: () => 0,
    restartApplication: async () => {
      throw new Error('Loop infinito! Não deveria reiniciar no commit bloqueado v2.');
    },
  });
  const autoStatus = await autoUpdater.checkAndMaybeUpdate(true);
  assert.equal(autoStatus.phase, 'rolled_back');
  assert.ok(autoStatus.lastError?.includes('evitar loop'));
  assert.equal(await git(appDir, ['rev-parse', 'HEAD']), v1Commit);
});

test('Supervisor externo real: rejeita servidor saudável que responde com commit incorreto em /api/health e executa rollback', async (t) => {
  const { authorDir, appDir, dataDir, port, store, v1Commit, v1Proc, createServerScript } = await setupRealProcessEnv(t);

  // Push v2 whose server starts & returns HTTP 200 on /api/health, but with WRONG commit hash!
  fs.writeFileSync(path.join(authorDir, 'server.mjs'), createServerScript('wrong-commit'));
  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'Mismatched commit health response']);
  await git(authorDir, ['push', 'origin', 'main']);

  const baseRunner = new DefaultCommandRunner();
  const runner: CommandRunner = {
    async run(cmd, args, opts) {
      if (cmd === 'npm' && args[0] === 'run' && args[1] === 'build') {
        return baseRunner.run('node', ['build.mjs'], opts);
      }
      return baseRunner.run(cmd, args, opts);
    },
  };

  const supervisorScript = path.resolve(process.cwd(), 'server/updater/supervisor.ts');
  let supDonePromise: Promise<void> | null = null;

  const updater = new GitAutoUpdater(appDir, store, runner, {
    waitForActiveAdbOps: async () => {},
    getActiveAdbOpsCount: () => 0,
    restartApplication: async (ctx) => {
      const handoffPath = path.join(ctx.dataDir, 'test-handoff-mismatch.json');
      const handoff: SupervisorHandoff = {
        appDir: ctx.appDir,
        backupDir: ctx.backupDir,
        dataDir: ctx.dataDir,
        fromCommit: ctx.fromCommit,
        toCommit: ctx.toCommit,
        healthUrl: `http://127.0.0.1:${port}/api/health`,
        oldPid: v1Proc.pid,
        mode: 'process',
        startCommand: {
          cmd: process.execPath,
          args: [path.join(ctx.appDir, 'server.mjs')],
          env: { PORT: String(port) },
        },
        startupTimeoutMs: 1600,
        pollIntervalMs: 150,
        changelog: ctx.changelog,
        startedAt: ctx.startedAt,
      };
      fs.writeFileSync(handoffPath, JSON.stringify(handoff, null, 2), 'utf-8');

      const supProc = spawn(process.execPath, ['--import', 'tsx', supervisorScript, '--config', handoffPath], {
        cwd: process.cwd(),
        stdio: 'ignore',
      });
      supDonePromise = new Promise<void>((resolve) => supProc.on('exit', () => resolve()));
      v1Proc.kill('SIGTERM');
      return { ok: true, supervisedAsync: true };
    },
  });

  await updater.applyUpdate();
  assert.ok(supDonePromise);
  await supDonePromise;

  const restoredHealth = await waitForHttpHealth(`http://127.0.0.1:${port}/api/health`, v1Commit, 5000);
  assert.equal(restoredHealth.commit, v1Commit);
  assert.equal(await git(appDir, ['rev-parse', 'HEAD']), v1Commit);
  const reloaded = new LocalStore(dataDir);
  assert.equal(reloaded.getUpdaterHistory()[0].status, 'rolled_back');
});

test('probeHealth rejeita HTTP!=200, service ausente, porta/pid inválidos, PID antigo, PID divergente e ausência de commit', async (t) => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/http-201') {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'adb-control-center', commit: 'abc1234', port: 3040, pid: 888 }));
      return;
    }
    if (req.url === '/bad-service') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'other-service', commit: 'abc1234', port: 3040, pid: 888 }));
      return;
    }
    if (req.url === '/missing-port') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'adb-control-center', commit: 'abc1234', pid: 888 }));
      return;
    }
    if (req.url === '/missing-pid') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'adb-control-center', commit: 'abc1234', port: 3040, pid: 0 }));
      return;
    }
    if (req.url === '/wrong-port') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'adb-control-center', commit: 'abc1234', port: 9999, pid: 100 }));
      return;
    }
    if (req.url === '/old-pid') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'adb-control-center', commit: 'abc1234', port: 3040, pid: 555 }));
      return;
    }
    if (req.url === '/no-commit') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'adb-control-center', port: 3040, pid: 888 }));
      return;
    }
    if (req.url === '/ok') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'adb-control-center', commit: 'abc1234', port: 3040, pid: 888 }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}`;
  t.after(() => new Promise<void>((resolve) => srv.close(() => resolve())));

  const badStatus = await probeHealth(`${base}/http-201`, 'abc1234', { expectedPort: 3040 });
  assert.equal(badStatus.healthy, false);
  assert.match(badStatus.error || '', /HTTP inesperado 201/);

  const badSvc = await probeHealth(`${base}/bad-service`, 'abc1234', { expectedPort: 3040 });
  assert.equal(badSvc.healthy, false);
  assert.match(badSvc.error || '', /Serviço inesperado/);

  const missingPort = await probeHealth(`${base}/missing-port`, 'abc1234', { expectedPort: 3040 });
  assert.equal(missingPort.healthy, false);
  assert.match(missingPort.error || '', /Porta ausente/);

  const missingPid = await probeHealth(`${base}/missing-pid`, 'abc1234', { expectedPort: 3040 });
  assert.equal(missingPid.healthy, false);
  assert.match(missingPid.error || '', /PID ausente/);

  const badPort = await probeHealth(`${base}/wrong-port`, 'abc1234', { expectedPort: 3040 });
  assert.equal(badPort.healthy, false);
  assert.match(badPort.error || '', /Porta em \/api\/health/);

  const badForbid = await probeHealth(`${base}/old-pid`, 'abc1234', { expectedPort: 3040, forbidPid: 555 });
  assert.equal(badForbid.healthy, false);
  assert.match(badForbid.error || '', /Processo antigo/);

  const badPid = await probeHealth(`${base}/ok`, 'abc1234', { expectedPort: 3040, expectedPid: 999 });
  assert.equal(badPid.healthy, false);
  assert.match(badPid.error || '', /PID em \/api\/health/);

  const noCommit = await probeHealth(`${base}/no-commit`, 'abc1234', { expectedPort: 3040 });
  assert.equal(noCommit.healthy, false);
  assert.match(noCommit.error || '', /não informou o commit/);

  const good = await probeHealth(`${base}/ok`, 'abc1234', {
    expectedPort: 3040,
    forbidPid: 555,
    expectedPid: 888,
  });
  assert.equal(good.healthy, true);
});

test('runSupervisedRestart emite readyFile no handshake, limpa runtimeCopyDir após sucesso e respeita lock concorrente', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-sup-clean-'));
  const appDir = path.join(tmp, 'app');
  const backupDir = path.join(tmp, 'backup');
  const dataDir = path.join(tmp, 'data');
  const runtimeCopyDir = path.join(dataDir, 'updater-runtime-123');
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(runtimeCopyDir, { recursive: true });
  fs.writeFileSync(path.join(runtimeCopyDir, 'supervisor.ts'), '// runtime copy');

  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 1. Concurrent supervisor lock rejection when held by a live PID
  const lockFile = path.join(dataDir, 'updater-supervisor.lock');
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid }), 'utf-8');
  const lockedRes = await runSupervisedRestart({
    appDir,
    backupDir,
    dataDir,
    lockFile,
    fromCommit: '0000000',
    toCommit: '1111111',
    healthUrl: 'http://127.0.0.1:9999/api/health',
    mode: 'process',
  });
  assert.equal(lockedRes.ok, false);
  assert.match(lockedRes.error || '', /outro supervisor/i);
  fs.unlinkSync(lockFile);

  // 2. Successful readiness handshake + cleanup
  const commit = '11223344556677889900';
  const srvPort = await getFreePort();
  const serverFile = path.join(appDir, 'mini-health.mjs');
  const readyFile = path.join(dataDir, 'ready-signal.json');
  fs.writeFileSync(
    serverFile,
    `import http from 'node:http';
const s = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, service: 'adb-control-center', commit: ${JSON.stringify(commit)}, port: ${srvPort}, pid: process.pid }));
});
s.listen(${srvPort}, '127.0.0.1');
`,
  );

  const res = await runSupervisedRestart({
    appDir,
    backupDir,
    dataDir,
    runtimeCopyDir,
    readyFile,
    lockFile,
    fromCommit: '0000000',
    toCommit: commit,
    healthUrl: `http://127.0.0.1:${srvPort}/api/health`,
    expectedPort: srvPort,
    mode: 'process',
    startCommand: {
      cmd: process.execPath,
      args: [serverFile],
      env: {},
    },
    startupTimeoutMs: 5000,
    pollIntervalMs: 100,
  });

  try {
    const h = await fetch(`http://127.0.0.1:${srvPort}/api/health`);
    const j = (await h.json()) as { pid?: number };
    await killTreeByPortCheck(j.pid);
  } catch {
    // ignore
  }

  assert.equal(res.ok, true);
  assert.equal(fs.existsSync(runtimeCopyDir), false);
  assert.equal(fs.existsSync(readyFile), false);
  assert.equal(fs.existsSync(lockFile), false);
});
