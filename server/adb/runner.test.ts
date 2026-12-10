import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AdbRunner, ExecResult } from './runner';

class MockAdbRunner extends AdbRunner {
  shellCalls: Array<{ serial: string; args: string[] }> = [];
  deviceCalls: Array<{ serial: string; args: string[] }> = [];
  shellResponder: (serial: string, args: string[]) => ExecResult = () => ({
    exitCode: 0,
    stdout: '',
    stderr: '',
  });
  deviceResponder: (serial: string, args: string[]) => ExecResult = () => ({
    exitCode: 0,
    stdout: '',
    stderr: '',
  });

  override async runShell(serial: string, shellArgs: string[]): Promise<ExecResult> {
    this.shellCalls.push({ serial, args: shellArgs });
    return this.shellResponder(serial, shellArgs);
  }

  override async runDeviceAdb(serial: string, args: string[]): Promise<ExecResult> {
    this.deviceCalls.push({ serial, args });
    return this.deviceResponder(serial, args);
  }
}

test('AdbRunner aplica POSIX quoting em caminhos com espaços, aspas e metacaracteres', async () => {
  const runner = new MockAdbRunner();
  runner.shellResponder = (_s, args) => {
    if (args[0] === 'ls') {
      return {
        exitCode: 0,
        stdout: '-rw-rw---- 1 root sdcard_rw 1024 2026-02-01 12:00 arq teste.txt\n',
        stderr: '',
      };
    }
    if (args[0] === 'md5sum') {
      return { exitCode: 0, stdout: 'd41d8cd98f00b204e9800998ecf8427e  file\n', stderr: '' };
    }
    if (args[0] === 'sha256sum') {
      return {
        exitCode: 0,
        stdout: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  file\n',
        stderr: '',
      };
    }
    if (args[0] === 'sh' && args[1] === '-c' && args[2]?.includes('PROBE_OK=1')) {
      const cmd = args[2];
      const isDest = cmd.includes('Destino Final.jpg') || cmd.includes('Copia.jpg');
      return {
        exitCode: 0,
        stdout: [
          'PARENT_EXISTS=1',
          `EXISTS=${isDest ? '0' : '1'}`,
          'IS_SYMLINK=0',
          'REAL_PARENT=/storage/emulated/0/Minha Pasta',
          `REAL_TARGET=${isDest ? '' : '/storage/emulated/0/Minha Pasta/item.jpg'}`,
          'LINK_RAW=',
          'PROBE_OK=1',
        ].join('\n'),
        stderr: '',
      };
    }
    return { exitCode: 0, stdout: 'Success', stderr: '' };
  };

  const trickyPath = "/sdcard/Minha Pasta/foto's (1);id.jpg";
  const expectedQuoted = "'/sdcard/Minha Pasta/foto'\\''s (1);id.jpg'";

  await runner.listFiles('SER123', '/sdcard/Minha Pasta');
  assert.deepEqual(runner.shellCalls.at(-1)?.args, ['ls', '-la', "'/sdcard/Minha Pasta'"]);

  await runner.mkdirAndroid('SER123', "/sdcard/Nova 'Pasta'");
  assert.deepEqual(runner.shellCalls.at(-1)?.args, ['mkdir', '-p', "'/sdcard/Nova '\\''Pasta'\\'''"]);

  const mvRes = await runner.renameAndroid('SER123', trickyPath, '/sdcard/Destino Final.jpg');
  assert.equal(mvRes.exitCode, 0);
  const lastMv = runner.shellCalls.at(-1)?.args.join(' ') || '';
  assert.ok(lastMv.includes('RACE_DETECTED') && lastMv.includes('mv -- "$S" "$D"') && lastMv.includes('Destino Final.jpg'));

  const cpRes = await runner.copyAndroid('SER123', trickyPath, '/sdcard/Copia.jpg');
  assert.equal(cpRes.exitCode, 0);
  const lastCp = runner.shellCalls.at(-1)?.args.join(' ') || '';
  assert.ok(lastCp.includes('RACE_DETECTED') && lastCp.includes('cp -r -- "$S" "$D"') && lastCp.includes('Copia.jpg'));

  const hashes = await runner.getFileChecksum('SER123', trickyPath);
  assert.equal(hashes.md5, 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(hashes.sha256, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');

  await runner.createUser('SER123', 'Espaco Trabalho', 'managed');
  assert.deepEqual(runner.shellCalls.at(-1)?.args, [
    'pm',
    'create-user',
    '--profileOf',
    '0',
    '--managed',
    "'Espaco Trabalho'",
  ]);

  await runner.createUser('SER123', 'Privado', 'private');
  assert.deepEqual(runner.shellCalls.at(-1)?.args, [
    'pm',
    'create-user',
    '--profileOf',
    '0',
    '--user-type',
    'android.os.usertype.profile.PRIVATE',
    "'Privado'",
  ]);
});

test('AdbRunner.deleteAndroidPath/rename/copy/push são fail-closed em erro, timeout, saída insuficiente, symlinks e colisão', async () => {
  // 1. Timeout during probe -> MUST NOT execute rm -rf
  const timeoutRunner = new MockAdbRunner();
  timeoutRunner.shellResponder = () => ({ exitCode: 1, stdout: '', stderr: 'ETIMEDOUT', timedOut: true });
  const timeoutRes = await timeoutRunner.deleteAndroidPath('SER123', '/sdcard/Download/arq.txt');
  assert.equal(timeoutRes.exitCode, 1);
  assert.match(timeoutRes.stderr, /timeout/i);
  assert.equal(timeoutRunner.shellCalls.length, 1);

  // 2. Exit code 0 with missing PROBE_OK or missing REAL_PARENT -> MUST NOT execute rm -rf
  const badOutputRunner = new MockAdbRunner();
  badOutputRunner.shellResponder = () => ({ exitCode: 0, stdout: 'REAL_TARGET=/storage/emulated/0/Download/arq.txt', stderr: '' });
  const badOutputRes = await badOutputRunner.deleteAndroidPath('SER123', '/sdcard/Download/arq.txt');
  assert.equal(badOutputRes.exitCode, 1);
  assert.match(badOutputRes.stderr, /insuficientes/i);
  assert.equal(badOutputRunner.shellCalls.length, 1);

  // 3. Symlink pointing to /system -> MUST block delete and rename
  const symlinkRunner = new MockAdbRunner();
  symlinkRunner.shellResponder = () => ({
    exitCode: 0,
    stdout: [
      'PARENT_EXISTS=1',
      'EXISTS=1',
      'IS_SYMLINK=1',
      'REAL_PARENT=/storage/emulated/0/Download',
      'REAL_TARGET=/system/etc/hosts',
      'LINK_RAW=/system/etc/hosts',
      'PROBE_OK=1',
    ].join('\n'),
    stderr: '',
  });
  const symDel = await symlinkRunner.deleteAndroidPath('SER123', '/sdcard/Download/link_hosts');
  assert.equal(symDel.exitCode, 1);
  assert.match(symDel.stderr, /link simbólico|protegido/i);
  assert.equal(symlinkRunner.shellCalls.length, 1);

  // 4. Intermediate parent resolving to protected /storage/emulated/10/Android/data
  const parentEscapeRunner = new MockAdbRunner();
  parentEscapeRunner.shellResponder = () => ({
    exitCode: 0,
    stdout: [
      'PARENT_EXISTS=1',
      'EXISTS=1',
      'IS_SYMLINK=0',
      'REAL_PARENT=/storage/emulated/10/Android',
      'REAL_TARGET=/storage/emulated/10/Android/data',
      'LINK_RAW=',
      'PROBE_OK=1',
    ].join('\n'),
    stderr: '',
  });
  const escDel = await parentEscapeRunner.deleteAndroidPath('SER123', '/sdcard/atalho/data', 10);
  assert.equal(escDel.exitCode, 1);
  assert.match(escDel.stderr, /protegido/i);

  // 5. Overwrite collision blocked unless overwrite: true
  const collisionRunner = new MockAdbRunner();
  collisionRunner.shellResponder = () => ({
    exitCode: 0,
    stdout: [
      'PARENT_EXISTS=1',
      'EXISTS=1',
      'IS_SYMLINK=0',
      'REAL_PARENT=/storage/emulated/0/Download',
      'REAL_TARGET=/storage/emulated/0/Download/existente.txt',
      'LINK_RAW=',
      'PROBE_OK=1',
    ].join('\n'),
    stderr: '',
  });
  const pushCollision = await collisionRunner.pushFile('SER123', '/tmp/a.txt', '/sdcard/Download/existente.txt');
  assert.equal(pushCollision.exitCode, 1);
  assert.match(pushCollision.stderr, /já existe/i);
  assert.equal(collisionRunner.deviceCalls.length, 0);

  const mvCollision = await collisionRunner.renameAndroid('SER123', '/sdcard/Download/origem.txt', '/sdcard/Download/existente.txt');
  assert.equal(mvCollision.exitCode, 1);
  assert.match(mvCollision.stderr, /já existe/i);

  // 6. copyAndroid blocks overwriting a symlink even when overwrite: true
  const copySymlinkRunner = new MockAdbRunner();
  copySymlinkRunner.shellResponder = (_s, args) => {
    const cmd = args[2] || '';
    const isDest = cmd.includes('link_dest.txt');
    return {
      exitCode: 0,
      stdout: [
        'PARENT_EXISTS=1',
        'EXISTS=1',
        `IS_SYMLINK=${isDest ? '1' : '0'}`,
        'REAL_PARENT=/storage/emulated/0/Download',
        'REAL_TARGET=/storage/emulated/0/Download/origem.txt',
        `LINK_RAW=${isDest ? '/storage/emulated/0/Download/origem.txt' : ''}`,
        'PROBE_OK=1',
      ].join('\n'),
      stderr: '',
    };
  };
  const cpSym = await copySymlinkRunner.copyAndroid(
    'SER123',
    '/sdcard/Download/origem.txt',
    '/sdcard/Download/link_dest.txt',
    { overwrite: true },
  );
  assert.equal(cpSym.exitCode, 1);
  assert.equal('ok' in cpSym, false);
  assert.match(cpSym.stderr, /link simbólico/i);
});

test('AdbRunner.scanCleanableItems preserva allPaths acima de 30 itens e reporta truncated corretamente', async () => {
  const runner = new MockAdbRunner();
  const fakeLines = Array.from({ length: 45 }, (_, idx) => `${1000 + idx}|/sdcard/DCIM/.thumbnails/thumb_${idx}.jpg`).join('\n');

  runner.shellResponder = (_s, args) => {
    if (args.join(' ').includes('.thumbnails')) {
      return { exitCode: 0, stdout: fakeLines, stderr: '' };
    }
    if (args.includes('*.tmp')) {
      return { exitCode: 0, stdout: '512|/sdcard/Download/cache.tmp\n', stderr: '' };
    }
    return { exitCode: 0, stdout: '', stderr: '' };
  };

  const categories = await runner.scanCleanableItems('SER123');
  const thumbs = categories.find((c) => c.id === 'thumbnails');
  assert.ok(thumbs);
  assert.equal(thumbs.itemCount, 45);
  assert.equal(thumbs.samplePaths?.length, 30);
  assert.equal(thumbs.allPaths?.length, 45);
  assert.equal(thumbs.truncated, false);
});

test('AdbRunner.previewTextFile detecta truncamento além do limite de bytes', async () => {
  const runner = new MockAdbRunner();
  runner.shellResponder = () => ({
    exitCode: 0,
    stdout: 'A'.repeat(1025),
    stderr: '',
  });

  const preview = await runner.previewTextFile('SER123', '/sdcard/Download/log.txt', 1024);
  assert.equal(preview.content.length, 1024);
  assert.equal(preview.truncated, true);
});

test('AdbRunner.exportSettingsSnapshot e runAdbBackup / listLocalBackups funcionam com caminhos seguros', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-runner-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const runner = new MockAdbRunner();
  runner.shellResponder = (_s, args) => {
    const ns = args[2];
    if (ns === 'global') return { exitCode: 0, stdout: 'window_animation_scale=0.5\n', stderr: '' };
    if (ns === 'system') return { exitCode: 0, stdout: 'font_scale=1.15\n', stderr: '' };
    if (ns === 'secure') return { exitCode: 0, stdout: 'android_id=123\n', stderr: '' };
    return { exitCode: 0, stdout: '', stderr: '' };
  };

  const snapshot = await runner.exportSettingsSnapshot('SER123');
  assert.equal(snapshot.global.window_animation_scale, '0.5');
  assert.equal(snapshot.system.font_scale, '1.15');
  assert.equal(snapshot.secure.android_id, '123');

  const abDest = path.join(tmp, 'backups', 'demo.ab');
  await runner.runAdbBackup('SER123', abDest, {
    apk: true,
    shared: false,
    all: false,
    packages: ['com.example.app'],
  });
  assert.deepEqual(runner.deviceCalls.at(-1)?.args, [
    'backup',
    '-apk',
    '-noshared',
    '-f',
    abDest,
    'com.example.app',
  ]);

  fs.writeFileSync(abDest, 'ANDROID BACKUP\npayload-bytes');
  const listed = runner.listLocalBackups(tmp);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].kind, 'adb_ab');
  assert.equal(listed[0].name, 'demo.ab');
});

