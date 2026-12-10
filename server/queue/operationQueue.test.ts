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
  handler: (serial: string, args: string[]) => ExecResult = () => ({
    exitCode: 0,
    stdout: 'Success',
    stderr: '',
  });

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
  assert.equal(reconciled?.status, 'failed');
  assert.match(reconciled?.error || '', /Interrompido/);

  const retried = queue.retryJob('crashed-1', true);
  assert.equal(retried.totalItems, 1);
  await queue.waitUntilIdle();

  const finishedRetry = store.getOperationJob(retried.id);
  assert.equal(finishedRetry?.status, 'completed');
  assert.equal(finishedRetry?.results[0].target, 'com.fail.app');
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
  assert.equal(adb.calls.length, 2); // Stopped executing items 3 & 4 after device disconnect!
  assert.match(result?.error || '', /desconectado/i);
});
