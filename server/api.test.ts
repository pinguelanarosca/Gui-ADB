import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AdbRunner, ExecResult } from './adb/runner';
import { createApiApp } from './app';
import { OperationQueue } from './queue/operationQueue';
import { ScrcpyManager } from './scrcpy/manager';
import { LocalStore } from './storage';
import { GitAutoUpdater } from './updater/gitUpdater';

class HttpMockAdbRunner extends AdbRunner {
  override async getBinaryStatus() {
    return {
      adbAvailable: true,
      adbVersion: '1.0.41',
      adbPath: '/usr/bin/adb',
      scrcpyAvailable: false,
      scrcpyVersion: null,
      scrcpyPath: null,
      gitAvailable: true,
      gitVersion: '2.43.0',
    };
  }

  override async listDevices() {
    return [
      {
        serial: 'DEV123',
        state: 'device' as const,
        transport: 'usb' as const,
        model: 'Pixel Test',
      },
    ];
  }

  recordedDeviceAdbCalls: Array<{ serial: string; args: string[] }> = [];

  override async runDeviceAdb(serial: string, args: string[]): Promise<ExecResult> {
    this.recordedDeviceAdbCalls.push({ serial, args: [...args] });
    if (args[0] === 'install' || args[0] === 'install-multiple') {
      return { exitCode: 0, stdout: 'Success', stderr: '' };
    }
    return { exitCode: 0, stdout: 'OK', stderr: '' };
  }

  override async runShell(): Promise<ExecResult> {
    return { exitCode: 0, stdout: 'global_key=1\n', stderr: '' };
  }

  override async previewTextFile(_serial: string, remotePath: string) {
    return { content: `preview:${remotePath}`, truncated: false };
  }

  override async exportSettingsSnapshot() {
    return {
      global: { window_animation_scale: '0.5' },
      system: { font_scale: '1.0' },
      secure: {},
    };
  }
}

async function rawHttpRequest(opts: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: opts.port,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf-8') });
        });
      },
    );
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

