import { execFileSync, spawn } from 'child_process';
import express, { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import multer from 'multer';
import os from 'os';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { AdbRunner } from './server/adb/runner';
import { parseLogcatLine } from './server/adb/parsers';
import {
  isSafeAndroidPath,
  isValidDeviceSerial,
  isValidPackageName,
  parseSafeAdbCommand,
} from './server/adb/safety';
import { DEFAULT_LOCAL_PORT } from './server/network/portManager';
import { OperationQueue } from './server/queue/operationQueue';
import { ScrcpyManager } from './server/scrcpy/manager';
import { LocalStore } from './server/storage';
import { GitAutoUpdater } from './server/updater/gitUpdater';
import { SupervisorHandoff } from './server/updater/supervisor';
import { OperationType } from './server/types';

const IS_AI_STUDIO_CONTAINER = process.env.DISABLE_HMR === 'true';
const BIND_HOST = process.env.ADB_CC_HOST || (IS_AI_STUDIO_CONTAINER ? '0.0.0.0' : '127.0.0.1');

const appDir = process.cwd();
const store = new LocalStore();
const PORT = IS_AI_STUDIO_CONTAINER
  ? Number(process.env.PORT || 3000)
  : Number(process.env.PORT || store.getRuntimePort(DEFAULT_LOCAL_PORT));

function readBootCommit(dir: string): string {
  if (process.env.ADB_CC_EXPECTED_COMMIT) {
    return process.env.ADB_CC_EXPECTED_COMMIT;
  }
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, timeout: 4000, encoding: 'utf-8' }).trim();
  } catch {
    return 'sem-repositorio-git';
  }
}

function readBootVersion(dir: string): string {
  try {
    const raw = fs.readFileSync(path.join(dir, 'package.json'), 'utf-8');
    return (JSON.parse(raw) as { version?: string }).version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

const BOOT_COMMIT = readBootCommit(appDir);
const BOOT_VERSION = readBootVersion(appDir);

const adb = new AdbRunner();
const scrcpy = new ScrcpyManager();
const opQueue = new OperationQueue(adb, store);

const uploadDir = path.join(os.tmpdir(), 'adb-control-center-uploads');
fs.mkdirSync(uploadDir, { recursive: true });
const upload = multer({
  dest: uploadDir,
  limits: { fileSize: 1024 * 1024 * 1024 }, // 1 GB max for large APKs / media transfers
});

const updater = new GitAutoUpdater(appDir, store, undefined, {
  waitForActiveAdbOps: () => opQueue.waitUntilIdle(),
  getActiveAdbOpsCount: () => opQueue.getActiveCount(),
  restartApplication: async ({ appDir: dir, backupDir, dataDir, fromCommit, toCommit, changelog, startedAt }) => {
    try {
      const serverEntry = path.join(dir, 'server.ts');
      if (!fs.existsSync(serverEntry)) {
        return { ok: false, error: 'Arquivo server.ts ausente após atualização.' };
      }

      const supervisorEnabled =
        process.env.ADB_CC_MANAGED_BY_SYSTEMD === '1' || process.env.ADB_CC_ALLOW_SELF_RESTART === '1';

      if (supervisorEnabled) {
        const handoffPath = path.join(dataDir, 'updater-handoff.json');
        const supervisorEntry = fs.existsSync(path.join(dir, 'server/updater/supervisor.ts'))
          ? path.join(dir, 'server/updater/supervisor.ts')
          : path.join(appDir, 'server/updater/supervisor.ts');

        const handoff: SupervisorHandoff = {
          appDir: dir,
          backupDir,
          dataDir,
          fromCommit,
          toCommit,
          healthUrl: `http://127.0.0.1:${PORT}/api/health`,
          oldPid: process.pid,
          mode: process.env.ADB_CC_MANAGED_BY_SYSTEMD === '1' ? 'systemd' : 'process',
          systemdService: process.env.ADB_CC_SYSTEMD_SERVICE || 'adb-control-center.service',
          startCommand: {
            cmd: process.execPath,
            args: ['--import', 'tsx', serverEntry],
            env: {
              NODE_ENV: 'production',
              PORT: String(PORT),
              ADB_CC_HOST: BIND_HOST,
              ADB_CC_LOCAL_ONLY: process.env.ADB_CC_LOCAL_ONLY || '1',
              ADB_CC_DATA_DIR: dataDir,
              ADB_CC_ALLOW_SELF_RESTART: '1',
            },
          },
          startupTimeoutMs: 25000,
          pollIntervalMs: 300,
          changelog,
          startedAt,
          logFile: path.join(dataDir, 'updater-supervisor.log'),
        };

        fs.writeFileSync(handoffPath, JSON.stringify(handoff, null, 2), 'utf-8');

        const supLogFd = fs.openSync(path.join(dataDir, 'updater-supervisor.log'), 'a');
        const supChild = spawn(process.execPath, ['--import', 'tsx', supervisorEntry, '--config', handoffPath], {
          cwd: dir,
          detached: true,
          stdio: ['ignore', supLogFd, supLogFd],
          env: { ...process.env, NODE_ENV: 'production' },
        });
        supChild.unref();
        try {
          fs.closeSync(supLogFd);
        } catch {
          // ignore
        }

        // Allow current HTTP response to flush before terminating so supervisor can restart & validate /api/health
        setTimeout(() => {
          scrcpy.stopAll();
          process.exit(0);
        }, 450);

        return { ok: true, supervisedAsync: true };
      }

      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Erro ao reiniciar aplicação.' };
    }
  },
});

// Start autonomous Git update scheduler (enabled by default per settings)
if (process.env.ADB_CC_DISABLE_UPDATER_SCHEDULER !== '1') {
  updater.startScheduler();
}

const app = express();
app.use(express.json({ limit: '10mb' }));

// Localhost-only guard when running locally on Ubuntu (non-container)
app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  if (BIND_HOST === '127.0.0.1' || process.env.ADB_CC_LOCAL_ONLY === '1') {
    const remote = req.socket.remoteAddress || '';
    const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    if (!isLoopback) {
      res.status(403).json({ error: 'Acesso negado: o backend ADB Control Center aceita apenas conexões locais (127.0.0.1).' });
      return;
    }
  }
  next();
});