test('AdbRunner.analyzeStorage calcula categoryBreakdown, oldFiles, duplicados SHA-256/MD5 e apk_leftovers por userId', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-stage9-runner-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const runner = new MockAdbRunner();
  const oldEpochSec = Math.floor((Date.now() - 150 * 24 * 3600 * 1000) / 1000);
  const recentEpochSec = Math.floor((Date.now() - 2 * 24 * 3600 * 1000) / 1000);

  runner.shellResponder = (_s, args) => {
    if (args[0] === 'du') {
      return {
        exitCode: 0,
        stdout: `1024\t/sdcard/Download\n2048\t/sdcard/Movies\n`,
        stderr: '',
      };
    }
    if (args[0] === 'find' && args.includes('-maxdepth') && args.includes('5')) {
      return {
        exitCode: 0,
        stdout: [
          `${30 * 1024 * 1024}|${oldEpochSec}|/sdcard/Movies/filme.mp4`,
          `${200 * 1024}|${recentEpochSec}|/sdcard/Download/dup.pdf`,
          `${200 * 1024}|${oldEpochSec}|/sdcard/Documents/dup.pdf`,
        ].join('\n'),
        stderr: '',
      };
    }
    if (args[0] === 'sha256sum') {
      return { exitCode: 0, stdout: `${'a'.repeat(64)}  file\n`, stderr: '' };
    }
    if (args[0] === 'find' && args.includes('*.apk')) {
      return { exitCode: 0, stdout: '4096|/storage/emulated/10/Download/installer.apk\n', stderr: '' };
    }
    if (args[0] === 'dumpsys' && args[1] === 'package') {
      return {
        exitCode: 0,
        stdout: [
          'versionName=2.5.1',
          'versionCode=20501',
          'firstInstallTime=2025-11-10 10:00:00',
          'lastUpdateTime=2026-01-15 18:30:00',
        ].join('\n'),
        stderr: '',
      };
    }
    if (args[0] === 'pm' && args[1] === 'path') {
      return {
        exitCode: 0,
        stdout: 'package:/data/app/base.apk\npackage:/data/app/split_config.arm64.apk\n',
        stderr: '',
      };
    }
    if (args[0] === 'stat' && args[1] === '-c' && args[2] === '%s') {
      return { exitCode: 0, stdout: '1000000\n250000\n', stderr: '' };
    }
    return { exitCode: 0, stdout: 'Success', stderr: '' };
  };

  const storage = await runner.analyzeStorage('SER123', '/sdcard', 25, 0, 90);
  assert.equal(storage.totalScannedFiles, 3);
  assert.equal(storage.largeFiles.length, 1);
  assert.equal(storage.oldFiles?.length, 2);
  assert.equal(storage.duplicatesHashedWith, 'sha256');
  assert.equal(storage.duplicateGroups.length, 1);
  assert.equal(storage.duplicateGroups[0].files.length, 2);
  assert.ok(storage.categoryBreakdown?.some((c) => c.category === 'Vídeos'));
  assert.ok(storage.categoryBreakdown?.some((c) => c.category === 'Documentos'));

  // Scan cleanable for secondary profile userId=10
  const cats = await runner.scanCleanableItems('SER123', 10);
  const apkLeftovers = cats.find((c) => c.id === 'apk_leftovers');
  assert.ok(apkLeftovers);
  assert.equal(apkLeftovers.itemCount, 1);
  assert.ok(apkLeftovers.pathOrScope.startsWith('/storage/emulated/10'));

  // getAppDetails extracts install/update timestamps, splitCount and apkSizeBytes
  const details = await runner.getAppDetails('SER123', 'com.example.app');
  assert.equal(details.firstInstallTime, '2025-11-10 10:00:00');
  assert.equal(details.lastUpdateTime, '2026-01-15 18:30:00');
  assert.equal(details.splitCount, '1');
  assert.equal(details.apkSizeBytes, '1250000');

  // openAppSettings & sendPowerKeyEvent
  await runner.openAppSettings('SER123', 'com.example.app', 10);
  assert.deepEqual(runner.shellCalls.at(-1)?.args, [
    'am',
    'start',
    '--user',
    '10',
    '-a',
    'android.settings.APPLICATION_DETAILS_SETTINGS',
    '-d',
    'package:com.example.app',
  ]);
  await runner.sendPowerKeyEvent('SER123', 'wakeup');
  assert.deepEqual(runner.shellCalls.at(-1)?.args, ['input', 'keyevent', '224']);

  // Exported APKs library + backup manifests (ignoring .manifests folder)
  const pkgDir = path.join(tmp, 'apks', 'com.example.app');
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'split.apk'), 'split');
  fs.writeFileSync(path.join(pkgDir, 'base.apk'), 'base-binary');

  const exported = runner.listExportedApks(tmp);
  assert.equal(exported.length, 1);
  assert.equal(exported[0].packageName, 'com.example.app');
  assert.deepEqual(exported[0].files, ['base.apk', 'split.apk']);

  const backupsDir = path.join(tmp, 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const snapFile = path.join(backupsDir, 'settings-SER123.json');
  fs.writeFileSync(snapFile, '{"ok":true}');
  const sha = runner.computeFileSha256(snapFile);
  assert.ok(sha && sha.length === 64);
  runner.writeBackupManifest(tmp, 'settings-SER123.json', {
    deviceSerial: 'SER123',
    sha256: sha,
    notes: 'Teste manifesto',
  });

  const backups = runner.listLocalBackups(tmp);
  assert.equal(backups.some((b) => b.id === '.manifests'), false);
  const lib = backups.find((b) => b.id === 'exported-apks-library');
  assert.ok(lib);
  const snapEntry = backups.find((b) => b.id === 'settings-SER123.json');
  assert.ok(snapEntry);
  assert.equal(snapEntry.sha256, sha);
  assert.equal(snapEntry.deviceSerial, 'SER123');
});
