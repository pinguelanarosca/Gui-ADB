import { execFile } from 'node:child_process';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { LocalStore } from '../storage';
import { CommandRunner, DefaultCommandRunner, GitAutoUpdater } from './gitUpdater';

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function setupTempGitRepos(t: test.TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-updater-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const remoteDir = path.join(base, 'remote.git');
  const authorDir = path.join(base, 'author');
  const appDir = path.join(base, 'app');
  const dataDir = path.join(appDir, 'data');

  fs.mkdirSync(remoteDir, { recursive: true });
  await git(remoteDir, ['init', '--bare', '--initial-branch=main']);

  await execFileAsync('git', ['clone', remoteDir, authorDir]);
  await git(authorDir, ['config', 'user.email', 'ci@adbcontrol.local']);
  await git(authorDir, ['config', 'user.name', 'CI Tester']);

  fs.writeFileSync(
    path.join(authorDir, 'package.json'),
    JSON.stringify({
      name: 'adb-control-center',
      version: '1.0.0',
      scripts: { build: 'node build.mjs' },
    }),
  );
  fs.writeFileSync(
    path.join(authorDir, 'build.mjs'),
    `import fs from 'node:fs'; fs.mkdirSync('dist', { recursive: true }); fs.writeFileSync('dist/index.html', '<h1>v1</h1>');`,
  );
  fs.writeFileSync(path.join(authorDir, 'server.ts'), '// v1 server');
  fs.writeFileSync(path.join(authorDir, 'app.txt'), 'release-v1');

  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'Initial release v1']);
  await git(authorDir, ['push', '-u', 'origin', 'main']);

  await execFileAsync('git', ['clone', remoteDir, appDir]);
  await git(appDir, ['config', 'user.email', 'local@adbcontrol.local']);
  await git(appDir, ['config', 'user.name', 'Local User']);

  // Seed local persisted user data that MUST survive updates and rollbacks
  fs.mkdirSync(dataDir, { recursive: true });
  const store = new LocalStore(dataDir);
  store.updateSettings({
    defaultExportDir: '/custom/user/exports',
    updater: {
      autoUpdateEnabled: true,
      checkIntervalMinutes: 15,
      remoteName: 'origin',
      repoUrl: remoteDir,
      branch: 'main',
    },
  });
  store.addTerminalFavorite({
    id: 'user-fav',
    name: 'Meu Favorito Local',
    command: 'adb devices -l',
    category: 'Teste',
  });

  return { base, remoteDir, authorDir, appDir, dataDir, store };
}

test('1 & 2. Sem alterações -> up_to_date; Novo commit -> detecta atualização independente de versão', async (t) => {
  const { authorDir, appDir, store } = await setupTempGitRepos(t);

  const updater = new GitAutoUpdater(appDir, store, new DefaultCommandRunner(), {
    waitForActiveAdbOps: async () => {},
    getActiveAdbOpsCount: () => 0,
    restartApplication: async () => ({ ok: true }),
  });

  // 1. No changes
  const s1 = await updater.checkForUpdates();
  assert.equal(s1.hasUpdate, false);
  assert.equal(s1.phase, 'up_to_date');

  // 2. Push commit without bumping package.json version
  fs.writeFileSync(path.join(authorDir, 'app.txt'), 'release-v1-patch-commit');
  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'Fix without version bump']);
  await git(authorDir, ['push', 'origin', 'main']);

  const s2 = await updater.checkForUpdates();
  assert.equal(s2.hasUpdate, true);
  assert.equal(s2.phase, 'available');
  assert.equal(s2.changelog.length, 1);
  assert.equal(s2.changelog[0].subject, 'Fix without version bump');
});

test('3, 4, 10, 11. Atualização completa, mudança de dependências, preservação de dados locais e reinicialização', async (t) => {
  const { authorDir, appDir, dataDir, store } = await setupTempGitRepos(t);
  const executedCommands: string[] = [];
  let restartedCommit = '';

  const baseRunner = new DefaultCommandRunner();
  const spyRunner: CommandRunner = {
    async run(cmd, args, opts) {
      executedCommands.push(`${cmd} ${args.join(' ')}`);
      // Intercept npm install/ci in isolated temp test so we don't hit network
      if (cmd === 'npm' && (args[0] === 'install' || args[0] === 'ci')) {
        return { exitCode: 0, stdout: 'mocked offline npm install ok', stderr: '' };
      }
      if (cmd === 'npm' && args[0] === 'run' && args[1] === 'build') {
        return baseRunner.run('node', ['build.mjs'], opts);
      }
      return baseRunner.run(cmd, args, opts);
    },
  };

  // Push commit changing package.json + app code
  fs.writeFileSync(
    path.join(authorDir, 'package.json'),
    JSON.stringify({
      name: 'adb-control-center',
      version: '1.0.0',
      dependencies: { 'new-dep': '^1.0.0' },
      scripts: { build: 'node build.mjs' },
    }),
  );
  fs.writeFileSync(
    path.join(authorDir, 'build.mjs'),
    `import fs from 'node:fs'; fs.mkdirSync('dist', { recursive: true }); fs.writeFileSync('dist/index.html', '<h1>v2</h1>');`,
  );
  fs.writeFileSync(path.join(authorDir, 'app.txt'), 'release-v2');
  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'Update deps and code']);
  await git(authorDir, ['push', 'origin', 'main']);

  const updater = new GitAutoUpdater(appDir, store, spyRunner, {
    waitForActiveAdbOps: async () => {},
    getActiveAdbOpsCount: () => 0,
    restartApplication: async ({ commit }) => {
      restartedCommit = commit;
      return { ok: true };
    },
  });

  const finalStatus = await updater.applyUpdate();
  assert.equal(finalStatus.phase, 'up_to_date');
  assert.equal(fs.readFileSync(path.join(appDir, 'app.txt'), 'utf-8'), 'release-v2');
  assert.equal(fs.readFileSync(path.join(appDir, 'dist', 'index.html'), 'utf-8'), '<h1>v2</h1>');
  assert.ok(executedCommands.some((c) => c.startsWith('npm install')));
  assert.ok(restartedCommit.length >= 7);

  // Verify local data survived intact
  const reloadedStore = new LocalStore(dataDir);
  assert.equal(reloadedStore.getSettings().defaultExportDir, '/custom/user/exports');
  assert.ok(reloadedStore.getTerminalFavorites().some((f) => f.id === 'user-fav'));
});