// Health endpoint (used for update verification, rollback check & Ubuntu startup validation)
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'adb-control-center',
    commit: BOOT_COMMIT,
    shortCommit: BOOT_COMMIT === 'sem-repositorio-git' ? null : BOOT_COMMIT.slice(0, 7),
    version: BOOT_VERSION,
    port: PORT,
    pid: process.pid,
    timestamp: new Date().toISOString(),
  });
});

// Server-Sent Events for real-time Queue, Devices & Updater progress
const sseClients = new Set<Response>();
function broadcastSse(event: string, data: unknown) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    client.write(payload);
  }
}

opQueue.on('job:update', (job) => broadcastSse('job:update', job));
updater.on('updater:status', (status) => broadcastSse('updater:status', status));

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  sseClients.add(res);
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  req.on('close', () => {
    sseClients.delete(res);
  });
});

// System binaries & devices
app.get('/api/system/status', async (_req, res) => {
  const [binaries, devices] = await Promise.all([adb.getBinaryStatus(), adb.listDevices()]);
  res.json({ binaries, devices });
});

app.get('/api/devices', async (_req, res) => {
  const devices = await adb.listDevices();
  res.json({ devices });
});

app.post('/api/devices/connect-wifi', async (req, res) => {
  const { address } = req.body as { address?: string };
  const result = await adb.connectWifi(address || '');
  const ok = result.exitCode === 0 && !result.stdout.toLowerCase().includes('failed') && !result.stdout.toLowerCase().includes('cannot');
  res.status(ok ? 200 : 400).json({ ok, output: result.stdout || result.stderr });
});

app.post('/api/devices/pair-wifi', async (req, res) => {
  const { address, code } = req.body as { address?: string; code?: string };
  const result = await adb.pairWifi(address || '', code || '');
  const ok = result.exitCode === 0 && !result.stdout.toLowerCase().includes('failed');
  res.status(ok ? 200 : 400).json({ ok, output: result.stdout || result.stderr });
});

