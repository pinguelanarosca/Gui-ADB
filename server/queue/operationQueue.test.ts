import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AdbRunner, ExecResult } from '../adb/runner';
import { LocalStore } from '../storage';
import { OperationQueue } from './operationQueue';

class FakeQueueAdbRunner extends AdbRunner {
  calls: Array<{ serial: string; args: string[] }> = [];
  handler: (serial: string, args: string[]) => ExecResult = (_s, args) => {
    if (args[0] === 'sh' && args[1] === '-c' && args[2]?.includes('PROBE_OK=1')) {
      return {
        exitCode: 0,
        stdout: [
          'PARENT_EXISTS=1',
          'EXISTS=1',
          'IS_SYMLINK=0',
          'REAL_PARENT=/storage/emulated/0/Android/data/com.fail.app',
          'REAL_TARGET=/storage/emulated/0/Android/data/com.fail.app/cache',
          'LINK_RAW=',
          'PROBE_OK=1',
        ].join('\n'),
        stderr: '',
      };
    }
    return {
      exitCode: 0,
      stdout: 'Success',
      stderr: '',
    };
  };

  override async runShell(serial: string, shellArgs: string[]): Promise<ExecResult> {
    this.calls.push({ serial, args: shellArgs });
    return this.handler(serial, shellArgs);
  }

  override async runDeviceAdb(serial: string, args: string[]): Promise<ExecResult> {
    this.calls.push({ serial, args });
    return this.handler(serial, args);
  }
}

test('OperationQueue reconcilia jobs interrompidos no construtor e suporta retryJob apenas de falhos', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-queue-reconcile-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const store = new LocalStore(dataDir);
  store.addOperationJob({
    id: 'crashed-1',
    title: 'Lote interrompido',
    type: 'app_clear_cache',
    deviceSerial: 'SER1',
    userId: 0,
    destructive: false,
    status: 'running',
    progress: 50,
    totalItems: 2,
    completedItems: 1,
    createdAt: new Date().toISOString(),
    results: [
      { target: 'com.ok.app', success: true, message: 'OK' },
      { target: 'com.fail.app', success: false, message: 'Timeout' },
    ],
    reversibleCount: 0,
    queuedItems: [{ target: 'com.ok.app' }, { target: 'com.fail.app' }],
  });

  const adb = new FakeQueueAdbRunner();
  const queue = new OperationQueue(adb, store);

  const reconciled = store.getOperationJob('crashed-1');
  assert.equal(reconciled?.status, 'partial');
  assert.equal(reconciled?.results[0].resultStatus, 'success');
  assert.equal(reconciled?.results[1].resultStatus, 'confirmed_failure');
  assert.match(reconciled?.error || '', /Interrompido/);

  const retried = queue.retryJob('crashed-1', true);
  assert.equal(retried.totalItems, 1);
  assert.equal(retried.retriedFromJobId, 'crashed-1');
  await queue.waitUntilIdle();

  const finishedRetry = store.getOperationJob(retried.id);
  assert.equal(finishedRetry?.status, 'completed');
  assert.equal(finishedRetry?.results[0].target, 'com.fail.app');
  assert.equal(finishedRetry?.results[0].resultStatus, 'success');
});

test('OperationQueue reconcilia itens in-flight como unknown_result, pendentes como unexecuted e status failed sem sucessos', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-queue-reconcile-unknown-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const store = new LocalStore(dataDir);
  store.addOperationJob({
    id: 'crashed-0',
    title: 'Exclusão interrompida',
    type: 'file_delete',
    deviceSerial: 'SER1',
    userId: 0,
    destructive: true,
    status: 'running',
    progress: 0,
    totalItems: 3,
    completedItems: 0,
    createdAt: new Date().toISOString(),
    results: [],
    reversibleCount: 0,
    queuedItems: [
      { itemId: 'i1', target: '/sdcard/Download/a.tmp' },
      { itemId: 'i2', target: '/sdcard/Download/b.tmp' },
      { itemId: 'i3', target: '/sdcard/Download/c.tmp' },
    ],
  });

  const adb = new FakeQueueAdbRunner();
  const queue = new OperationQueue(adb, store);
  const rec = store.getOperationJob('crashed-0')!;
  assert.equal(rec.status, 'failed');
  assert.equal(rec.results.length, 3);
  assert.equal(rec.results[0].resultStatus, 'unknown_result');
  assert.equal(rec.results[1].resultStatus, 'unexecuted');
  assert.equal(rec.results[2].resultStatus, 'unexecuted');

  // Retrying destructive job without includeUnknownResult executes ONLY unexecuted items (i2, i3)
  const safeRetry = queue.retryJob('crashed-0', { onlyFailed: true });
  assert.equal(safeRetry.totalItems, 2);
  await queue.waitUntilIdle();

  // Explicitly selecting unknown_result item without includeUnknownResult must be blocked
  assert.throws(
    () => queue.retryJob('crashed-0', { itemIds: ['i1'], onlyFailed: false }),
    /resultado desconhecido/i,
  );

  // Explicit confirmation allows retrying unknown_result item
  const confirmedRetry = queue.retryJob('crashed-0', {
    itemIds: ['i1'],
    onlyFailed: false,
    includeUnknownResult: true,
  });
  assert.equal(confirmedRetry.totalItems, 1);
  assert.equal(confirmedRetry.queuedItems?.[0].target, '/sdcard/Download/a.tmp');
  await queue.waitUntilIdle();
});

