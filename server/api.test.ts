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

  override async runDeviceAdb(_serial: string, args: string[]): Promise<ExecResult> {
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
});