test('5 & 6. Falha de conexão e falha no download preservam a aplicação funcional', async (t) => {
  const { appDir, store } = await setupTempGitRepos(t);

  // Point to unreachable local path
  updaterConfigBadRemote(store);
  const updater = new GitAutoUpdater(appDir, store, new DefaultCommandRunner(), {
    waitForActiveAdbOps: async () => {},
    getActiveAdbOpsCount: () => 0,
    restartApplication: async () => ({ ok: true }),
  });

  const checkFail = await updater.checkForUpdates();
  assert.equal(checkFail.phase, 'error');
  assert.ok(checkFail.lastError);

  const downloadFail = await updater.applyUpdate();
  assert.equal(downloadFail.phase, 'error');
  assert.equal(fs.readFileSync(path.join(appDir, 'app.txt'), 'utf-8'), 'release-v1');
});

function updaterConfigBadRemote(store: LocalStore) {
  store.updateSettings({
    updater: {
      autoUpdateEnabled: true,
      checkIntervalMinutes: 30,
      remoteName: 'origin',
      repoUrl: '/nonexistent/repo/path.git',
      branch: 'nonexistent-branch',
    },
  });
}

test('7. Falha no build preserva versão funcional em execução sem corromper diretório principal', async (t) => {
  const { authorDir, appDir, store } = await setupTempGitRepos(t);

  // Break build script in remote commit
  fs.writeFileSync(path.join(authorDir, 'build.mjs'), `console.error('build syntax boom'); process.exit(1);`);
  fs.writeFileSync(path.join(authorDir, 'app.txt'), 'broken-release');
  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'Broken build commit']);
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

  const updater = new GitAutoUpdater(appDir, store, runner, {
    waitForActiveAdbOps: async () => {},
    getActiveAdbOpsCount: () => 0,
    restartApplication: async () => ({ ok: true }),
  });

  const res = await updater.applyUpdate();
  assert.equal(res.phase, 'error');
  assert.ok(res.lastError?.includes('Falha no build de produção'));
  // App still has release-v1 intact!
  assert.equal(fs.readFileSync(path.join(appDir, 'app.txt'), 'utf-8'), 'release-v1');
});

test('8 & 9. Falha na inicialização aciona rollback automático preservando dados locais', async (t) => {
  const { authorDir, appDir, dataDir, store } = await setupTempGitRepos(t);
  const v1Commit = await git(appDir, ['rev-parse', 'HEAD']);

  fs.writeFileSync(path.join(authorDir, 'app.txt'), 'release-v2-crashes-on-boot');
  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'Boot crash release']);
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

  const updater = new GitAutoUpdater(appDir, store, runner, {
    waitForActiveAdbOps: async () => {},
    getActiveAdbOpsCount: () => 0,
    restartApplication: async () => ({ ok: false, error: 'Porta 3000 falhou no health-check pós-atualização' }),
  });

  const res = await updater.applyUpdate();
  assert.equal(res.phase, 'rolled_back');
  assert.equal(await git(appDir, ['rev-parse', 'HEAD']), v1Commit);
  assert.equal(fs.readFileSync(path.join(appDir, 'app.txt'), 'utf-8'), 'release-v1');

  const reloaded = new LocalStore(dataDir);
  assert.equal(reloaded.getSettings().defaultExportDir, '/custom/user/exports');
  assert.equal(reloaded.getUpdaterHistory()[0].status, 'rolled_back');
});

