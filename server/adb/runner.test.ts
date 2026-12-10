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
    return { exitCode: 0, stdout: 'Success', stderr: '' };
  };

  const trickyPath = "/sdcard/Minha Pasta/foto's (1);id.jpg";
  const expectedQuoted = "'/sdcard/Minha Pasta/foto'\\''s (1);id.jpg'";

  await runner.listFiles('SER123', '/sdcard/Minha Pasta');
  assert.deepEqual(runner.shellCalls.at(-1)?.args, ['ls', '-la', "'/sdcard/Minha Pasta'"]);

  await runner.mkdirAndroid('SER123', "/sdcard/Nova 'Pasta'");
  assert.deepEqual(runner.shellCalls.at(-1)?.args, ['mkdir', '-p', "'/sdcard/Nova '\\''Pasta'\\'''"]);

  await runner.renameAndroid('SER123', trickyPath, '/sdcard/Destino Final.jpg');
  assert.deepEqual(runner.shellCalls.at(-1)?.args, ['mv', expectedQuoted, "'/sdcard/Destino Final.jpg'"]);

  await runner.copyAndroid('SER123', trickyPath, '/sdcard/Copia.jpg');
  assert.deepEqual(runner.shellCalls.at(-1)?.args, ['cp', '-r', expectedQuoted, "'/sdcard/Copia.jpg'"]);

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