test('API HTTP: /api/health, bloqueio Host/CSRF/CORS, validação estrita, upload multipart, fila pause/resume e backups confinados', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-api-test-'));
  const dataDir = path.join(tmp, 'data');
  const exportDir = path.join(tmp, 'exports');
  const uploadDir = path.join(tmp, 'uploads');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(exportDir, { recursive: true });
  fs.mkdirSync(uploadDir, { recursive: true });

  const store = new LocalStore(dataDir);
  store.updateSettings({ defaultExportDir: exportDir });
  const adb = new HttpMockAdbRunner();
  const opQueue = new OperationQueue(adb, store);
  const scrcpy = new ScrcpyManager();
  const updater = new GitAutoUpdater(tmp, store, undefined, {
    waitForActiveAdbOps: async () => {},
    getActiveAdbOpsCount: () => 0,
    restartApplication: async () => ({ ok: true }),
  });

  const app = createApiApp({
    adb,
    store,
    opQueue,
    scrcpy,
    updater,
    bootCommit: 'deadbeef1234567890',
    bootVersion: '1.2.3',
    port: 3040,
    bindHost: '127.0.0.1',
    localOnly: true,
    uploadDir,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as net.AddressInfo;
  const port = addr.port;
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // 1. /api/health contract
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const healthJson = (await healthRes.json()) as { ok: boolean; service: string; commit: string; port: number };
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.service, 'adb-control-center');
  assert.equal(healthJson.commit, 'deadbeef1234567890');

  // 2. Host anti-DNS-rebinding guard -> 403
  const rebindRes = await rawHttpRequest({
    port,
    method: 'GET',
    path: '/api/health',
    headers: { Host: 'evil.attacker.com:3040' },
  });
  assert.equal(rebindRes.status, 403);

  // 3. Cross-site Sec-Fetch-Site -> 403
  const crossSiteRes = await rawHttpRequest({
    port,
    method: 'POST',
    path: '/api/operations/pause',
    headers: { Host: `127.0.0.1:${port}`, 'Sec-Fetch-Site': 'cross-site' },
  });
  assert.equal(crossSiteRes.status, 403);

  // 4. Cross-origin Origin header -> 403
  const badOriginRes = await rawHttpRequest({
    port,
    method: 'POST',
    path: '/api/operations/pause',
    headers: { Host: `127.0.0.1:${port}`, Origin: 'http://evil.site:8080' },
  });
  assert.equal(badOriginRes.status, 403);

  // 5. Strict input validation -> 400
  const badUserRes = await fetch(`${baseUrl}/api/devices/DEV123/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'bad;rm -rf /', type: 'secondary' }),
  });
  assert.equal(badUserRes.status, 400);

  const badPathRes = await fetch(`${baseUrl}/api/devices/DEV123/files?path=${encodeURIComponent('/sdcard/../etc')}`);
  assert.equal(badPathRes.status, 400);

  // 6. Preview route uses aligned { path, content, truncated } shape
  const previewRes = await fetch(`${baseUrl}/api/devices/DEV123/files/preview?path=${encodeURIComponent('/sdcard/readme.txt')}`);
  assert.equal(previewRes.status, 200);
  const previewJson = (await previewRes.json()) as { path: string; content: string; truncated: boolean };
  assert.equal(previewJson.content, 'preview:/sdcard/readme.txt');
  assert.equal(previewJson.truncated, false);

  // 7. Multipart APK install & temp upload cleanup
  const form = new FormData();
  form.append('apk', new Blob(['fake-apk-bytes'], { type: 'application/vnd.android.package-archive' }), 'app.apk');
  form.append('userId', '0');
  const apkRes = await fetch(`${baseUrl}/api/devices/DEV123/apps/install`, {
    method: 'POST',
    body: form,
  });
  assert.equal(apkRes.status, 200);
  const apkJson = (await apkRes.json()) as { ok: boolean; output: string };
  assert.equal(apkJson.ok, true);
  assert.equal(fs.readdirSync(uploadDir).length, 0);

  // 8. Operations pause, enqueue, retry, resume
  const pauseRes = await fetch(`${baseUrl}/api/operations/pause`, { method: 'POST' });
  assert.equal((await pauseRes.json() as { paused: boolean }).paused, true);

  const enqueueRes = await fetch(`${baseUrl}/api/operations/enqueue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Limpeza de teste HTTP',
      type: 'clean_paths',
      deviceSerial: 'DEV123',
      items: [{ target: '__trim_caches__' }],
    }),
  });
  assert.equal(enqueueRes.status, 200);
  const enqJson = (await enqueueRes.json()) as { job: { id: string } };

  const resumeRes = await fetch(`${baseUrl}/api/operations/resume`, { method: 'POST' });
  assert.equal((await resumeRes.json() as { paused: boolean }).paused, false);
  await opQueue.waitUntilIdle();

  const retryRes = await fetch(`${baseUrl}/api/operations/${encodeURIComponent(enqJson.job.id)}/retry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ onlyFailed: false }),
  });
  assert.equal(retryRes.status, 200);
  await opQueue.waitUntilIdle();

  // 9. Backups export, list, download & path confinement
  const settingsExpRes = await fetch(`${baseUrl}/api/devices/DEV123/backup/settings-export`, { method: 'POST' });
  assert.equal(settingsExpRes.status, 200);
  const settingsExpJson = (await settingsExpRes.json()) as { ok: boolean; fileName: string };
  assert.equal(settingsExpJson.ok, true);

  const listBackupsRes = await fetch(`${baseUrl}/api/backups`);
  assert.equal(listBackupsRes.status, 200);
  const listed = (await listBackupsRes.json()) as { backups: Array<{ id: string; kind: string }> };
  assert.equal(listed.backups.length, 1);
  assert.equal(listed.backups[0].id, settingsExpJson.fileName);

  const dlRes = await fetch(`${baseUrl}/api/backups/${encodeURIComponent(settingsExpJson.fileName)}/download`);
  assert.equal(dlRes.status, 200);

  const traversalRes = await fetch(`${baseUrl}/api/backups/..%2F..%2Fetc%2Fpasswd/download`);
  assert.equal(traversalRes.status, 400);

  const delRes = await fetch(`${baseUrl}/api/backups/${encodeURIComponent(settingsExpJson.fileName)}`, {
    method: 'DELETE',
  });
  assert.equal(delRes.status, 200);

  // 10. Multi-APK: install-independent enqueues job & keeps uploadDir clean
  const indForm = new FormData();
  indForm.append('apks', new Blob(['apk-a'], { type: 'application/vnd.android.package-archive' }), 'appA.apk');
  indForm.append('apks', new Blob(['apk-b'], { type: 'application/vnd.android.package-archive' }), 'appB.apk');
  indForm.append('userId', '0');
  const indRes = await fetch(`${baseUrl}/api/devices/DEV123/apps/install-independent`, {
    method: 'POST',
    body: indForm,
  });
  assert.equal(indRes.status, 200);
  const indJson = (await indRes.json()) as { job: { id: string; totalItems: number; queuedItems?: Array<{ itemId: string }> } };
  assert.equal(indJson.job.totalItems, 2);
  await opQueue.waitUntilIdle();
  assert.equal(fs.readdirSync(uploadDir).length, 0);

  // 11. Multi-APK: install-multiple rejects arbitrary multi-APKs and orders base.apk before splits
  const badMultiForm = new FormData();
  badMultiForm.append('apks', new Blob(['a']), 'app1.apk');
  badMultiForm.append('apks', new Blob(['b']), 'app2.apk');
  const badMultiRes = await fetch(`${baseUrl}/api/devices/DEV123/apps/install-multiple`, {
    method: 'POST',
    body: badMultiForm,
  });
  assert.equal(badMultiRes.status, 400);

  adb.recordedDeviceAdbCalls = [];
  const goodSplitForm = new FormData();
  goodSplitForm.append('apks', new Blob(['split-arm']), 'split_config.arm64_v8a.apk');
  goodSplitForm.append('apks', new Blob(['base']), 'base.apk');
  const goodSplitRes = await fetch(`${baseUrl}/api/devices/DEV123/apps/install-multiple`, {
    method: 'POST',
    body: goodSplitForm,
  });
  assert.equal(goodSplitRes.status, 200);
  const goodSplitJson = (await goodSplitRes.json()) as { ok: boolean; baseApk: string; splitCount: number };
  assert.equal(goodSplitJson.ok, true);
  assert.equal(goodSplitJson.baseApk, 'base.apk');
  assert.equal(goodSplitJson.splitCount, 1);
  const installMultipleCall = adb.recordedDeviceAdbCalls.find((c) => c.args[0] === 'install-multiple');
  assert.ok(installMultipleCall);
  assert.equal(fs.readdirSync(uploadDir).length, 0);

  // 12. Selective retry via itemIds & destructive unknown_result guard via HTTP
  store.addOperationJob({
    id: 'http-unknown-job',
    title: 'Delete interrupted',
    type: 'file_delete',
    deviceSerial: 'DEV123',
    userId: 0,
    destructive: true,
    status: 'failed',
    progress: 0,
    totalItems: 1,
    completedItems: 0,
    createdAt: new Date().toISOString(),
    queuedItems: [{ itemId: 'u-item-1', target: '/sdcard/Download/unknown.tmp' }],
    results: [
      {
        itemId: 'u-item-1',
        target: '/sdcard/Download/unknown.tmp',
        success: false,
        resultStatus: 'unknown_result',
        message: 'Timeout',
      },
    ],
    reversibleCount: 0,
  });

  const blockedRetryRes = await fetch(`${baseUrl}/api/operations/http-unknown-job/retry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemIds: ['u-item-1'], onlyFailed: true }),
  });
  assert.equal(blockedRetryRes.status, 400);

  const allowedRetryRes = await fetch(`${baseUrl}/api/operations/http-unknown-job/retry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemIds: ['u-item-1'], onlyFailed: true, includeUnknownResult: true }),
  });
  assert.equal(allowedRetryRes.status, 200);
  await opQueue.waitUntilIdle();

  // 13. Open app settings, power keyevent, and scrcpy capabilities
  const openSettingsRes = await fetch(`${baseUrl}/api/devices/DEV123/apps/com.example.app/open-settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: 0 }),
  });
  assert.equal(openSettingsRes.status, 200);

  const wakeRes = await fetch(`${baseUrl}/api/devices/DEV123/power/keyevent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'wakeup' }),
  });
  assert.equal(wakeRes.status, 200);

  const badPowerRes = await fetch(`${baseUrl}/api/devices/DEV123/power/keyevent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'invalid_action' }),
  });
  assert.equal(badPowerRes.status, 400);

  const scrcpyCapsRes = await fetch(`${baseUrl}/api/scrcpy/capabilities`);
  assert.equal(scrcpyCapsRes.status, 200);
  const scrcpyCapsJson = (await scrcpyCapsRes.json()) as { capabilities: { orientationFlag: string } };
  assert.ok(['orientation', 'lock-video-orientation'].includes(scrcpyCapsJson.capabilities.orientationFlag));

  // 14. Exported APKs library list & reinstall queue
  const exportedPkgDir = path.join(exportDir, 'apks', 'com.example.exported');
  fs.mkdirSync(exportedPkgDir, { recursive: true });
  fs.writeFileSync(path.join(exportedPkgDir, 'base.apk'), 'fake-base-apk');

  const exportedRes = await fetch(`${baseUrl}/api/apps/exported`);
  assert.equal(exportedRes.status, 200);
  const exportedJson = (await exportedRes.json()) as { exported: Array<{ packageName: string; files: string[] }> };
  assert.equal(exportedJson.exported.length, 1);
  assert.equal(exportedJson.exported[0].packageName, 'com.example.exported');

  const reinstallRes = await fetch(`${baseUrl}/api/devices/DEV123/apps/reinstall-exported`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ packages: ['com.example.exported'], userId: 0 }),
  });
  assert.equal(reinstallRes.status, 200);
  await opQueue.waitUntilIdle();
  assert.equal(fs.readdirSync(path.join(dataDir, 'staged-apks')).length, 0);

  // 15. Settings snapshot content endpoint + traversal guard + sidecar manifest cleanup on delete
  const snapRes = await fetch(`${baseUrl}/api/devices/DEV123/backup/settings-export`, { method: 'POST' });
  assert.equal(snapRes.status, 200);
  const snapData = (await snapRes.json()) as { fileName: string };
  const snapContentRes = await fetch(`${baseUrl}/api/backups/${encodeURIComponent(snapData.fileName)}/settings-content`);
  assert.equal(snapContentRes.status, 200);
  const snapContent = (await snapContentRes.json()) as { settings: { global: Record<string, string> } };
  assert.equal(snapContent.settings.global.window_animation_scale, '0.5');

  const badSnapContent = await fetch(`${baseUrl}/api/backups/not-json.ab/settings-content`);
  assert.equal(badSnapContent.status, 400);

  const delSnapRes = await fetch(`${baseUrl}/api/backups/${encodeURIComponent(snapData.fileName)}`, { method: 'DELETE' });
  assert.equal(delSnapRes.status, 200);
  assert.equal(fs.existsSync(path.join(exportDir, 'backups', '.manifests', `${snapData.fileName}.json`)), false);

  // 16. Apps Manager metadata batch & icon endpoints (validation, 404 fallback, caching & serving)
  const badBatchRes = await fetch(`${baseUrl}/api/devices/DEV123/apps/metadata/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ packages: ['bad pkg!'], userId: 0 }),
  });
  assert.equal(badBatchRes.status, 400);

  const missingIconRes = await fetch(`${baseUrl}/api/devices/DEV123/apps/com.example.missing/icon?userId=0`);
  assert.equal(missingIconRes.status, 404);

  const badIconPkgRes = await fetch(`${baseUrl}/api/devices/DEV123/apps/..%2Fetc/icon?userId=0`);
  assert.equal(badIconPkgRes.status, 400);

  const batchRes = await fetch(`${baseUrl}/api/devices/DEV123/apps/metadata/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ packages: ['com.example.missing'], userId: 0 }),
  });
  assert.equal(batchRes.status, 200);
  const batchJson = (await batchRes.json()) as {
    items: Array<{ packageName: string; appName: string | null; hasIcon: boolean; metadataStatus: string }>;
  };
  assert.equal(batchJson.items.length, 1);
  assert.equal(batchJson.items[0].packageName, 'com.example.missing');
  assert.equal(batchJson.items[0].metadataStatus, 'unavailable');
});