test('OperationQueue app_install preserva APK em staging na falha/timeout e remove apenas após sucesso', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-queue-apk-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const stagedDir = path.join(dataDir, 'staged-apks', 'batch-test');
  fs.mkdirSync(stagedDir, { recursive: true });
  const apkFail = path.join(stagedDir, '0-fail.apk');
  const apkTimeout = path.join(stagedDir, '1-timeout.apk');
  fs.writeFileSync(apkFail, 'apk-fail');
  fs.writeFileSync(apkTimeout, 'apk-timeout');

  const store = new LocalStore(dataDir);
  const adb = new FakeQueueAdbRunner();
  let attempt = 0;
  adb.handler = (_s, args) => {
    attempt++;
    const fileArg = args[args.length - 1] || '';
    if (attempt === 1 && fileArg.endsWith('0-fail.apk')) {
      return { exitCode: 1, stdout: 'Failure [INSTALL_FAILED_VERSION_DOWNGRADE]', stderr: '' };
    }
    if (fileArg.endsWith('1-timeout.apk')) {
      return { exitCode: 1, stdout: '', stderr: 'Timeout', timedOut: true };
    }
    return { exitCode: 0, stdout: 'Success', stderr: '' };
  };

  const queue = new OperationQueue(adb, store);
  const job = queue.enqueue({
    title: 'Instalar APKs independentes',
    type: 'app_install',
    deviceSerial: 'SER1',
    items: [
      { target: 'app.apk', params: { localPath: apkFail, downgrade: false } },
      { target: 'app2.apk', params: { localPath: apkTimeout, downgrade: false } },
    ],
  });

  await queue.waitUntilIdle();
  const done = store.getOperationJob(job.id)!;
  assert.equal(done.status, 'failed');
  assert.equal(done.results[0].resultStatus, 'confirmed_failure');
  assert.equal(done.results[1].resultStatus, 'unknown_result');
  // Both staged files MUST be preserved for retry
  assert.equal(fs.existsSync(apkFail), true);
  assert.equal(fs.existsSync(apkTimeout), true);

  // Retry only the first item (confirmed_failure) -> succeeds and removes staged file
  const firstId = done.queuedItems![0].itemId;
  assert.ok(firstId);
  const retry = queue.retryJob(job.id, { itemIds: [firstId], onlyFailed: true });
  await queue.waitUntilIdle();
  const retryDone = store.getOperationJob(retry.id)!;
  assert.equal(retryDone.status, 'completed');
  assert.equal(fs.existsSync(apkFail), false);
  assert.equal(fs.existsSync(apkTimeout), true);

  // Refuses retrying an already-completed job when onlyFailed=true
  assert.throws(() => queue.retryJob(retry.id, { onlyFailed: true }), /já foram concluídos com sucesso/);
});

test('OperationQueue diferencia alvos duplicados por itemId na reexecução seletiva', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-queue-dup-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const store = new LocalStore(dataDir);
  const adb = new FakeQueueAdbRunner();
  let callIndex = 0;
  adb.handler = () => {
    callIndex++;
    if (callIndex === 1) return { exitCode: 0, stdout: 'Success', stderr: '' };
    return { exitCode: 1, stdout: '', stderr: 'Permissão negada' };
  };

  const queue = new OperationQueue(adb, store);
  const job = queue.enqueue({
    title: 'Alvos duplicados',
    type: 'process_force_stop',
    deviceSerial: 'SER1',
    items: [
      { target: 'com.dup.app', params: { label: 'first' } },
      { target: 'com.dup.app', params: { label: 'second' } },
    ],
  });
  await queue.waitUntilIdle();

  const finished = store.getOperationJob(job.id)!;
  assert.equal(finished.status, 'partial');
  assert.equal(finished.results[0].success, true);
  assert.equal(finished.results[1].success, false);
  assert.notEqual(finished.queuedItems?.[0].itemId, finished.queuedItems?.[1].itemId);

  // Retry only failed selects strictly the second instance
  const retry = queue.retryJob(job.id, { onlyFailed: true });
  assert.equal(retry.totalItems, 1);
  assert.equal(retry.queuedItems?.[0].params?.label, 'second');
  await queue.waitUntilIdle();
});