app.post('/api/devices/disconnect-wifi', async (req, res) => {
  const { address } = req.body as { address?: string };
  const result = await adb.disconnectWifi(address);
  res.json({ ok: result.exitCode === 0, output: result.stdout || result.stderr });
});

app.post('/api/devices/:serial/tcpip', async (req, res) => {
  const { serial } = req.params;
  const port = Number((req.body as { port?: number }).port || 5555);
  const result = await adb.enableTcpip(serial, port);
  res.status(result.exitCode === 0 ? 200 : 400).json({
    ok: result.exitCode === 0,
    output: result.stdout || result.stderr,
  });
});

app.get('/api/devices/:serial/overview', async (req, res) => {
  const { serial } = req.params;
  if (!isValidDeviceSerial(serial)) {
    res.status(400).json({ error: 'Serial inválido.' });
    return;
  }
  try {
    const overview = await adb.getDeviceOverview(serial);
    res.json({ overview });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao consultar dispositivo.' });
  }
});

// Apps & Packages
app.get('/api/devices/:serial/apps', async (req, res) => {
  const { serial } = req.params;
  const userId = Number(req.query.userId ?? 0);
  if (!isValidDeviceSerial(serial)) {
    res.status(400).json({ error: 'Serial inválido.' });
    return;
  }
  try {
    const apps = await adb.listApps(serial, userId);
    res.json({ apps });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao listar aplicativos.' });
  }
});

app.get('/api/devices/:serial/apps/:packageName/details', async (req, res) => {
  const { serial, packageName } = req.params;
  if (!isValidDeviceSerial(serial) || !isValidPackageName(packageName)) {
    res.status(400).json({ error: 'Parâmetros inválidos.' });
    return;
  }
  const [details, permissions] = await Promise.all([
    adb.getAppDetails(serial, packageName),
    adb.getAppPermissions(serial, packageName),
  ]);
  res.json({ details, permissions });
});

app.post('/api/devices/:serial/apps/install', upload.single('apk'), async (req, res) => {
  const { serial } = req.params;
  const userId = Number((req.body as { userId?: string }).userId ?? 0);
  const downgrade = (req.body as { downgrade?: string }).downgrade === 'true';
  if (!isValidDeviceSerial(serial) || !req.file) {
    res.status(400).json({ error: 'Arquivo APK ou dispositivo inválido.' });
    return;
  }
  const apkPath = req.file.path;
  try {
    const args = ['install', '-r', '--user', String(userId)];
    if (downgrade) args.push('-d');
    args.push(apkPath);
    const result = await adb.runDeviceAdb(serial, args, 120000);
    const ok = result.exitCode === 0 && result.stdout.includes('Success');
    res.status(ok ? 200 : 400).json({
      ok,
      output: result.stdout || result.stderr,
    });
  } finally {
    fs.rmSync(apkPath, { force: true });
  }
});

// Permissions
app.get('/api/devices/:serial/apps/:packageName/permissions', async (req, res) => {
  const { serial, packageName } = req.params;
  if (!isValidDeviceSerial(serial) || !isValidPackageName(packageName)) {
    res.status(400).json({ error: 'Parâmetros inválidos.' });
    return;
  }
  const permissions = await adb.getAppPermissions(serial, packageName);
  res.json({ permissions });
});

// Users & Profiles
app.get('/api/devices/:serial/users', async (req, res) => {
  const { serial } = req.params;
  if (!isValidDeviceSerial(serial)) {
    res.status(400).json({ error: 'Serial inválido.' });
    return;
  }
  const users = await adb.listUsers(serial);
  res.json({ users });
});

app.post('/api/devices/:serial/users', async (req, res) => {
  const { serial } = req.params;
  const { name, type } = req.body as { name?: string; type?: 'secondary' | 'managed' };
  const result = await adb.createUser(serial, name || '', type || 'secondary');
  const ok = result.exitCode === 0 && result.stdout.includes('Success');
  res.status(ok ? 200 : 400).json({ ok, output: result.stdout || result.stderr });
});