test('API HTTP: /apps, /apps/metadata/batch e /apps/:packageName/icon hidratam nome real e servem ícone PNG por perfil', async (t) => {
  const { AppMetadataCacheService } = await import('./adb/appMetadataCache');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-api-meta-test-'));
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03]);

  class AppsMetaMockRunner extends AdbRunner {
    override async runShell(_serial: string, args: string[]): Promise<ExecResult> {
      if (args[0] === 'pm' && args[1] === 'list' && args[2] === 'packages') {
        const uidIdx = args.indexOf('--user');
        const uid = uidIdx >= 0 ? Number(args[uidIdx + 1]) : 0;
        if (args.includes('-d') || args.includes('-s')) {
          return { exitCode: 0, stdout: '', stderr: '' };
        }
        return {
          exitCode: 0,
          stdout:
            uid === 10
              ? 'package:/data/app/~~work/com.whatsapp/base.apk=com.whatsapp\n'
              : 'package:/data/app/~~0/com.whatsapp/base.apk=com.whatsapp\n',
          stderr: '',
        };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    }

    override async runDeviceAdb(_serial: string, args: string[]): Promise<ExecResult> {
      if (args[0] === 'pull') {
        fs.writeFileSync(args[2], `apk:${args[1]}`);
        return { exitCode: 0, stdout: '1 file pulled', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    }
  }

  const store = new LocalStore(dataDir);
  const adb = new AppsMetaMockRunner();
  const metadataCache = new AppMetadataCacheService(adb, dataDir, {
    extractFromApk: (apkFile) => {
      const tag = fs.readFileSync(apkFile, 'utf-8');
      return {
        appName: tag.includes('~~work') ? 'WhatsApp Work' : 'WhatsApp',
        icon: { data: PNG_BYTES, mimeType: 'image/png', ext: 'png', entryName: 'res/mipmap-xxhdpi/ic_launcher.png' },
      };
    },
  });

  const opQueue = new OperationQueue(adb, store);
  const scrcpy = new ScrcpyManager();
  const updater = new GitAutoUpdater(tmp, store, undefined, {
    waitForActiveAdbOps: async () => {},
    getActiveAdbOpsCount: () => 0,
    restartApplication: async () => ({ ok: true }),
  });

  const app = createApiApp({
    adb,
    store,
    opQueue,
    scrcpy,
    updater,
    bootCommit: 'deadbeef',
    bootVersion: '1.0.0',
    port: 3041,
    bindHost: '127.0.0.1',
    localOnly: true,
    appMetadataCache: metadataCache,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // Initial /apps returns pending metadataStatus before batch
  const initialAppsRes = await fetch(`${baseUrl}/api/devices/DEV123/apps?userId=0`);
  assert.equal(initialAppsRes.status, 200);
  const initialApps = (await initialAppsRes.json()) as { apps: Array<{ packageName: string; metadataStatus: string }> };
  assert.equal(initialApps.apps[0].metadataStatus, 'pending');

  // Batch extraction populates cache for userId=0 and userId=10 independently
  const batch0Res = await fetch(`${baseUrl}/api/devices/DEV123/apps/metadata/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ packages: ['com.whatsapp'], userId: 0 }),
  });
  assert.equal(batch0Res.status, 200);
  const batch0 = (await batch0Res.json()) as { items: Array<{ appName: string; hasIcon: boolean }> };
  assert.equal(batch0.items[0].appName, 'WhatsApp');
  assert.equal(batch0.items[0].hasIcon, true);

  const batch10Res = await fetch(`${baseUrl}/api/devices/DEV123/apps/metadata/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ packages: ['com.whatsapp'], userId: 10 }),
  });
  assert.equal(batch10Res.status, 200);
  const batch10 = (await batch10Res.json()) as { items: Array<{ appName: string; hasIcon: boolean }> };
  assert.equal(batch10.items[0].appName, 'WhatsApp Work');

  // Subsequent /apps returns hydrated metadata directly from persistent cache
  const hydratedRes = await fetch(`${baseUrl}/api/devices/DEV123/apps?userId=0`);
  const hydrated = (await hydratedRes.json()) as { apps: Array<{ appName: string; hasIcon: boolean; metadataStatus: string }> };
  assert.equal(hydrated.apps[0].appName, 'WhatsApp');
  assert.equal(hydrated.apps[0].hasIcon, true);
  assert.equal(hydrated.apps[0].metadataStatus, 'ready');

  // Icon endpoint serves PNG bytes with nosniff header
  const iconRes = await fetch(`${baseUrl}/api/devices/DEV123/apps/com.whatsapp/icon?userId=0`);
  assert.equal(iconRes.status, 200);
  assert.equal(iconRes.headers.get('content-type'), 'image/png');
  assert.equal(iconRes.headers.get('x-content-type-options'), 'nosniff');
  const iconBuf = Buffer.from(await iconRes.arrayBuffer());
  assert.deepEqual(iconBuf, PNG_BYTES);
});
