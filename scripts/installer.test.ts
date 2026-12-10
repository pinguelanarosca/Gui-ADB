import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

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
        reject(new Error('Falha ao alocar porta'));
        return;
      }
      const p = addr.port;
      srv.close(() => resolve(p));
    });
  });
}

test('Instalação real em sandbox: conflito de porta, árvore Git limpa, udev menor privilégio, /api/health e desinstalação limpa (--keep-data e total)', async (t) => {
  const projectRoot = process.cwd();
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-installer-test-'));
  const homeDir = path.join(sandbox, 'home');
  const sourceDir = path.join(sandbox, 'source-repo');
  const upstreamDir = path.join(sandbox, 'upstream.git');
  const udevDir = path.join(sandbox, 'udev-etc');
  const sysUdevDir = path.join(sandbox, 'udev-lib');
  const mockBinDir = path.join(sandbox, 'mock-bin');
  const tmpUploadDir = path.join(sandbox, 'uploads');

  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.mkdirSync(upstreamDir, { recursive: true });
  fs.mkdirSync(udevDir, { recursive: true });
  fs.mkdirSync(sysUdevDir, { recursive: true });
  fs.mkdirSync(mockBinDir, { recursive: true });
  fs.mkdirSync(tmpUploadDir, { recursive: true });

  // Mock adb and scrcpy binaries in PATH so installer runs cleanly without system hardware
  fs.writeFileSync(path.join(mockBinDir, 'adb'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(mockBinDir, 'scrcpy'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });

  // Build a real bare upstream + source Git repository from the workspace project
  await git(upstreamDir, ['init', '--bare', '--initial-branch=main']);
  const copyItems = [
    '.gitignore',
    'package.json',
    'package-lock.json',
    'bun.lock',
    'tsconfig.json',
    'vite.config.ts',
    'index.html',
    'metadata.json',
    'install.sh',
    'uninstall.sh',
    'server.ts',
    'public',
    'scripts',
    'server',
    'src',
  ];
  for (const item of copyItems) {
    const src = path.join(projectRoot, item);
    if (fs.existsSync(src)) {
      fs.cpSync(src, path.join(sourceDir, item), { recursive: true });
    }
  }

  await git(sourceDir, ['init', '-b', 'main']);
  await git(sourceDir, ['config', 'user.email', 'test@adbcontrol.local']);
  await git(sourceDir, ['config', 'user.name', 'Installer Test']);
  await git(sourceDir, ['add', '.']);
  await git(sourceDir, ['commit', '-m', 'Initial clean repo']);
  await git(sourceDir, ['remote', 'add', 'origin', upstreamDir]);
  await git(sourceDir, ['push', '-u', 'origin', 'main']);

  // Link node_modules into sourceDir for offline sandbox test
  fs.symlinkSync(path.join(projectRoot, 'node_modules'), path.join(sourceDir, 'node_modules'), 'dir');

  // Occupy PREFERRED_PORT to verify port conflict detection and fallback selection!
  const occupiedPort = await getFreePort();
  const blocker = net.createServer();
  await new Promise<void>((resolve) => blocker.listen(occupiedPort, '127.0.0.1', resolve));

  t.after(async () => {
    try {
      await execFileAsync('bash', [path.join(sourceDir, 'uninstall.sh')], {
        env: {
          ...process.env,
          HOME: homeDir,
          ADB_CC_UDEV_DIR: udevDir,
          ADB_CC_UPLOAD_DIR: tmpUploadDir,
        },
      });
    } catch {
      // ignore if already uninstalled
    }
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  const testEnv = {
    ...process.env,
    HOME: homeDir,
    PATH: `${mockBinDir}:${process.env.PATH}`,
    ADB_CC_SKIP_SYSTEM_PACKAGES: '1',
    ADB_CC_SKIP_NPM_INSTALL: '1',
    ADB_CC_DISABLE_SYSTEMD: '1',
    ADB_CC_DISABLE_UPDATER_SCHEDULER: '1',
    ADB_CC_ALLOW_CUSTOM_REMOTE: '1',
    ADB_CC_REPO_URL: upstreamDir,
    ADB_CC_UDEV_DIR: udevDir,
    ADB_CC_SYSTEM_UDEV_DIR: sysUdevDir,
    ADB_CC_UPLOAD_DIR: tmpUploadDir,
    ADB_CC_PORT: String(occupiedPort),
  };

  // 1. Run REAL installer
  const installRes = await execFileAsync('bash', [path.join(sourceDir, 'install.sh')], {
    env: testEnv,
    timeout: 90000,
  });
  assert.match(installRes.stdout, /Instalação concluída e validada com sucesso/);

  const installRoot = path.join(homeDir, '.local/share/adb-control-center');
  const installedAppDir = path.join(installRoot, 'app');
  const dataDir = path.join(installRoot, 'data');

  // Verify fallback port was selected and synchronized across runtime-port, systemd unit, launcher, and /api/health
  const selectedPort = Number(fs.readFileSync(path.join(dataDir, 'runtime-port'), 'utf-8').trim());
  assert.ok(selectedPort > occupiedPort, `Esperava porta > ${occupiedPort}, obtido ${selectedPort}`);

  const unitContent = fs.readFileSync(path.join(homeDir, '.config/systemd/user/adb-control-center.service'), 'utf-8');
  assert.ok(unitContent.includes(`Environment=PORT=${selectedPort}`));

  const launcherContent = fs.readFileSync(path.join(homeDir, '.local/bin/adb-control-center'), 'utf-8');
  assert.ok(launcherContent.includes(`PORT="${selectedPort}"`));

  const desktopContent = fs.readFileSync(path.join(homeDir, '.local/share/applications/adb-control-center.desktop'), 'utf-8');
  assert.ok(desktopContent.includes('Terminal=false'));

  const healthRes = await fetch(`http://127.0.0.1:${selectedPort}/api/health`);
  assert.equal(healthRes.status, 200);
  const healthJson = (await healthRes.json()) as { ok: boolean; service: string; port: number; commit: string };
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.service, 'adb-control-center');
  assert.equal(healthJson.port, selectedPort);
  assert.equal(healthJson.commit, await git(installedAppDir, ['rev-parse', 'HEAD']));

  // Verify Git working tree in installedAppDir is 100% CLEAN (no chmod diffs, no artificial commits!)
  assert.equal(await git(installedAppDir, ['status', '--porcelain']), '');
  assert.equal(await git(installedAppDir, ['rev-list', '--count', 'HEAD']), '1');

  // Verify udev rules follow least privilege (NO 0666, vendor-specific Android IDs, MODE="0660")
  const appRulePath = path.join(udevDir, '51-adb-control-center-android.rules');
  assert.ok(fs.existsSync(appRulePath));
  const ruleText = fs.readFileSync(appRulePath, 'utf-8');
  assert.equal(ruleText.includes('0666'), false);
  assert.ok(ruleText.includes('# Managed exclusively by adb-control-center'));
  assert.ok(ruleText.includes('ATTR{idVendor}=="18d1"'));
  assert.ok(ruleText.includes('MODE="0660", GROUP="plugdev", TAG+="uaccess"'));

  // Seed an existing custom/third-party udev rule to verify non-overwrite and preservation on uninstall
  const thirdPartyRulePath = path.join(udevDir, '51-android.rules');
  fs.writeFileSync(thirdPartyRulePath, '# Third-party existing android udev rule\n');

  // 2. Run REAL uninstaller with --keep-data
  await execFileAsync('bash', [path.join(sourceDir, 'uninstall.sh'), '--keep-data'], { env: testEnv });
  assert.equal(fs.existsSync(installedAppDir), false);
  assert.equal(fs.existsSync(dataDir), true); // --keep-data preserved data/
  assert.equal(fs.existsSync(appRulePath), false); // exclusive rule removed
  assert.equal(fs.existsSync(thirdPartyRulePath), true); // non-app rule preserved!

  // 3. Re-install WITH pre-existing 51-android.rules -> verify installer does NOT overwrite it
  await execFileAsync('bash', [path.join(sourceDir, 'install.sh')], { env: testEnv, timeout: 90000 });
  assert.equal(fs.readFileSync(thirdPartyRulePath, 'utf-8'), '# Third-party existing android udev rule\n');
  assert.equal(fs.existsSync(appRulePath), false); // didn't duplicate since 51-android.rules already existed

  // 4. Full uninstall without --keep-data -> verify ZERO app residues & shared rule still intact
  const uninstallFull = await execFileAsync('bash', [path.join(sourceDir, 'uninstall.sh')], { env: testEnv });
  assert.match(uninstallFull.stdout, /concluída sem resíduos/);
  assert.equal(fs.existsSync(installRoot), false);
  assert.equal(fs.existsSync(path.join(homeDir, '.local/bin/adb-control-center')), false);
  assert.equal(fs.existsSync(path.join(homeDir, '.local/bin/adb-control-center-uninstall')), false);
  assert.equal(fs.existsSync(path.join(homeDir, '.local/share/applications/adb-control-center.desktop')), false);
  assert.equal(fs.existsSync(path.join(homeDir, '.local/share/icons/hicolor/scalable/apps/adb-control-center.svg')), false);
  assert.equal(fs.existsSync(path.join(homeDir, '.config/systemd/user/adb-control-center.service')), false);
  assert.equal(fs.existsSync(tmpUploadDir), false);
  assert.equal(fs.existsSync(thirdPartyRulePath), true);

  // Confirm server is no longer listening on selectedPort
  await assert.rejects(() => fetch(`http://127.0.0.1:${selectedPort}/api/health`));
});

test('Instalador não declara sucesso quando o servidor falha na inicialização (/api/health)', async (t) => {
  const projectRoot = process.cwd();
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-install-fail-'));
  const homeDir = path.join(sandbox, 'home');
  const sourceDir = path.join(sandbox, 'source-repo');
  const upstreamDir = path.join(sandbox, 'upstream.git');
  const udevDir = path.join(sandbox, 'udev-etc');
  const sysUdevDir = path.join(sandbox, 'udev-lib');
  const mockBinDir = path.join(sandbox, 'mock-bin');

  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.mkdirSync(upstreamDir, { recursive: true });
  fs.mkdirSync(udevDir, { recursive: true });
  fs.mkdirSync(sysUdevDir, { recursive: true });
  fs.mkdirSync(mockBinDir, { recursive: true });
  fs.writeFileSync(path.join(mockBinDir, 'adb'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(mockBinDir, 'scrcpy'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });

  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  await git(upstreamDir, ['init', '--bare', '--initial-branch=main']);
  for (const item of [
    '.gitignore',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'vite.config.ts',
    'index.html',
    'metadata.json',
    'install.sh',
    'uninstall.sh',
    'public',
    'scripts',
    'server',
    'src',
  ]) {
    const src = path.join(projectRoot, item);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(sourceDir, item), { recursive: true });
  }
  // Inject a crashing server.ts (while valid enough for tsc --noEmit) so boot fails after build!
  fs.writeFileSync(
    path.join(sourceDir, 'server.ts'),
    `console.error('Forced boot failure for installer validation');\nprocess.exit(1);\n`,
  );

  await git(sourceDir, ['init', '-b', 'main']);
  await git(sourceDir, ['config', 'user.email', 'test@adbcontrol.local']);
  await git(sourceDir, ['config', 'user.name', 'Installer Test']);
  await git(sourceDir, ['add', '.']);
  await git(sourceDir, ['commit', '-m', 'Crashing boot commit']);
  await git(sourceDir, ['remote', 'add', 'origin', upstreamDir]);
  await git(sourceDir, ['push', '-u', 'origin', 'main']);
  fs.symlinkSync(path.join(projectRoot, 'node_modules'), path.join(sourceDir, 'node_modules'), 'dir');

  const port = await getFreePort();
  await assert.rejects(
    () =>
      execFileAsync('bash', [path.join(sourceDir, 'install.sh')], {
        env: {
          ...process.env,
          HOME: homeDir,
          PATH: `${mockBinDir}:${process.env.PATH}`,
          ADB_CC_SKIP_SYSTEM_PACKAGES: '1',
          ADB_CC_SKIP_NPM_INSTALL: '1',
          ADB_CC_DISABLE_SYSTEMD: '1',
          ADB_CC_DISABLE_UPDATER_SCHEDULER: '1',
          ADB_CC_ALLOW_CUSTOM_REMOTE: '1',
          ADB_CC_REPO_URL: upstreamDir,
          ADB_CC_UDEV_DIR: udevDir,
          ADB_CC_SYSTEM_UDEV_DIR: sysUdevDir,
          ADB_CC_PORT: String(port),
        },
        timeout: 90000,
      }),
    (err: unknown) => {
      const e = err as { code?: number; stderr?: string };
      return e.code !== 0 && String(e.stderr || '').includes('ERRO: O servidor não respondeu de forma saudável');
    },
  );
});

test('Migração segura de regra udev legada (0666) da aplicação sem afetar regras de terceiros e KillMode=process no systemd', async (t) => {
  const projectRoot = process.cwd();
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-udev-migrate-'));
  const homeDir = path.join(sandbox, 'home');
  const sourceDir = path.join(sandbox, 'source-repo');
  const upstreamDir = path.join(sandbox, 'upstream.git');
  const udevDir = path.join(sandbox, 'udev-etc');
  const sysUdevDir = path.join(sandbox, 'udev-lib');
  const mockBinDir = path.join(sandbox, 'mock-bin');

  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.mkdirSync(upstreamDir, { recursive: true });
  fs.mkdirSync(udevDir, { recursive: true });
  fs.mkdirSync(sysUdevDir, { recursive: true });
  fs.mkdirSync(mockBinDir, { recursive: true });
  fs.writeFileSync(path.join(mockBinDir, 'adb'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(mockBinDir, 'scrcpy'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });

  // Seed a legacy insecure app-owned rule AND a third-party rule (even containing 0666)
  const legacyAppRule = path.join(udevDir, '51-android.rules');
  fs.writeFileSync(
    legacyAppRule,
    '# Managed by adb-control-center\nSUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", MODE="0666"\n',
  );
  const userCustomRule = path.join(udevDir, '99-custom-android-dev.rules');
  const customRuleBody = '# User custom hardware rule\nSUBSYSTEM=="usb", ATTR{idVendor}=="18d1", MODE="0666"\n';
  fs.writeFileSync(userCustomRule, customRuleBody);

  await git(upstreamDir, ['init', '--bare', '--initial-branch=main']);
  for (const item of [
    '.gitignore',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'vite.config.ts',
    'index.html',
    'metadata.json',
    'install.sh',
    'uninstall.sh',
    'server.ts',
    'public',
    'scripts',
    'server',
    'src',
  ]) {
    const src = path.join(projectRoot, item);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(sourceDir, item), { recursive: true });
  }
  await git(sourceDir, ['init', '-b', 'main']);
  await git(sourceDir, ['config', 'user.email', 'test@adbcontrol.local']);
  await git(sourceDir, ['config', 'user.name', 'Installer Test']);
  await git(sourceDir, ['add', '.']);
  await git(sourceDir, ['commit', '-m', 'Migrate test repo']);
  await git(sourceDir, ['remote', 'add', 'origin', upstreamDir]);
  await git(sourceDir, ['push', '-u', 'origin', 'main']);
  fs.symlinkSync(path.join(projectRoot, 'node_modules'), path.join(sourceDir, 'node_modules'), 'dir');

  const port = await getFreePort();
  const testEnv = {
    ...process.env,
    HOME: homeDir,
    PATH: `${mockBinDir}:${process.env.PATH}`,
    ADB_CC_SKIP_SYSTEM_PACKAGES: '1',
    ADB_CC_SKIP_NPM_INSTALL: '1',
    ADB_CC_DISABLE_SYSTEMD: '1',
    ADB_CC_DISABLE_UPDATER_SCHEDULER: '1',
    ADB_CC_ALLOW_CUSTOM_REMOTE: '1',
    ADB_CC_REPO_URL: upstreamDir,
    ADB_CC_UDEV_DIR: udevDir,
    ADB_CC_SYSTEM_UDEV_DIR: sysUdevDir,
    ADB_CC_PORT: String(port),
  };

  t.after(async () => {
    try {
      await execFileAsync('bash', [path.join(sourceDir, 'uninstall.sh')], { env: testEnv });
    } catch {
      // ignore
    }
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  await execFileAsync('bash', [path.join(sourceDir, 'install.sh')], { env: testEnv, timeout: 90000 });

  // Legacy app-owned 0666 rule MUST have been removed, custom rule MUST remain untouched
  assert.equal(fs.existsSync(legacyAppRule), false);
  assert.equal(fs.readFileSync(userCustomRule, 'utf-8'), customRuleBody);

  // Check systemd unit isolates supervisor scope via KillMode=process
  const unitContent = fs.readFileSync(path.join(homeDir, '.config/systemd/user/adb-control-center.service'), 'utf-8');
  assert.ok(unitContent.includes('KillMode=process'));
  assert.ok(unitContent.includes('Restart=on-failure'));
});