app.delete('/api/devices/:serial/users/:userId', async (req, res) => {
  const { serial, userId } = req.params;
  const result = await adb.removeUser(serial, Number(userId));
  res.status(result.exitCode === 0 ? 200 : 400).json({
    ok: result.exitCode === 0,
    output: result.stdout || result.stderr,
  });
});

// Cleaner & Storage
app.get('/api/devices/:serial/cleaner/scan', async (req, res) => {
  const { serial } = req.params;
  if (!isValidDeviceSerial(serial)) {
    res.status(400).json({ error: 'Serial inválido.' });
    return;
  }
  const categories = await adb.scanCleanableItems(serial);
  res.json({ categories });
});

app.get('/api/devices/:serial/storage/analyze', async (req, res) => {
  const { serial } = req.params;
  const basePath = String(req.query.path || '/sdcard');
  const minLargeMb = Number(req.query.minLargeMb || 25);
  if (!isValidDeviceSerial(serial)) {
    res.status(400).json({ error: 'Serial inválido.' });
    return;
  }
  const analysis = await adb.analyzeStorage(serial, basePath, minLargeMb);
  res.json({ analysis });
});

// Files (Bidirectional PC <-> Android)
app.get('/api/devices/:serial/files', async (req, res) => {
  const { serial } = req.params;
  const dir = String(req.query.path || '/sdcard');
  if (!isValidDeviceSerial(serial) || !isSafeAndroidPath(dir)) {
    res.status(400).json({ error: 'Parâmetros inválidos.' });
    return;
  }
  try {
    const entries = await adb.listFiles(serial, dir);
    res.json({ path: dir, entries });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao listar arquivos.' });
  }
});

app.post('/api/devices/:serial/files/mkdir', async (req, res) => {
  const { serial } = req.params;
  const { dirPath } = req.body as { dirPath?: string };
  const result = await adb.mkdirAndroid(serial, dirPath || '');
  res.status(result.exitCode === 0 ? 200 : 400).json({ ok: result.exitCode === 0, output: result.stderr || result.stdout });
});

app.post('/api/devices/:serial/files/rename', async (req, res) => {
  const { serial } = req.params;
  const { oldPath, newPath } = req.body as { oldPath?: string; newPath?: string };
  const result = await adb.renameAndroid(serial, oldPath || '', newPath || '');
  res.status(result.exitCode === 0 ? 200 : 400).json({ ok: result.exitCode === 0, output: result.stderr || result.stdout });
});

app.post('/api/devices/:serial/files/upload', upload.single('file'), async (req, res) => {
  const { serial } = req.params;
  const destDir = String((req.body as { destDir?: string }).destDir || '/sdcard/Download');
  if (!isValidDeviceSerial(serial) || !req.file || !isSafeAndroidPath(destDir)) {
    res.status(400).json({ error: 'Arquivo ou caminho de destino inválido.' });
    return;
  }
  const safeName = path.basename(req.file.originalname).replace(/[/\\]/g, '_');
  const androidTarget = path.posix.join(destDir, safeName);
  try {
    const result = await adb.pushFile(serial, req.file.path, androidTarget);
    res.status(result.exitCode === 0 ? 200 : 400).json({
      ok: result.exitCode === 0,
      target: androidTarget,
      output: result.stdout || result.stderr,
    });
  } finally {
    fs.rmSync(req.file.path, { force: true });
  }
});

app.get('/api/devices/:serial/files/download', async (req, res) => {
  const { serial } = req.params;
  const remotePath = String(req.query.path || '');
  if (!isValidDeviceSerial(serial) || !isSafeAndroidPath(remotePath)) {
    res.status(400).json({ error: 'Caminho inválido.' });
    return;
  }
  const tmpDest = path.join(uploadDir, `pull-${Date.now()}-${path.posix.basename(remotePath)}`);
  const result = await adb.pullFile(serial, remotePath, tmpDest);
  if (result.exitCode !== 0 || !fs.existsSync(tmpDest)) {
    res.status(400).json({ error: result.stderr || 'Falha ao transferir arquivo do dispositivo.' });
    return;
  }
  res.download(tmpDest, path.posix.basename(remotePath), () => {
    fs.rmSync(tmpDest, { force: true });
  });
});

