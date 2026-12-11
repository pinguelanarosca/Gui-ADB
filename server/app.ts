import express, { Express, NextFunction, Request, Response } from 'express';
import fs from 'fs';
import multer from 'multer';
import os from 'os';
import path from 'path';
import { AdbRunner } from './adb/runner';
import { AppMetadataCacheService } from './adb/appMetadataCache';
import { analyzeSplitApkSelection, formatApkInstallError } from './adb/apkSplit';
import { parseLogcatLine } from './adb/parsers';
import {
  isSafeAndroidPath,
  isSafeUserName,
  isValidDeviceSerial,
  isValidPackageName,
  isValidPermissionName,
  parseSafeAdbCommand,
} from './adb/safety';
import { OperationQueue } from './queue/operationQueue';
import { ScrcpyManager } from './scrcpy/manager';
import { LocalStore } from './storage';
import { GitAutoUpdater } from './updater/gitUpdater';
import { OperationType } from './types';

export interface CreateApiAppOptions {
  adb: AdbRunner;
  store: LocalStore;
  opQueue: OperationQueue;
  scrcpy: ScrcpyManager;
  updater: GitAutoUpdater;
  bootCommit: string;
  bootVersion: string;
  port: number;
  bindHost: string;
  localOnly: boolean;
  uploadDir?: string;
  appMetadataCache?: AppMetadataCacheService;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const LOOPBACK_REMOTE_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const VALID_OP_TYPES = new Set<OperationType>([
  'app_install',
  'app_uninstall',
  'app_disable',
  'app_enable',
  'app_restore',
  'app_export_apk',
  'app_clear_cache',
  'app_clear_data',
  'clean_trim_caches',
  'clean_paths',
  'permission_grant',
  'permission_revoke',
  'process_force_stop',
  'setting_update',
  'file_delete',
  'device_reboot',
  'batch_custom',
]);

function isValidUserId(raw: unknown): number | null {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0 || num > 99999) return null;
  return num;
}

function isSafeBackupId(id: string): boolean {
  return Boolean(id) && /^[a-zA-Z0-9._-]+$/.test(id) && !id.includes('..') && id !== '.' && id !== '..';
}

function resolveContainedPath(baseDir: string, targetName: string): string | null {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, targetName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) return null;
  return resolvedTarget;
}