test('OperationQueue executa limpeza em lote (__thumbnails__, __temp_logs__, __empty_dirs__) sem expansão de glob no host', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-queue-clean-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const store = new LocalStore(dataDir);
  const adb = new FakeQueueAdbRunner();
  const queue = new OperationQueue(adb, store);

  const job = queue.enqueue({
    title: 'Limpeza segura',
    type: 'clean_paths',
    deviceSerial: 'SER1',
    destructive: true,
    items: [
      { target: '__thumbnails__' },
      { target: '__temp_logs__' },
      { target: '__empty_dirs__' },
    ],
  });

  await queue.waitUntilIdle();
  const completed = store.getOperationJob(job.id);
  assert.equal(completed?.status, 'completed');
  assert.equal(adb.calls.length, 3);
  assert.equal(adb.calls[0].args[0], 'sh');
  assert.equal(adb.calls[0].args[1], '-c');
  assert.ok(adb.calls[1].args[2].includes('-name "*.tmp"'));
});

test('OperationQueue suporta pause/resume, configurações uimode/font_scale/usb, revertJob e ETA', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-queue-settings-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const store = new LocalStore(dataDir);
  const adb = new FakeQueueAdbRunner();
  const queue = new OperationQueue(adb, store);

  assert.equal(queue.pause().paused, true);
  const queuedWhilePaused = queue.enqueue({
    title: 'Ajustar modo noturno e fonte',
    type: 'setting_update',
    deviceSerial: 'SER1',
    items: [
      { target: 'uimode.night', params: { namespace: 'uimode', key: 'night', value: 'yes', previousValue: 'no' } },
      { target: 'system.font_scale', params: { namespace: 'system', key: 'font_scale', value: '1.15', previousValue: '1.0' } },
      { target: 'usb.functions', params: { namespace: 'usb', key: 'functions', value: 'mtp' } },
    ],
  });

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(adb.calls.length, 0);

  assert.equal(queue.resume().paused, false);
  await queue.waitUntilIdle();

  const done = store.getOperationJob(queuedWhilePaused.id);
  assert.equal(done?.status, 'completed');
  assert.equal(done?.reversibleCount, 2);
  assert.equal(done?.estimatedRemainingMs, 0);

  const revertJob = await queue.revertJob(queuedWhilePaused.id);
  assert.equal(revertJob.status, 'completed');
  assert.equal(revertJob.results.length, 2);
  assert.ok(adb.calls.some((c) => c.args.join(' ') === 'cmd uimode night no'));
  assert.ok(adb.calls.some((c) => c.args.join(' ') === "settings put system font_scale '1.0'"));
});

test('OperationQueue aborta lote restante com erro claro se dispositivo ficar offline/not found', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-queue-disconnect-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const store = new LocalStore(dataDir);
  const adb = new FakeQueueAdbRunner();
  let count = 0;
  adb.handler = () => {
    count++;
    if (count === 1) return { exitCode: 0, stdout: 'Success', stderr: '' };
    return { exitCode: 1, stdout: '', stderr: "adb: device 'SER1' not found" };
  };

  const queue = new OperationQueue(adb, store);
  const job = queue.enqueue({
    title: 'Forçar parada em lote',
    type: 'process_force_stop',
    deviceSerial: 'SER1',
    items: [
      { target: 'com.example.one' },
      { target: 'com.example.two' },
      { target: 'com.example.three' },
      { target: 'com.example.four' },
    ],
  });

  await queue.waitUntilIdle();
  const result = store.getOperationJob(job.id);
  assert.equal(result?.status, 'partial');
  assert.equal(result?.results.length, 4);
  assert.equal(result?.results[2].resultStatus, 'unexecuted');
  assert.equal(result?.results[3].resultStatus, 'unexecuted');
  assert.equal(adb.calls.length, 2); // Stopped executing items 3 & 4 after device disconnect!
  assert.match(result?.error || '', /desconectado/i);
});