// Processes
app.get('/api/devices/:serial/processes', async (req, res) => {
  const { serial } = req.params;
  if (!isValidDeviceSerial(serial)) {
    res.status(400).json({ error: 'Serial inválido.' });
    return;
  }
  const processes = await adb.listProcesses(serial);
  res.json({ processes });
});

// Advanced Settings & Diagnostics
app.get('/api/devices/:serial/settings', async (req, res) => {
  const { serial } = req.params;
  if (!isValidDeviceSerial(serial)) {
    res.status(400).json({ error: 'Serial inválido.' });
    return;
  }
  const snapshot = await adb.getAdvancedSettings(serial);
  res.json({ settings: snapshot });
});

app.get('/api/devices/:serial/diagnostics', async (req, res) => {
  const { serial } = req.params;
  if (!isValidDeviceSerial(serial)) {
    res.status(400).json({ error: 'Serial inválido.' });
    return;
  }
  const report = await adb.getDiagnostics(serial);
  res.json({ report });
});

app.get('/api/devices/:serial/screenshot', async (req, res) => {
  const { serial } = req.params;
  if (!isValidDeviceSerial(serial)) {
    res.status(400).json({ error: 'Serial inválido.' });
    return;
  }
  const png = await adb.captureScreenshot(serial);
  if (!png) {
    res.status(400).json({ error: 'Não foi possível capturar a tela do dispositivo.' });
    return;
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'no-store');
  res.send(png);
});

// Scrcpy
app.get('/api/scrcpy/sessions', (_req, res) => {
  res.json({ sessions: scrcpy.getSessions() });
});

app.post('/api/scrcpy/start', (req, res) => {
  try {
    const settings = store.getSettings();
    const session = scrcpy.startSession(req.body, path.join(settings.defaultExportDir, 'gravacoes'));
    res.json({ session });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao iniciar scrcpy.' });
  }
});

app.post('/api/scrcpy/stop', (req, res) => {
  const { serial } = req.body as { serial?: string };
  const stopped = serial ? scrcpy.stopSession(serial) : false;
  res.json({ stopped });
});

