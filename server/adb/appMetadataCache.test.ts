import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AppMetadataCacheService } from './appMetadataCache';
import { AdbRunner, ExecResult } from './runner';

class CacheMockAdbRunner extends AdbRunner {
  user0Packages = [
    { pkg: 'com.whatsapp', apkPath: '/data/app/~~1/com.whatsapp/base.apk' },
    { pkg: 'com.android.chrome', apkPath: '/product/app/Chrome/Chrome.apk' },
    { pkg: 'com.example.a', apkPath: '/data/app/~~1/com.example.a/base.apk' },
    { pkg: 'com.example.b', apkPath: '/data/app/~~1/com.example.b/base.apk' },
    { pkg: 'com.example.c', apkPath: '/data/app/~~1/com.example.c/base.apk' },
  ];
  user10Packages = [
    { pkg: 'com.whatsapp', apkPath: '/data/app/~~work/com.whatsapp/base.apk' },
  ];

  activePulls = 0;
  peakActivePulls = 0;
  totalPulls = 0;
  pullDelayMs = 25;

  override async runShell(_serial: string, args: string[]): Promise<ExecResult> {
    if (args[0] === 'pm' && args[1] === 'list' && args[2] === 'packages') {
      const uidIndex = args.indexOf('--user');
      const uid = uidIndex >= 0 ? Number(args[uidIndex + 1]) : 0;
      const list = uid === 10 ? this.user10Packages : this.user0Packages;
      return {
        exitCode: 0,
        stdout: list.map((p) => `package:${p.apkPath}=${p.pkg}`).join('\n'),
        stderr: '',
      };
    }
    return { exitCode: 0, stdout: '', stderr: '' };
  }

  override async runDeviceAdb(_serial: string, args: string[]): Promise<ExecResult> {
    if (args[0] === 'pull') {
      this.totalPulls++;
      this.activePulls++;
      this.peakActivePulls = Math.max(this.peakActivePulls, this.activePulls);
      await new Promise((r) => setTimeout(r, this.pullDelayMs));
      this.activePulls--;

      const remoteApk = args[1];
      const localDest = args[2];
      if (remoteApk.includes('broken')) {
        return { exitCode: 1, stdout: '', stderr: 'Permission denied' };
      }
      fs.writeFileSync(localDest, `mock-apk:${remoteApk}`);
      return { exitCode: 0, stdout: '1 file pulled.', stderr: '' };
    }
    return { exitCode: 0, stdout: '', stderr: '' };
  }
}

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xaa, 0xbb]);

test('AppMetadataCacheService persiste metadados, isola perfis, limita concorrência e invalida ao mudar apkPath', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-meta-cache-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const runner = new CacheMockAdbRunner();
  const extractor = (apkFile: string) => {
    const content = fs.readFileSync(apkFile, 'utf-8');
    if (content.includes('/~~work/com.whatsapp/')) {
      return {
        appName: 'WhatsApp Trabalho',
        icon: { data: PNG_BYTES, mimeType: 'image/png' as const, ext: 'png' as const, entryName: 'ic.png' },
      };
    }
    if (content.includes('com.whatsapp')) {
      return {
        appName: 'WhatsApp',
        icon: { data: PNG_BYTES, mimeType: 'image/png' as const, ext: 'png' as const, entryName: 'ic.png' },
      };
    }
    if (content.includes('com.example.c')) {
      return { appName: null, icon: null };
    }
    return {
      appName: `Nome ${path.basename(path.dirname(content.replace('mock-apk:', '')))}`,
      icon: null,
    };
  };

  const cache = new AppMetadataCacheService(runner, tmp, {
    maxConcurrency: 2,
    extractFromApk: extractor,
  });

  // 1. Concurrent batch requests are bounded to maxConcurrency=2 and deduplicated
  const [batchA, batchB] = await Promise.all([
    cache.resolveMetadataBatch('SER1', 0, [
      'com.whatsapp',
      'com.android.chrome',
      'com.example.a',
      'com.example.b',
      'com.example.c',
    ]),
    cache.resolveMetadataBatch('SER1', 0, ['com.whatsapp', 'com.android.chrome']),
  ]);

  assert.ok(runner.peakActivePulls <= 2, `Esperado <= 2 pulls simultâneos, obtido ${runner.peakActivePulls}`);
  assert.equal(runner.totalPulls, 5, 'Requisições duplicadas simultâneas devem compartilhar a extração em andamento');

  const wa = batchA.find((i) => i.packageName === 'com.whatsapp');
  assert.equal(wa?.appName, 'WhatsApp');
  assert.equal(wa?.hasIcon, true);
  assert.equal(wa?.metadataStatus, 'ready');

  const unavailable = batchA.find((i) => i.packageName === 'com.example.c');
  assert.equal(unavailable?.appName, null);
  assert.equal(unavailable?.hasIcon, false);
  assert.equal(unavailable?.metadataStatus, 'unavailable');

  assert.equal(batchB.find((i) => i.packageName === 'com.whatsapp')?.appName, 'WhatsApp');

  // 2. Profile isolation: userId=10 resolves profile-specific app and rejects package only installed in userId=0
  const user10Res = await cache.resolveMetadataBatch('SER1', 10, ['com.whatsapp', 'com.android.chrome']);
  assert.equal(user10Res.find((i) => i.packageName === 'com.whatsapp')?.appName, 'WhatsApp Trabalho');
  assert.equal(user10Res.find((i) => i.packageName === 'com.android.chrome')?.metadataStatus, 'unavailable');

  // 3. Persistent cache survives new service instance without additional ADB pulls
  const cacheReloaded = new AppMetadataCacheService(runner, tmp, {
    maxConcurrency: 2,
    extractFromApk: extractor,
  });
  const baseApps = await runner.listApps('SER1', 0);
  const hydrated = cacheReloaded.hydrateApps('SER1', 0, baseApps);
  assert.equal(hydrated.find((a) => a.packageName === 'com.whatsapp')?.appName, 'WhatsApp');
  assert.equal(hydrated.find((a) => a.packageName === 'com.whatsapp')?.hasIcon, true);

  const pullsBeforeRepeat = runner.totalPulls;
  await cacheReloaded.resolveMetadataBatch('SER1', 0, ['com.whatsapp']);
  assert.equal(runner.totalPulls, pullsBeforeRepeat, 'Cache persistente deve evitar novo adb pull');

  // 4. Changing apkPath invalidates cache entry cleanly
  runner.user0Packages[0].apkPath = '/data/app/~~2/com.whatsapp/base.apk';
  const rehydratedAfterUpdate = cacheReloaded.hydrateApps('SER1', 0, await runner.listApps('SER1', 0));
  assert.equal(rehydratedAfterUpdate.find((a) => a.packageName === 'com.whatsapp')?.metadataStatus, 'pending');
});