test('12. Atualização aguarda operações ADB em andamento antes de instalar e reiniciar', async (t) => {
  const { authorDir, appDir, store } = await setupTempGitRepos(t);

  fs.writeFileSync(path.join(authorDir, 'app.txt'), 'release-v2');
  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'Release v2']);
  await git(authorDir, ['push', 'origin', 'main']);

  let adbOpsActive = 1;
  let waitedForAdb = false;
  let restartedAfterAdbDone = false;

  const baseRunner = new DefaultCommandRunner();
  const runner: CommandRunner = {
    async run(cmd, args, opts) {
      if (cmd === 'npm' && args[0] === 'run' && args[1] === 'build') {
        return baseRunner.run('node', ['build.mjs'], opts);
      }
      return baseRunner.run(cmd, args, opts);
    },
  };

  const updater = new GitAutoUpdater(appDir, store, runner, {
    getActiveAdbOpsCount: () => adbOpsActive,
    waitForActiveAdbOps: async () => {
      waitedForAdb = true;
      await new Promise((r) => setTimeout(r, 40));
      adbOpsActive = 0;
    },
    restartApplication: async () => {
      restartedAfterAdbDone = adbOpsActive === 0;
      return { ok: true };
    },
  });

  const res = await updater.applyUpdate();
  assert.equal(res.phase, 'up_to_date');
  assert.equal(waitedForAdb, true);
  assert.equal(restartedAfterAdbDone, true);
});

test('Proteção contra sobrescrita silenciosa de alterações locais não versionadas', async (t) => {
  const { authorDir, appDir, store } = await setupTempGitRepos(t);

  fs.writeFileSync(path.join(authorDir, 'app.txt'), 'release-v2');
  await git(authorDir, ['add', '.']);
  await git(authorDir, ['commit', '-m', 'Release v2']);
  await git(authorDir, ['push', 'origin', 'main']);

  // Create uncommitted tracked modification locally
  fs.writeFileSync(path.join(appDir, 'app.txt'), 'local-uncommitted-edit');

  const updater = new GitAutoUpdater(appDir, store, new DefaultCommandRunner(), {
    waitForActiveAdbOps: async () => {},
    getActiveAdbOpsCount: () => 0,
    restartApplication: async () => ({ ok: true }),
  });

  const res = await updater.applyUpdate();
  assert.equal(res.phase, 'error');
  assert.ok(res.lastError?.includes('alteração(ões) local(is) não versionada(s)'));
  assert.equal(fs.readFileSync(path.join(appDir, 'app.txt'), 'utf-8'), 'local-uncommitted-edit');
});

test('Repositório padrão de atualizações aponta para pinguelanarosca/Gui-ADB.git', async (t) => {
  const { createDefaultDb, DEFAULT_UPDATER_REPO_URL } = await import('../storage');
  assert.equal(DEFAULT_UPDATER_REPO_URL, 'https://github.com/pinguelanarosca/Gui-ADB.git');

  const defaults = createDefaultDb();
  assert.equal(defaults.settings.updater.repoUrl, 'https://github.com/pinguelanarosca/Gui-ADB.git');
  assert.equal(defaults.settings.updater.branch, 'main');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-store-default-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(tmpDir, 'adb-control-center.json'),
    JSON.stringify({
      settings: {
        updater: {
          autoUpdateEnabled: true,
          checkIntervalMinutes: 30,
          remoteName: 'origin',
          repoUrl: '',
          branch: 'main',
        },
      },
    }),
  );

  const loaded = new LocalStore(tmpDir);
  assert.equal(loaded.getSettings().updater.repoUrl, 'https://github.com/pinguelanarosca/Gui-ADB.git');
});

test('filterDirtyLines ignora arquivos gerados pela aplicação e detecta alterações reais em arquivos versionados', async () => {
  const { filterDirtyLines } = await import('./gitUpdater');
  const output = [
    '?? data/adb-control-center.json',
    '?? data/runtime-port',
    '?? dist/index.html',
    '?? node_modules/vite/package.json',
    '?? .updater-staging/foo',
    '?? .updater-backup/bar',
    '?? server.log',
    ' M scripts/install-ubuntu.sh',
    ' M server.ts',
  ].join('\n');

  const dirty = filterDirtyLines(output);
  assert.deepEqual(dirty, [' M scripts/install-ubuntu.sh', ' M server.ts']);
});

test('GitAutoUpdater bloqueia atualizações concorrentes via lock em disco (apply e supervisor)', async (t) => {
  const { appDir, dataDir, store } = await setupTempGitRepos(t);
  const updater = new GitAutoUpdater(appDir, store, new DefaultCommandRunner(), {
    waitForActiveAdbOps: async () => {},
    getActiveAdbOpsCount: () => 0,
    restartApplication: async () => ({ ok: true }),
  });

  const applyLock = path.join(dataDir, 'updater-apply.lock');
  fs.writeFileSync(applyLock, JSON.stringify({ pid: process.pid }), 'utf-8');
  await assert.rejects(() => updater.applyUpdate(), /lock de aplicação em disco/i);
  fs.unlinkSync(applyLock);

  const supLock = path.join(dataDir, 'updater-supervisor.lock');
  fs.writeFileSync(supLock, JSON.stringify({ pid: process.pid }), 'utf-8');
  await assert.rejects(() => updater.applyUpdate(), /já está em andamento/i);
  fs.unlinkSync(supLock);
});