// Real-time Logcat SSE stream
app.get('/api/devices/:serial/logcat/stream', (req, res) => {
  const { serial } = req.params;
  const buffer = String(req.query.buffer || 'main');
  if (!isValidDeviceSerial(serial)) {
    res.status(400).json({ error: 'Serial inválido.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const child = adb.spawnLogcat(serial, buffer);
  let leftover = '';

  child.stdout?.on('data', (chunk: Buffer) => {
    const text = leftover + chunk.toString('utf-8');
    const lines = text.split(/\r?\n/);
    leftover = lines.pop() || '';
    const parsed = lines.filter(Boolean).map(parseLogcatLine);
    if (parsed.length > 0) {
      res.write(`event: logcat\ndata: ${JSON.stringify(parsed)}\n\n`);
    }
  });

  child.stderr?.on('data', (chunk: Buffer) => {
    res.write(`event: error\ndata: ${JSON.stringify({ message: chunk.toString('utf-8') })}\n\n`);
  });

  child.on('exit', () => {
    res.write(`event: closed\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  });

  req.on('close', () => {
    child.kill('SIGTERM');
  });
});

app.post('/api/devices/:serial/logcat/clear', async (req, res) => {
  const { serial } = req.params;
  const result = await adb.runDeviceAdb(serial, ['logcat', '-c'], 5000);
  res.json({ ok: result.exitCode === 0 });
});

// Integrated ADB Terminal
app.get('/api/terminal/data', (_req, res) => {
  res.json({
    history: store.getTerminalHistory(),
    favorites: store.getTerminalFavorites(),
  });
});

app.post('/api/terminal/execute', async (req, res) => {
  const { command, serial } = req.body as { command?: string; serial?: string };
  const parsed = parseSafeAdbCommand(command || '');
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const start = Date.now();
  let args = parsed.args;
  // Auto-target selected device unless command explicitly specifies -s / devices / connect / pair / version / start-server / kill-server
  const globalSubcommands = new Set(['devices', 'connect', 'disconnect', 'pair', 'version', 'start-server', 'kill-server', 'help']);
  if (serial && isValidDeviceSerial(serial) && !args.includes('-s') && !globalSubcommands.has(args[0])) {
    args = ['-s', serial, ...args];
  }

  const result = await adb.runAdb(args, 30000);
  const entry = {
    id: `term-${Date.now()}`,
    command: `adb ${args.join(' ')}`,
    deviceSerial: serial || null,
    executedAt: new Date().toISOString(),
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    durationMs: Date.now() - start,
  };
  store.addTerminalHistory(entry);
  res.json({ entry });
});

app.delete('/api/terminal/history', (_req, res) => {
  store.clearTerminalHistory();
  res.json({ ok: true });
});

app.post('/api/terminal/favorites', (req, res) => {
  const { name, command, category, description } = req.body as {
    name?: string;
    command?: string;
    category?: string;
    description?: string;
  };
  if (!name?.trim() || !command?.trim()) {
    res.status(400).json({ error: 'Nome e comando são obrigatórios.' });
    return;
  }
  const parsed = parseSafeAdbCommand(command);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const favorites = store.addTerminalFavorite({
    id: `fav-${Date.now()}`,
    name: name.trim(),
    command: `adb ${parsed.args.join(' ')}`,
    category: category?.trim() || 'Personalizado',
    description: description?.trim() || undefined,
  });
  res.json({ favorites });
});

app.delete('/api/terminal/favorites/:id', (req, res) => {
  const favorites = store.removeTerminalFavorite(req.params.id);
  res.json({ favorites });
});

// Operation Queue & History & Revert
app.get('/api/operations', (_req, res) => {
  res.json({
    active: opQueue.getActiveAndPending(),
    history: store.getOperationHistory(),
  });
});

app.post('/api/operations/enqueue', (req, res) => {
  const body = req.body as {
    title?: string;
    type?: OperationType;
    deviceSerial?: string;
    userId?: number;
    destructive?: boolean;
    items?: Array<{ target: string; params?: Record<string, unknown> }>;
  };

  if (!body.type || !body.deviceSerial || !isValidDeviceSerial(body.deviceSerial) || !Array.isArray(body.items) || body.items.length === 0) {
    res.status(400).json({ error: 'Requisição de operação inválida ou lista de alvos vazia.' });
    return;
  }

  const job = opQueue.enqueue({
    title: body.title || body.type,
    type: body.type,
    deviceSerial: body.deviceSerial,
    userId: body.userId ?? 0,
    destructive: body.destructive,
    items: body.items,
  });
  res.json({ job });
});

app.post('/api/operations/:id/cancel', (req, res) => {
  const result = opQueue.cancelJob(req.params.id);
  res.json(result);
});

app.post('/api/operations/:id/revert', async (req, res) => {
  try {
    const revertJob = await opQueue.revertJob(req.params.id);
    res.json({ job: revertJob });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Não foi possível reverter.' });
  }
});

// Settings
app.get('/api/settings', (_req, res) => {
  res.json({ settings: store.getSettings() });
});

app.put('/api/settings', (req, res) => {
  try {
    const updated = store.updateSettings(req.body);
    if (req.body.updater) {
      updater.updateConfig(req.body.updater);
    }
    res.json({ settings: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Configuração inválida.' });
  }
});

// Git Auto-Updater Routes
app.get('/api/updater/status', async (_req, res) => {
  const status = await updater.getStatus();
  res.json({ status });
});

app.put('/api/updater/config', async (req, res) => {
  try {
    const config = updater.updateConfig(req.body);
    const status = await updater.getStatus();
    res.json({ config, status });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Configuração de atualização inválida.' });
  }
});

app.post('/api/updater/check', async (_req, res) => {
  const status = await updater.checkForUpdates();
  res.json({ status });
});

app.post('/api/updater/apply', async (_req, res) => {
  try {
    const status = await updater.applyUpdate();
    res.json({ status });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Não foi possível aplicar a atualização.' });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(appDir, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, BIND_HOST, () => {
    console.log(`ADB Control Center rodando em http://${BIND_HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Falha ao iniciar servidor:', err);
  process.exit(1);
});