function getBackupsDir(store: LocalStore): string {
  const dir = path.join(store.getSettings().defaultExportDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function extractHostWithoutPort(hostHeader: string): string {
  if (hostHeader.startsWith('[')) {
    const end = hostHeader.indexOf(']');
    return end >= 0 ? hostHeader.slice(1, end).toLowerCase() : hostHeader.toLowerCase();
  }
  return hostHeader.split(':')[0].toLowerCase();
}

function isLoopbackHost(hostHeader: string): boolean {
  const h = extractHostWithoutPort(hostHeader);
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

export function createApiApp(opts: CreateApiAppOptions): Express {
  const {
    adb,
    store,
    opQueue,
    scrcpy,
    updater,
    bootCommit,
    bootVersion,
    port,
    bindHost,
    localOnly,
  } = opts;

  const metadataCache = opts.appMetadataCache || new AppMetadataCacheService(adb, store.getDataDirectory());
  const uploadDir = opts.uploadDir || path.join(os.tmpdir(), 'adb-control-center-uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  const upload = multer({
    dest: uploadDir,
    limits: { fileSize: 1024 * 1024 * 1024 }, // 1 GB max for large APKs / backups
  });

  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // Localhost + Host + CSRF/Origin guard on /api/*
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const enforceLoopback = bindHost === '127.0.0.1' || localOnly;
    const hostHeader = String(req.headers.host || '').trim();

    if (enforceLoopback) {
      const remote = req.socket?.remoteAddress || '';
      if (!LOOPBACK_REMOTE_ADDRS.has(remote)) {
        res.status(403).json({
          error: 'Acesso negado: o backend ADB Control Center aceita apenas conexões locais (127.0.0.1).',
        });
        return;
      }
      if (hostHeader && !isLoopbackHost(hostHeader)) {
        res.status(403).json({ error: 'Host inválido detectado (proteção anti-DNS rebinding).' });
        return;
      }
    }

    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (secFetchSite === 'cross-site') {
      res.status(403).json({ error: 'Requisição cross-site bloqueada por política de segurança local.' });
      return;
    }

    if (MUTATING_METHODS.has(req.method.toUpperCase())) {
      const origin = String(req.headers.origin || '').trim();
      const referer = String(req.headers.referer || '').trim();
      const expectedHosts = new Set<string>();
      if (hostHeader) expectedHosts.add(hostHeader.toLowerCase());
      const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim().toLowerCase();
      if (forwardedHost) expectedHosts.add(forwardedHost);

      if (origin) {
        if (origin === 'null') {
          res.status(403).json({ error: 'Origin nula bloqueada em operação de escrita.' });
          return;
        }
        try {
          const originUrl = new URL(origin);
          if (expectedHosts.size > 0 && !expectedHosts.has(originUrl.host.toLowerCase())) {
            res.status(403).json({ error: `Origem cross-origin não autorizada (${originUrl.host}).` });
            return;
          }
        } catch {
          res.status(403).json({ error: 'Cabeçalho Origin inválido.' });
          return;
        }
      } else if (referer) {
        try {
          const refUrl = new URL(referer);
          if (expectedHosts.size > 0 && !expectedHosts.has(refUrl.host.toLowerCase())) {
            res.status(403).json({ error: `Referer cross-origin não autorizado (${refUrl.host}).` });
            return;
          }
        } catch {
          res.status(403).json({ error: 'Cabeçalho Referer inválido.' });
          return;
        }
      }
    }

    next();
  });

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'adb-control-center',
      commit: bootCommit,
      shortCommit: bootCommit === 'sem-repositorio-git' ? null : bootCommit.slice(0, 7),
      version: bootVersion,
      port,
      pid: process.pid,
      timestamp: new Date().toISOString(),
    });
  });

  // Server-Sent Events for real-time Queue, Devices & Updater progress
  const sseClients = new Set<Response>();
  const broadcastSse = (event: string, data: unknown) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      client.write(payload);
    }
  };

  opQueue.on('job:update', (job) => broadcastSse('job:update', job));
  opQueue.on('queue:state', (state) => broadcastSse('queue:state', state));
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
    const ok =
      result.exitCode === 0 &&
      !result.stdout.toLowerCase().includes('failed') &&
      !result.stdout.toLowerCase().includes('cannot');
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
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    const portNum = Number((req.body as { port?: number }).port || 5555);
    const result = await adb.enableTcpip(serial, portNum);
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

  app.get('/api/devices/:serial/capabilities', async (req, res) => {
    const { serial } = req.params;
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    try {
      const overview = await adb.getDeviceOverview(serial);
      res.json({ capabilities: overview.capabilities });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao detectar capacidades.' });
    }
  });

  // Apps & Packages
  app.get('/api/devices/:serial/apps', async (req, res) => {
    const { serial } = req.params;
    const userId = isValidUserId(req.query.userId ?? 0);
    if (!isValidDeviceSerial(serial) || userId === null) {
      res.status(400).json({ error: 'Serial ou usuário inválido.' });
      return;
    }
    try {
      const rawApps = await adb.listApps(serial, userId);
      const apps = metadataCache.hydrateApps(serial, userId, rawApps);
      res.json({ apps });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao listar aplicativos.' });
    }
  });

  app.post('/api/devices/:serial/apps/metadata/batch', async (req, res) => {
    const { serial } = req.params;
    const body = (req.body || {}) as { packages?: unknown; userId?: unknown };
    const userId = isValidUserId(body.userId ?? 0);
    const rawPackages = Array.isArray(body.packages) ? body.packages : [];
    const validPackages = Array.from(
      new Set(
        rawPackages
          .filter((p): p is string => typeof p === 'string' && isValidPackageName(p.trim()))
          .map((p) => p.trim()),
      ),
    );

    if (!isValidDeviceSerial(serial) || userId === null || validPackages.length === 0 || validPackages.length > 40) {
      res.status(400).json({ error: 'Serial, usuário ou lote de pacotes inválido (máximo 40 pacotes).' });
      return;
    }

    try {
      const items = await metadataCache.resolveMetadataBatch(serial, userId, validPackages);
      res.json({ items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao extrair metadados dos aplicativos.' });
    }
  });

  app.get('/api/devices/:serial/apps/:packageName/icon', (req, res) => {
    const { serial, packageName } = req.params;
    const userId = isValidUserId(req.query.userId ?? 0);
    if (!isValidDeviceSerial(serial) || !isValidPackageName(packageName) || userId === null) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const cached = metadataCache.getCachedIcon(serial, userId, packageName);
    if (!cached) {
      res.status(404).json({ error: 'Ícone não disponível em cache.' });
      return;
    }
    res.setHeader('Content-Type', cached.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(fs.readFileSync(cached.filePath));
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

  app.post('/api/devices/:serial/apps/:packageName/launch', async (req, res) => {
    const { serial, packageName } = req.params;
    const userId = isValidUserId((req.body as { userId?: number }).userId ?? 0);
    if (!isValidDeviceSerial(serial) || !isValidPackageName(packageName) || userId === null) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const result = await adb.launchApp(serial, packageName, userId);
    const ok = result.exitCode === 0 && !result.stdout.toLowerCase().includes('no activities found');
    res.status(ok ? 200 : 400).json({ ok, output: result.stdout || result.stderr });
  });

  app.post('/api/devices/:serial/apps/:packageName/open-settings', async (req, res) => {
    const { serial, packageName } = req.params;
    const userId = isValidUserId((req.body as { userId?: number }).userId ?? 0);
    if (!isValidDeviceSerial(serial) || !isValidPackageName(packageName) || userId === null) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const result = await adb.openAppSettings(serial, packageName, userId);
    const ok = result.exitCode === 0;
    res.status(ok ? 200 : 400).json({ ok, output: result.stdout || result.stderr });
  });

  app.get('/api/apps/exported', (_req, res) => {
    const exported = adb.listExportedApks(store.getSettings().defaultExportDir);
    res.json({ exported });
  });

  app.post('/api/devices/:serial/apps/reinstall-exported', (req, res) => {
    const { serial } = req.params;
    const body = (req.body || {}) as { packages?: string[]; userId?: number; downgrade?: boolean };
    const userId = isValidUserId(body.userId ?? 0);
    const downgrade = Boolean(body.downgrade);
    const packages = Array.isArray(body.packages) ? body.packages.filter((p) => isValidPackageName(p)) : [];

    if (!isValidDeviceSerial(serial) || userId === null || packages.length === 0) {
      res.status(400).json({ error: 'Dispositivo, usuário ou lista de pacotes exportados inválida.' });
      return;
    }

    const apksBaseDir = path.resolve(store.getSettings().defaultExportDir, 'apks');
    const stagedRoot = path.join(store.getDataDirectory(), 'staged-apks');
    const batchDir = path.join(stagedRoot, `reinstall-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
    fs.mkdirSync(batchDir, { recursive: true });

    const stagedItems: Array<{ target: string; params: Record<string, unknown> }> = [];
    try {
      for (const pkg of packages) {
        const pkgDir = resolveContainedPath(apksBaseDir, pkg);
        if (!pkgDir || !fs.existsSync(pkgDir)) continue;
        const apkFiles = fs
          .readdirSync(pkgDir, { withFileTypes: true })
          .filter((f) => f.isFile() && f.name.toLowerCase().endsWith('.apk'))
          .map((f) => f.name)
          .sort((a, b) => (a === 'base.apk' ? -1 : b === 'base.apk' ? 1 : a.localeCompare(b)));
        if (apkFiles.length === 0) continue;

        const pkgStageDir = path.join(batchDir, pkg);
        fs.mkdirSync(pkgStageDir, { recursive: true });
        const stagedPaths: string[] = [];
        for (const apkName of apkFiles) {
          const srcFile = resolveContainedPath(pkgDir, apkName);
          const dstFile = resolveContainedPath(pkgStageDir, apkName);
          if (!srcFile || !dstFile) continue;
          fs.copyFileSync(srcFile, dstFile);
          stagedPaths.push(dstFile);
        }
        if (stagedPaths.length > 0) {
          stagedItems.push({
            target: pkg,
            params: {
              localPath: stagedPaths[0],
              localPaths: stagedPaths,
              downgrade,
            },
          });
        }
      }

      if (stagedItems.length === 0) {
        fs.rmSync(batchDir, { recursive: true, force: true });
        res.status(404).json({ error: 'Nenhum APK exportado encontrado localmente para os pacotes informados.' });
        return;
      }

      const job = opQueue.enqueue({
        title: `Reinstalar APK(s) exportado(s) (${stagedItems.length})`,
        type: 'app_install',
        deviceSerial: serial,
        userId,
        destructive: false,
        items: stagedItems,
      });
      res.json({ job });
    } catch (err) {
      fs.rmSync(batchDir, { recursive: true, force: true });
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao preparar reinstalação de APKs exportados.' });
    }
  });

  app.post('/api/devices/:serial/apps/install', upload.single('apk'), async (req, res) => {
    const { serial } = req.params;
    const apkPath = req.file?.path;
    const originalName = req.file?.originalname || '';
    const userId = isValidUserId((req.body as { userId?: string }).userId ?? 0);
    const downgrade = (req.body as { downgrade?: string }).downgrade === 'true';

    try {
      if (!isValidDeviceSerial(serial) || !apkPath || userId === null || !originalName.toLowerCase().endsWith('.apk')) {
        res.status(400).json({ error: 'Arquivo .apk, usuário ou dispositivo inválido.' });
        return;
      }
      const args = ['install', '-r', '--user', String(userId)];
      if (downgrade) args.push('-d');
      args.push(apkPath);
      const result = await adb.runDeviceAdb(serial, args, 120000);
      const ok = result.exitCode === 0 && result.stdout.includes('Success');
      res.status(ok ? 200 : 400).json({
        ok,
        output: ok ? result.stdout : formatApkInstallError(result.stdout || result.stderr),
      });
    } finally {
      if (apkPath) fs.rmSync(apkPath, { force: true });
    }
  });

  app.post('/api/devices/:serial/apps/install-independent', upload.array('apks', 24), async (req, res) => {
    const { serial } = req.params;
    const files = Array.isArray(req.files) ? req.files : [];
    const userId = isValidUserId((req.body as { userId?: string }).userId ?? 0);
    const downgrade = (req.body as { downgrade?: string }).downgrade === 'true';

    const cleanupUploaded = () => {
      for (const f of files) {
        fs.rmSync(f.path, { force: true });
      }
    };

    if (!isValidDeviceSerial(serial) || files.length === 0 || userId === null) {
      cleanupUploaded();
      res.status(400).json({ error: 'Envie ao menos um arquivo .apk válido e dispositivo autorizado.' });
      return;
    }

    const nonApk = files.find((f) => !f.originalname.toLowerCase().endsWith('.apk'));
    if (nonApk) {
      cleanupUploaded();
      res.status(400).json({ error: `Arquivo inválido (${nonApk.originalname}). Selecione apenas arquivos .apk.` });
      return;
    }

    const stagedRoot = path.join(store.getDataDirectory(), 'staged-apks');
    const batchDir = path.join(stagedRoot, `batch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
    fs.mkdirSync(batchDir, { recursive: true });

    const stagedItems: Array<{ target: string; params: Record<string, unknown> }> = [];
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const safeName = `${i}-${path.basename(f.originalname).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
        const destPath = resolveContainedPath(batchDir, safeName);
        if (!destPath) {
          throw new Error(`Nome de arquivo inseguro: ${f.originalname}`);
        }
        fs.copyFileSync(f.path, destPath);
        fs.rmSync(f.path, { force: true });
        stagedItems.push({
          target: f.originalname,
          params: {
            localPath: destPath,
            originalName: f.originalname,
            downgrade,
          },
        });
      }

      const job = opQueue.enqueue({
        title: `Instalar APKs independentes (${stagedItems.length} arquivo${stagedItems.length > 1 ? 's' : ''})`,
        type: 'app_install',
        deviceSerial: serial,
        userId,
        destructive: false,
        items: stagedItems,
      });

      res.json({ job });
    } catch (err) {
      cleanupUploaded();
      fs.rmSync(batchDir, { recursive: true, force: true });
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao preparar fila de instalação de APKs.' });
    }
  });

  app.post('/api/devices/:serial/apps/install-multiple', upload.array('apks', 24), async (req, res) => {
    const { serial } = req.params;
    const files = Array.isArray(req.files) ? req.files : [];
    const userId = isValidUserId((req.body as { userId?: string }).userId ?? 0);
    const downgrade = (req.body as { downgrade?: string }).downgrade === 'true';

    try {
      if (!isValidDeviceSerial(serial) || files.length === 0 || userId === null) {
        res.status(400).json({ error: 'Envie ao menos um arquivo APK válido (Base + Splits) e dispositivo válido.' });
        return;
      }
      const analysis = analyzeSplitApkSelection(files.map((f) => f.originalname));
      if (!analysis.valid || !analysis.baseApk) {
        res.status(400).json({ error: analysis.reason || 'Conjunto de Split APKs inválido para install-multiple.' });
        return;
      }

      const remaining = [...files];
      const takeByName = (name: string) => {
        const idx = remaining.findIndex((f) => f.originalname === name);
        if (idx >= 0) return remaining.splice(idx, 1)[0];
        return null;
      };

      const orderedFiles = [];
      const baseFile = takeByName(analysis.baseApk);
      if (baseFile) orderedFiles.push(baseFile);
      for (const splitName of analysis.splitApks) {
        const sf = takeByName(splitName);
        if (sf) orderedFiles.push(sf);
      }

      const args = ['install-multiple', '-r', '--user', String(userId)];
      if (downgrade) args.push('-d');
      for (const f of orderedFiles) {
        args.push(f.path);
      }
      const result = await adb.runDeviceAdb(serial, args, 180000);
      const ok = result.exitCode === 0 && result.stdout.includes('Success');
      res.status(ok ? 200 : 400).json({
        ok,
        baseApk: analysis.baseApk,
        splitCount: analysis.splitApks.length,
        output: ok ? result.stdout : formatApkInstallError(result.stdout || result.stderr),
      });
    } finally {
      for (const f of files) {
        fs.rmSync(f.path, { force: true });
      }
    }
  });

  // Permissions & AppOps
  app.get('/api/devices/:serial/apps/:packageName/permissions', async (req, res) => {
    const { serial, packageName } = req.params;
    if (!isValidDeviceSerial(serial) || !isValidPackageName(packageName)) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const permissions = await adb.getAppPermissions(serial, packageName);
    res.json({ permissions });
  });

  app.get('/api/devices/:serial/apps/:packageName/appops', async (req, res) => {
    const { serial, packageName } = req.params;
    const userId = isValidUserId(req.query.userId ?? 0);
    if (!isValidDeviceSerial(serial) || !isValidPackageName(packageName) || userId === null) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const appops = await adb.getAppOps(serial, packageName, userId);
    res.json({ appops });
  });

  app.post('/api/devices/:serial/apps/:packageName/appops', async (req, res) => {
    const { serial, packageName } = req.params;
    const { op, mode, userId: rawUid } = req.body as {
      op?: string;
      mode?: 'allow' | 'ignore' | 'deny' | 'default' | 'foreground';
      userId?: number;
    };
    const userId = isValidUserId(rawUid ?? 0);
    if (!isValidDeviceSerial(serial) || !isValidPackageName(packageName) || userId === null || !op || !mode) {
      res.status(400).json({ error: 'Parâmetros inválidos para AppOps.' });
      return;
    }
    const result = await adb.setAppOp(serial, packageName, op, mode, userId);
    res.status(result.exitCode === 0 ? 200 : 400).json({
      ok: result.exitCode === 0,
      output: result.stdout || result.stderr,
    });
  });

  // Users & Profiles
  app.get('/api/devices/:serial/users', async (req, res) => {
    const { serial } = req.params;
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    const [users, currentUserId, maxUsers] = await Promise.all([
      adb.listUsers(serial),
      adb.getCurrentUser(serial),
      adb.getMaxUsers(serial),
    ]);
    res.json({ users, currentUserId, maxUsers });
  });

  app.get('/api/devices/:serial/users/limits', async (req, res) => {
    const { serial } = req.params;
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    const [currentUserId, maxUsers] = await Promise.all([
      adb.getCurrentUser(serial),
      adb.getMaxUsers(serial),
    ]);
    res.json({ currentUserId, maxUsers });
  });

  app.post('/api/devices/:serial/users', async (req, res) => {
    const { serial } = req.params;
    const { name, type } = req.body as {
      name?: string;
      type?: 'secondary' | 'managed' | 'restricted' | 'private';
    };
    if (!isValidDeviceSerial(serial) || !isSafeUserName(name || '')) {
      res.status(400).json({ error: 'Serial ou nome de usuário inválido (use apenas letras, números, espaços, ponto, _ ou -).' });
      return;
    }
    const allowedTypes = new Set(['secondary', 'managed', 'restricted', 'private']);
    const safeType = type && allowedTypes.has(type) ? type : 'secondary';
    const result = await adb.createUser(serial, name || '', safeType);
    const ok = result.exitCode === 0 && (result.stdout.includes('Success') || !result.stderr);
    res.status(ok ? 200 : 400).json({ ok, output: result.stdout || result.stderr });
  });

  app.post('/api/devices/:serial/users/:userId/switch', async (req, res) => {
    const { serial } = req.params;
    const userId = isValidUserId(req.params.userId);
    if (!isValidDeviceSerial(serial) || userId === null) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const result = await adb.switchUser(serial, userId);
    res.status(result.exitCode === 0 ? 200 : 400).json({
      ok: result.exitCode === 0,
      output: result.stdout || result.stderr,
    });
  });

  app.post('/api/devices/:serial/users/:userId/start', async (req, res) => {
    const { serial } = req.params;
    const userId = isValidUserId(req.params.userId);
    if (!isValidDeviceSerial(serial) || userId === null) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const result = await adb.startUser(serial, userId);
    res.status(result.exitCode === 0 ? 200 : 400).json({
      ok: result.exitCode === 0,
      output: result.stdout || result.stderr,
    });
  });

  app.post('/api/devices/:serial/users/:userId/stop', async (req, res) => {
    const { serial } = req.params;
    const userId = isValidUserId(req.params.userId);
    if (!isValidDeviceSerial(serial) || userId === null || userId === 0) {
      res.status(400).json({ error: 'Parâmetros inválidos (usuário principal 0 não pode ser parado).' });
      return;
    }
    const result = await adb.stopUser(serial, userId);
    res.status(result.exitCode === 0 ? 200 : 400).json({
      ok: result.exitCode === 0,
      output: result.stdout || result.stderr,
    });
  });

  app.delete('/api/devices/:serial/users/:userId', async (req, res) => {
    const { serial } = req.params;
    const userId = isValidUserId(req.params.userId);
    if (!isValidDeviceSerial(serial) || userId === null || userId === 0) {
      res.status(400).json({ error: 'Usuário inválido ou protegido (ID 0).' });
      return;
    }
    const result = await adb.removeUser(serial, userId);
    res.status(result.exitCode === 0 ? 200 : 400).json({
      ok: result.exitCode === 0,
      output: result.stdout || result.stderr,
    });
  });

  // Cleaner & Storage
  app.get('/api/devices/:serial/cleaner/scan', async (req, res) => {
    const { serial } = req.params;
    const userId = isValidUserId(req.query.userId ?? 0);
    if (!isValidDeviceSerial(serial) || userId === null) {
      res.status(400).json({ error: 'Serial ou usuário inválido.' });
      return;
    }
    const categories = await adb.scanCleanableItems(serial, userId);
    res.json({ categories });
  });

  app.get('/api/devices/:serial/storage/analyze', async (req, res) => {
    const { serial } = req.params;
    const basePath = String(req.query.path || '/sdcard');
    const userId = isValidUserId(req.query.userId ?? 0);
    const minLargeMb = Math.min(4096, Math.max(1, Number(req.query.minLargeMb || 25) || 25));
    const minAgeDays = Math.min(3650, Math.max(1, Number(req.query.minAgeDays || 90) || 90));
    if (!isValidDeviceSerial(serial) || userId === null || !isSafeAndroidPath(basePath, userId)) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const analysis = await adb.analyzeStorage(serial, basePath, minLargeMb, userId, minAgeDays);
    res.json({ analysis });
  });

  // Files (Bidirectional PC <-> Android + Volumes + Checksum + Preview + Copy)
  app.get('/api/devices/:serial/files/volumes', async (req, res) => {
    const { serial } = req.params;
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    const volumes = await adb.getStorageVolumes(serial);
    res.json({ volumes });
  });

  app.get('/api/devices/:serial/files', async (req, res) => {
    const { serial } = req.params;
    const dir = String(req.query.path || '/sdcard');
    const userId = isValidUserId(req.query.userId ?? 0);
    if (!isValidDeviceSerial(serial) || userId === null || !isSafeAndroidPath(dir, userId)) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    try {
      const entries = await adb.listFiles(serial, dir, userId);
      res.json({ path: dir, entries });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao listar arquivos.' });
    }
  });

  app.get('/api/devices/:serial/files/exists', async (req, res) => {
    const { serial } = req.params;
    const remotePath = String(req.query.path || '');
    const userId = isValidUserId(req.query.userId ?? 0);
    if (!isValidDeviceSerial(serial) || userId === null || !isSafeAndroidPath(remotePath, userId)) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const exists = await adb.existsAndroidPath(serial, remotePath, userId);
    res.json({ path: remotePath, exists });
  });

  app.post('/api/devices/:serial/files/mkdir', async (req, res) => {
    const { serial } = req.params;
    const { dirPath, userId: rawUid } = req.body as { dirPath?: string; userId?: number };
    const userId = isValidUserId(rawUid ?? 0);
    if (!isValidDeviceSerial(serial) || userId === null || !isSafeAndroidPath(dirPath || '', userId)) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const result = await adb.mkdirAndroid(serial, dirPath || '', userId);
    res.status(result.exitCode === 0 ? 200 : 400).json({ ok: result.exitCode === 0, output: result.stderr || result.stdout });
  });

  app.post('/api/devices/:serial/files/rename', async (req, res) => {
    const { serial } = req.params;
    const { oldPath, newPath, overwrite, userId: rawUid } = req.body as {
      oldPath?: string;
      newPath?: string;
      overwrite?: boolean;
      userId?: number;
    };
    const userId = isValidUserId(rawUid ?? 0);
    if (
      !isValidDeviceSerial(serial) ||
      userId === null ||
      !isSafeAndroidPath(oldPath || '', userId) ||
      !isSafeAndroidPath(newPath || '', userId)
    ) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const result = await adb.renameAndroid(serial, oldPath || '', newPath || '', {
      overwrite: Boolean(overwrite),
      userId,
    });
    res.status(result.exitCode === 0 ? 200 : 400).json({ ok: result.exitCode === 0, output: result.stderr || result.stdout });
  });

  app.post('/api/devices/:serial/files/copy', async (req, res) => {
    const { serial } = req.params;
    const { srcPath, destPath, overwrite, userId: rawUid } = req.body as {
      srcPath?: string;
      destPath?: string;
      overwrite?: boolean;
      userId?: number;
    };
    const userId = isValidUserId(rawUid ?? 0);
    if (
      !isValidDeviceSerial(serial) ||
      userId === null ||
      !isSafeAndroidPath(srcPath || '', userId) ||
      !isSafeAndroidPath(destPath || '', userId)
    ) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const result = await adb.copyAndroid(serial, srcPath || '', destPath || '', {
      overwrite: Boolean(overwrite),
      userId,
    });
    res.status(result.exitCode === 0 ? 200 : 400).json({ ok: result.exitCode === 0, output: result.stderr || result.stdout });
  });

  app.get('/api/devices/:serial/files/checksum', async (req, res) => {
    const { serial } = req.params;
    const remotePath = String(req.query.path || '');
    const userId = isValidUserId(req.query.userId ?? 0);
    if (!isValidDeviceSerial(serial) || userId === null || !isSafeAndroidPath(remotePath, userId)) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const checksums = await adb.getFileChecksum(serial, remotePath, userId);
    res.json({ path: remotePath, ...checksums });
  });

  app.get('/api/devices/:serial/files/preview', async (req, res) => {
    const { serial } = req.params;
    const remotePath = String(req.query.path || '');
    const userId = isValidUserId(req.query.userId ?? 0);
    if (!isValidDeviceSerial(serial) || userId === null || !isSafeAndroidPath(remotePath, userId)) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    try {
      const preview = await adb.previewTextFile(serial, remotePath, 65536, userId);
      res.json({ path: remotePath, ...preview });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Não foi possível visualizar o arquivo.' });
    }
  });

  app.post('/api/devices/:serial/files/upload', upload.single('file'), async (req, res) => {
    const { serial } = req.params;
    const uploadedPath = req.file?.path;
    const destDir = String((req.body as { destDir?: string }).destDir || '/sdcard/Download');
    const overwrite = String((req.body as { overwrite?: string }).overwrite || '') === 'true';
    const userId = isValidUserId((req.body as { userId?: string }).userId ?? 0);
    try {
      if (!isValidDeviceSerial(serial) || userId === null || !req.file || !uploadedPath || !isSafeAndroidPath(destDir, userId)) {
        res.status(400).json({ error: 'Arquivo ou caminho de destino inválido.' });
        return;
      }
      const safeName = path.basename(req.file.originalname).replace(/[/\\]/g, '_');
      const androidTarget = path.posix.join(destDir, safeName);
      if (!isSafeAndroidPath(androidTarget, userId)) {
        res.status(400).json({ error: 'Nome de arquivo de destino inseguro.' });
        return;
      }
      const result = await adb.pushFile(serial, uploadedPath, androidTarget, { overwrite, userId });
      res.status(result.exitCode === 0 ? 200 : 400).json({
        ok: result.exitCode === 0,
        target: androidTarget,
        output: result.stdout || result.stderr,
      });
    } finally {
      if (uploadedPath) fs.rmSync(uploadedPath, { force: true });
    }
  });

  app.get('/api/devices/:serial/files/download', async (req, res) => {
    const { serial } = req.params;
    const remotePath = String(req.query.path || '');
    const userId = isValidUserId(req.query.userId ?? 0);
    if (!isValidDeviceSerial(serial) || userId === null || !isSafeAndroidPath(remotePath, userId)) {
      res.status(400).json({ error: 'Caminho inválido.' });
      return;
    }
    const baseName = path.posix.basename(remotePath).replace(/[^a-zA-Z0-9._-]/g, '_');
    const tmpDest = path.join(uploadDir, `pull-${Date.now()}-${baseName}`);
    const result = await adb.pullFile(serial, remotePath, tmpDest, userId);
    if (result.exitCode !== 0 || !fs.existsSync(tmpDest)) {
      res.status(400).json({ error: result.stderr || 'Falha ao transferir arquivo do dispositivo.' });
      return;
    }
    res.download(tmpDest, path.posix.basename(remotePath), () => {
      fs.rmSync(tmpDest, { force: true });
    });
  });

  // Processes, Services & Top Activity
  app.get('/api/devices/:serial/processes', async (req, res) => {
    const { serial } = req.params;
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    const processes = await adb.listProcesses(serial);
    res.json({ processes });
  });

  app.get('/api/devices/:serial/processes/services', async (req, res) => {
    const { serial } = req.params;
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    const services = await adb.listRunningServices(serial);
    res.json({ services });
  });

  app.get('/api/devices/:serial/processes/top-activity', async (req, res) => {
    const { serial } = req.params;
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    const topActivity = await adb.getTopActivity(serial);
    res.json({ topActivity });
  });

  // Advanced Settings & Diagnostics & Bugreport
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

  app.post('/api/devices/:serial/bugreport', async (req, res) => {
    const { serial } = req.params;
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    const tmpDir = fs.mkdtempSync(path.join(uploadDir, 'bugreport-'));
    const targetZip = path.join(tmpDir, `bugreport-${serial.replace(/[^a-zA-Z0-9._-]/g, '_')}-${Date.now()}.zip`);
    try {
      const result = await adb.generateBugreport(serial, targetZip);
      if (result.exitCode !== 0 || !fs.existsSync(targetZip)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        res.status(400).json({ error: result.stderr || result.stdout || 'Falha ao gerar bugreport no dispositivo.' });
        return;
      }
      res.download(targetZip, path.basename(targetZip), () => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      });
    } catch (err) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao gerar bugreport.' });
    }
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

  app.post('/api/devices/:serial/power/keyevent', async (req, res) => {
    const { serial } = req.params;
    const action = String((req.body as { action?: string })?.action || 'power');
    if (!isValidDeviceSerial(serial) || !['power', 'wakeup', 'sleep'].includes(action)) {
      res.status(400).json({ error: 'Parâmetros de energia inválidos.' });
      return;
    }
    const result = await adb.sendPowerKeyEvent(serial, action as 'power' | 'wakeup' | 'sleep');
    res.status(result.exitCode === 0 ? 200 : 400).json({
      ok: result.exitCode === 0,
      output: result.stdout || result.stderr,
    });
  });

  // Scrcpy
  app.get('/api/scrcpy/capabilities', async (_req, res) => {
    const capabilities = await scrcpy.detectCapabilities();
    res.json({ capabilities });
  });

  app.get('/api/scrcpy/sessions', (_req, res) => {
    res.json({ sessions: scrcpy.getSessions() });
  });

  app.post('/api/scrcpy/start', async (req, res) => {
    try {
      const settings = store.getSettings();
      const session = await scrcpy.startSession(req.body, path.join(settings.defaultExportDir, 'gravacoes'));
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao iniciar scrcpy.' });
    }
  });

  app.post('/api/scrcpy/stop', (req, res) => {
    const { serial } = req.body as { serial?: string };
    const stopped = serial && isValidDeviceSerial(serial) ? scrcpy.stopSession(serial) : false;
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
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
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
    if (serial && !isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial de dispositivo inválido.' });
      return;
    }
    const start = Date.now();
    let args = parsed.args;
    const globalSubcommands = new Set([
      'devices',
      'connect',
      'disconnect',
      'pair',
      'version',
      'start-server',
      'kill-server',
      'help',
    ]);
    if (serial && !args.includes('-s') && !globalSubcommands.has(args[0])) {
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

  // Operation Queue, Pause/Resume, Retry & History
  app.get('/api/operations', (_req, res) => {
    res.json({
      active: opQueue.getActiveAndPending(),
      history: store.getOperationHistory(),
      queueState: opQueue.getQueueState(),
    });
  });

  app.get('/api/operations/state', (_req, res) => {
    res.json(opQueue.getQueueState());
  });

  app.post('/api/operations/pause', (_req, res) => {
    res.json(opQueue.pause());
  });

  app.post('/api/operations/resume', (_req, res) => {
    res.json(opQueue.resume());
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

    const uid = isValidUserId(body.userId ?? 0);
    if (
      !body.type ||
      !VALID_OP_TYPES.has(body.type) ||
      !body.deviceSerial ||
      !isValidDeviceSerial(body.deviceSerial) ||
      uid === null ||
      !Array.isArray(body.items) ||
      body.items.length === 0 ||
      body.items.length > 5000
    ) {
      res.status(400).json({ error: 'Requisição de operação inválida ou lista de alvos vazia.' });
      return;
    }

    const sanitizedItems = body.items.filter((i) => i && typeof i.target === 'string' && i.target.trim().length > 0);
    if (sanitizedItems.length === 0) {
      res.status(400).json({ error: 'Nenhum alvo válido informado.' });
      return;
    }

    const job = opQueue.enqueue({
      title: String(body.title || body.type).slice(0, 120),
      type: body.type,
      deviceSerial: body.deviceSerial,
      userId: uid,
      destructive: body.destructive,
      items: sanitizedItems,
    });
    res.json({ job });
  });

  app.post('/api/operations/:id/cancel', (req, res) => {
    const result = opQueue.cancelJob(req.params.id);
    res.json(result);
  });

  app.post('/api/operations/:id/retry', (req, res) => {
    try {
      const body = (req.body || {}) as {
        onlyFailed?: boolean;
        itemIds?: string[];
        includeUnknownResult?: boolean;
      };
      const job = opQueue.retryJob(req.params.id, {
        onlyFailed: body.onlyFailed,
        itemIds: Array.isArray(body.itemIds) ? body.itemIds : undefined,
        includeUnknownResult: Boolean(body.includeUnknownResult),
      });
      res.json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Não foi possível reexecutar.' });
    }
  });

  app.post('/api/operations/:id/revert', async (req, res) => {
    try {
      const revertJob = await opQueue.revertJob(req.params.id);
      res.json({ job: revertJob });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Não foi possível reverter.' });
    }
  });

  // Backups & Restore
  app.get('/api/backups', (_req, res) => {
    const backups = adb.listLocalBackups(store.getSettings().defaultExportDir);
    res.json({ backups });
  });

  app.get('/api/backups/:id/download', (req, res) => {
    const id = req.params.id;
    if (!isSafeBackupId(id)) {
      res.status(400).json({ error: 'Identificador de backup inválido.' });
      return;
    }
    const backupsDir = getBackupsDir(store);
    const targetPath = resolveContainedPath(backupsDir, id);
    if (!targetPath || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Backup não encontrado.' });
      return;
    }
    const stat = fs.statSync(targetPath);
    if (stat.isDirectory()) {
      res.status(400).json({ error: 'Backups em diretório local são acessados diretamente na pasta de exportação.' });
      return;
    }
    res.download(targetPath, path.basename(targetPath));
  });

  app.delete('/api/backups/:id', (req, res) => {
    const id = req.params.id;
    if (!isSafeBackupId(id)) {
      res.status(400).json({ error: 'Identificador de backup inválido.' });
      return;
    }
    const backupsDir = getBackupsDir(store);
    const targetPath = resolveContainedPath(backupsDir, id);
    if (!targetPath || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Backup não encontrado.' });
      return;
    }
    fs.rmSync(targetPath, { recursive: true, force: true });
    const manifestPath = resolveContainedPath(path.join(backupsDir, '.manifests'), `${id}.json`);
    if (manifestPath && fs.existsSync(manifestPath)) {
      fs.rmSync(manifestPath, { force: true });
    }
    res.json({ deleted: true });
  });

  app.post('/api/devices/:serial/backup/adb', async (req, res) => {
    const { serial } = req.params;
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    const body = req.body as {
      includeApk?: boolean;
      sharedStorage?: boolean;
      allApps?: boolean;
      packages?: string[];
      label?: string;
    };
    const safePackages = Array.isArray(body.packages) ? body.packages.filter((p) => isValidPackageName(p)) : [];
    const safeLabel = (body.label || serial).replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileName = `adb-backup-${safeLabel}-${Date.now()}.ab`;
    const destFile = resolveContainedPath(getBackupsDir(store), fileName);
    if (!destFile) {
      res.status(400).json({ error: 'Caminho de destino inválido.' });
      return;
    }
    const execResult = await adb.runAdbBackup(serial, destFile, {
      apk: Boolean(body.includeApk),
      shared: Boolean(body.sharedStorage),
      all: body.allApps !== false && safePackages.length === 0,
      packages: safePackages,
    });
    const sizeBytes = fs.existsSync(destFile) ? fs.statSync(destFile).size : 0;
    const output = [execResult.stdout, execResult.stderr].filter(Boolean).join('\n').trim();
    if (execResult.exitCode !== 0 || sizeBytes <= 64) {
      if (sizeBytes <= 64 && fs.existsSync(destFile)) {
        fs.rmSync(destFile, { force: true });
      }
      res.status(400).json({
        ok: false,
        filePath: destFile,
        sizeBytes: 0,
        error:
          output ||
          'Backup .ab vazio ou cancelado. No Android 12+, muitos aplicativos restringem adb backup (allowBackup=false) ou exigem confirmação manual na tela.',
        output,
      });
      return;
    }
    const sha256 = adb.computeFileSha256(destFile);
    adb.writeBackupManifest(store.getSettings().defaultExportDir, fileName, {
      deviceSerial: serial,
      sha256,
      notes: `includeApk=${Boolean(body.includeApk)} sharedStorage=${Boolean(body.sharedStorage)}`,
    });
    res.json({ ok: true, filePath: destFile, sizeBytes, sha256, output });
  });

  app.post('/api/devices/:serial/backup/restore-ab', upload.single('backup'), async (req, res) => {
    const { serial } = req.params;
    const uploadedPath = req.file?.path;
    const bodyId = (req.body as { id?: string })?.id;

    try {
      if (!isValidDeviceSerial(serial)) {
        res.status(400).json({ error: 'Serial inválido.' });
        return;
      }
      let targetAbPath: string | null = null;
      if (uploadedPath) {
        targetAbPath = uploadedPath;
      } else if (bodyId && isSafeBackupId(bodyId)) {
        targetAbPath = resolveContainedPath(getBackupsDir(store), bodyId);
      }

      if (!targetAbPath || !fs.existsSync(targetAbPath)) {
        res.status(400).json({ error: 'Arquivo de backup .ab não encontrado ou inválido.' });
        return;
      }

      const execResult = await adb.runAdbRestore(serial, targetAbPath);
      const ok = execResult.exitCode === 0;
      const output = execResult.stdout || execResult.stderr;
      res.status(ok ? 200 : 400).json({
        ok,
        output,
        ...(ok ? {} : { error: output || 'Falha ao restaurar arquivo .ab no dispositivo.' }),
      });
    } finally {
      if (uploadedPath) fs.rmSync(uploadedPath, { force: true });
    }
  });

  app.post('/api/devices/:serial/backup/snapshot', async (req, res) => {
    const { serial } = req.params;
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    const body = req.body as { dirs?: string[] };
    const requestedDirs = Array.isArray(body.dirs) && body.dirs.length > 0
      ? body.dirs.filter((d) => isSafeAndroidPath(d))
      : ['/sdcard/DCIM', '/sdcard/Download', '/sdcard/Documents', '/sdcard/Pictures'];

    if (requestedDirs.length === 0) {
      res.status(400).json({ error: 'Nenhum diretório válido informado para snapshot.' });
      return;
    }

    const safeSerial = serial.replace(/[^a-zA-Z0-9._-]/g, '_');
    const dirName = `snapshot-${safeSerial}-${Date.now()}`;
    const destDir = resolveContainedPath(getBackupsDir(store), dirName);
    if (!destDir) {
      res.status(400).json({ error: 'Destino inválido.' });
      return;
    }
    const snap = await adb.pullDirectorySnapshot(serial, requestedDirs, destDir);
    const pulled = snap.copiedDirs;
    const failed = snap.errors;
    adb.writeBackupManifest(store.getSettings().defaultExportDir, dirName, {
      deviceSerial: serial,
      notes: `Pastas: ${pulled.join(', ') || 'nenhuma'}`,
    });
    res.json({ ok: pulled.length > 0 || failed.length === 0, destDir, pulled, failed });
  });

  app.post('/api/devices/:serial/backup/apk-bundle', async (req, res) => {
    const { serial } = req.params;
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    const body = req.body as { packages?: string[]; userId?: number };
    const uid = isValidUserId(body.userId ?? 0) ?? 0;
    let packages = Array.isArray(body.packages) ? body.packages.filter((p) => isValidPackageName(p)) : [];

    if (packages.length === 0) {
      const apps = await adb.listApps(serial, uid);
      packages = apps.filter((a) => !a.isSystem).map((a) => a.packageName);
    }
    if (packages.length === 0) {
      res.status(400).json({ error: 'Nenhum pacote selecionado ou aplicativo de usuário encontrado.' });
      return;
    }

    const job = opQueue.enqueue({
      title: `Backup APK Bundle (${packages.length} apps)`,
      type: 'app_export_apk',
      deviceSerial: serial,
      userId: uid,
      items: packages.map((p) => ({ target: p })),
    });
    res.json({ job });
  });

  app.post('/api/devices/:serial/backup/settings-export', async (req, res) => {
    const { serial } = req.params;
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    const safeSerial = serial.replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileName = `settings-${safeSerial}-${Date.now()}.json`;
    const destFile = resolveContainedPath(getBackupsDir(store), fileName);
    if (!destFile) {
      res.status(400).json({ error: 'Destino inválido.' });
      return;
    }
    const settingsSnapshot = await adb.exportSettingsSnapshot(serial);
    const payload = {
      generatedAt: new Date().toISOString(),
      serial,
      settings: settingsSnapshot,
    };
    fs.mkdirSync(path.dirname(destFile), { recursive: true });
    fs.writeFileSync(destFile, JSON.stringify(payload, null, 2), 'utf-8');
    const sha256 = adb.computeFileSha256(destFile);
    adb.writeBackupManifest(store.getSettings().defaultExportDir, fileName, {
      deviceSerial: serial,
      sha256,
      notes: 'Snapshot system/secure/global',
    });
    res.json({ ok: true, fileName: path.basename(destFile), filePath: destFile, sha256, snapshot: payload });
  });

  app.get('/api/backups/:id/settings-content', (req, res) => {
    const { id } = req.params;
    if (!isSafeBackupId(id) || !id.endsWith('.json')) {
      res.status(400).json({ error: 'Snapshot JSON inválido.' });
      return;
    }
    const targetPath = resolveContainedPath(getBackupsDir(store), id);
    if (!targetPath || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Snapshot não encontrado.' });
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(targetPath, 'utf-8')) as {
        generatedAt?: string;
        serial?: string;
        settings?: Record<string, Record<string, string>>;
      };
      res.json({ id, ...parsed });
    } catch {
      res.status(400).json({ error: 'Não foi possível ler o snapshot JSON.' });
    }
  });

  app.post('/api/devices/:serial/backup/settings-restore', async (req, res) => {
    const { serial } = req.params;
    if (!isValidDeviceSerial(serial)) {
      res.status(400).json({ error: 'Serial inválido.' });
      return;
    }
    const body = req.body as {
      id?: string;
      settings?: {
        system?: Record<string, string>;
        secure?: Record<string, string>;
        global?: Record<string, string>;
      };
    };

    let snapshot = body.settings;
    if (!snapshot && body.id && isSafeBackupId(body.id)) {
      const targetPath = resolveContainedPath(getBackupsDir(store), body.id);
      if (!targetPath || !fs.existsSync(targetPath)) {
        res.status(404).json({ error: 'Arquivo de snapshot de configurações não encontrado.' });
        return;
      }
      const parsed = JSON.parse(fs.readFileSync(targetPath, 'utf-8')) as {
        settings?: typeof snapshot;
      };
      snapshot = parsed.settings;
    }

    if (!snapshot || typeof snapshot !== 'object') {
      res.status(400).json({ error: 'Snapshot de configurações inválido.' });
      return;
    }

    const result = await adb.restoreSettingsSnapshot(serial, snapshot);
    res.json({ ok: result.applied > 0, ...result });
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

  // Centralized error handler (including Multer file size / form errors)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      res.status(400).json({ error: `Erro no upload: ${err.message}` });
      return;
    }
    const msg = err instanceof Error ? err.message : 'Erro interno do servidor.';
    res.status(500).json({ error: msg });
  });

  return app;
}
