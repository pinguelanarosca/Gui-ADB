import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AppMetadataBatchItem, InstalledApp } from '../types';
import { extractApkMetadataFromFile } from './apkMetadata';
import { parsePackageListLines } from './parsers';
import { AdbRunner } from './runner';
import { isValidDeviceSerial, isValidPackageName } from './safety';

interface CachedAppMetadataRecord {
  serial: string;
  userId: number;
  packageName: string;
  apkPath: string;
  appName: string | null;
  iconFile: string | null;
  iconMime: 'image/png' | 'image/webp' | 'image/jpeg' | null;
  status: 'ready' | 'unavailable';
  versionHash: string;
  updatedAt: string;
}

interface CacheIndexFile {
  version: number;
  entries: Record<string, CachedAppMetadataRecord>;
}

export interface AppMetadataCacheOptions {
  cacheDir?: string;
  maxConcurrency?: number;
  unavailableTtlMs?: number;
  extractFromApk?: typeof extractApkMetadataFromFile;
}

const ALLOWED_ICON_MIMES = new Set(['image/png', 'image/webp', 'image/jpeg']);

function makeEntryKey(serial: string, userId: number, packageName: string): string {
  return `${serial}::${userId}::${packageName}`;
}

function makeVersionHash(apkPath: string, updatedAt: string, appName: string | null, iconFile: string | null): string {
  return crypto
    .createHash('sha1')
    .update(`${apkPath}|${updatedAt}|${appName ?? ''}|${iconFile ?? ''}`)
    .digest('hex')
    .slice(0, 12);
}

function resolveContainedPath(baseDir: string, targetName: string): string | null {
  if (!targetName || targetName.includes('/') || targetName.includes('\\') || targetName.includes('..')) {
    return null;
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, targetName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) return null;
  return resolvedTarget;
}

function isSafeApkPathOnDevice(apkPath: string): boolean {
  if (!apkPath || apkPath.length > 1024) return false;
  if (!apkPath.startsWith('/')) return false;
  if (apkPath.includes('..') || apkPath.includes('\\') || /[\x00-\x1f\x7f]/.test(apkPath)) return false;
  return apkPath.toLowerCase().endsWith('.apk');
}

export class AppMetadataCacheService {
  private readonly cacheDir: string;
  private readonly iconsDir: string;
  private readonly indexPath: string;
  private readonly maxConcurrency: number;
  private readonly unavailableTtlMs: number;
  private readonly extractFromApk: typeof extractApkMetadataFromFile;

  private entries: Record<string, CachedAppMetadataRecord> = {};
  private inFlight = new Map<string, Promise<AppMetadataBatchItem>>();
  private activeWorkers = 0;
  private waitQueue: Array<() => void> = [];
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly adb: AdbRunner,
    dataDir: string,
    opts?: AppMetadataCacheOptions,
  ) {
    this.cacheDir = opts?.cacheDir ? path.resolve(opts.cacheDir) : path.join(dataDir, 'app-metadata-cache');
    this.iconsDir = path.join(this.cacheDir, 'icons');
    this.indexPath = path.join(this.cacheDir, 'index.json');
    this.maxConcurrency = Math.max(1, Math.min(opts?.maxConcurrency ?? 2, 4));
    this.unavailableTtlMs = opts?.unavailableTtlMs ?? 12 * 60 * 60 * 1000;
    this.extractFromApk = opts?.extractFromApk ?? extractApkMetadataFromFile;

    fs.mkdirSync(this.iconsDir, { recursive: true });
    this.loadIndex();
  }

  private loadIndex(): void {
    try {
      if (!fs.existsSync(this.indexPath)) return;
      const raw = fs.readFileSync(this.indexPath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<CacheIndexFile>;
      if (parsed && typeof parsed.entries === 'object' && parsed.entries) {
        this.entries = parsed.entries;
      }
    } catch {
      this.entries = {};
    }
  }

  private persistIndexAtomic(): void {
    const payload: CacheIndexFile = {
      version: 1,
      entries: this.entries,
    };
    const tmpPath = `${this.indexPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.indexPath);
  }

  private schedulePersist(): Promise<void> {
    this.writeChain = this.writeChain
      .then(() => {
        this.persistIndexAtomic();
      })
      .catch(() => {
        // Ignore transient write error without breaking future writes
      });
    return this.writeChain;
  }

  private isRecordFresh(rec: CachedAppMetadataRecord, apkPath: string): boolean {
    if (rec.apkPath !== apkPath) return false;
    if (rec.status === 'ready') {
      if (rec.iconFile) {
        const iconPath = resolveContainedPath(this.iconsDir, rec.iconFile);
        if (!iconPath || !fs.existsSync(iconPath)) {
          return false;
        }
      }
      return true;
    }
    const age = Date.now() - Date.parse(rec.updatedAt || '');
    return Number.isFinite(age) && age >= 0 && age < this.unavailableTtlMs;
  }

  hydrateApps(serial: string, userId: number, apps: InstalledApp[]): InstalledApp[] {
    return apps.map((app) => {
      const key = makeEntryKey(serial, userId, app.packageName);
      const rec = this.entries[key];
      if (!rec || !this.isRecordFresh(rec, app.apkPath)) {
        return {
          ...app,
          appName: null,
          hasIcon: false,
          metadataStatus: 'pending',
        };
      }
      const hasIcon = Boolean(
        rec.iconFile &&
          rec.iconMime &&
          ALLOWED_ICON_MIMES.has(rec.iconMime) &&
          resolveContainedPath(this.iconsDir, rec.iconFile),
      );
      return {
        ...app,
        appName: rec.appName,
        hasIcon,
        metadataStatus: rec.status,
        metadataVersion: rec.versionHash,
      };
    });
  }

  getCachedIcon(
    serial: string,
    userId: number,
    packageName: string,
  ): { filePath: string; mimeType: 'image/png' | 'image/webp' | 'image/jpeg' } | null {
    if (!isValidDeviceSerial(serial) || !isValidPackageName(packageName) || !Number.isInteger(userId) || userId < 0) {
      return null;
    }
    const rec = this.entries[makeEntryKey(serial, userId, packageName)];
    if (!rec || !rec.iconFile || !rec.iconMime || !ALLOWED_ICON_MIMES.has(rec.iconMime)) {
      return null;
    }
    const filePath = resolveContainedPath(this.iconsDir, rec.iconFile);
    if (!filePath || !fs.existsSync(filePath)) {
      return null;
    }
    return { filePath, mimeType: rec.iconMime };
  }

  private async acquireSlot(): Promise<void> {
    if (this.activeWorkers < this.maxConcurrency) {
      this.activeWorkers++;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waitQueue.push(resolve);
    });
    this.activeWorkers++;
  }

  private releaseSlot(): void {
    this.activeWorkers = Math.max(0, this.activeWorkers - 1);
    const next = this.waitQueue.shift();
    if (next) next();
  }

  private async resolveApkPathsForUser(
    serial: string,
    userId: number,
    packages: string[],
  ): Promise<Map<string, string>> {
    const targetSet = new Set(packages);
    const resolved = new Map<string, string>();

    const installedRes = await this.adb.runShell(
      serial,
      ['pm', 'list', 'packages', '-f', '--user', String(userId)],
      20000,
    );
    if (installedRes.exitCode === 0 && installedRes.stdout) {
      for (const item of parsePackageListLines(installedRes.stdout)) {
        if (targetSet.has(item.packageName) && isSafeApkPathOnDevice(item.apkPath)) {
          resolved.set(item.packageName, item.apkPath);
        }
      }
    }

    // Check uninstalled-for-user system apps (-u) only for packages not yet found
    const missingAfterInstalled = packages.filter((p) => !resolved.has(p));
    if (missingAfterInstalled.length > 0) {
      const knownRes = await this.adb.runShell(
        serial,
        ['pm', 'list', 'packages', '-f', '-u', '--user', String(userId)],
        20000,
      );
      if (knownRes.exitCode === 0 && knownRes.stdout) {
        for (const item of parsePackageListLines(knownRes.stdout)) {
          if (targetSet.has(item.packageName) && !resolved.has(item.packageName) && isSafeApkPathOnDevice(item.apkPath)) {
            resolved.set(item.packageName, item.apkPath);
          }
        }
      }
    }

    // Fallback to targeted `pm path` if pm list returned nothing (e.g. legacy devices / mocks)
    const stillMissing = packages.filter((p) => !resolved.has(p));
    if (stillMissing.length > 0 && stillMissing.length <= 10) {
      for (const pkg of stillMissing) {
        const pathRes = await this.adb.runShell(serial, ['pm', 'path', '--user', String(userId), pkg], 8000);
        const lines = pathRes.stdout
          .split(/\r?\n/)
          .map((l) => l.trim().replace(/^package:/, ''))
          .filter((p) => isSafeApkPathOnDevice(p));
        if (lines.length > 0) {
          const baseLine = lines.find((p) => p.endsWith('/base.apk')) || lines[0];
          resolved.set(pkg, baseLine);
        }
      }
    }

    return resolved;
  }

  private async extractAndCacheSingle(
    serial: string,
    userId: number,
    packageName: string,
    apkPath: string,
  ): Promise<AppMetadataBatchItem> {
    const key = makeEntryKey(serial, userId, packageName);
    const existing = this.entries[key];
    if (existing && this.isRecordFresh(existing, apkPath)) {
      return {
        packageName,
        userId,
        appName: existing.appName,
        hasIcon: Boolean(existing.iconFile),
        metadataStatus: existing.status,
        metadataVersion: existing.versionHash,
      };
    }

    const inFlightKey = `${key}::${apkPath}`;
    const pending = this.inFlight.get(inFlightKey);
    if (pending) return pending;

    const job = (async (): Promise<AppMetadataBatchItem> => {
      await this.acquireSlot();
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cc-meta-'));
      const localApkPath = path.join(tmpDir, 'base.apk');

      try {
        // Re-check cache inside lock in case another worker just populated it
        const recheck = this.entries[key];
        if (recheck && this.isRecordFresh(recheck, apkPath)) {
          return {
            packageName,
            userId,
            appName: recheck.appName,
            hasIcon: Boolean(recheck.iconFile),
            metadataStatus: recheck.status,
            metadataVersion: recheck.versionHash,
          };
        }

        const pullRes = await this.adb.runDeviceAdb(serial, ['pull', apkPath, localApkPath], 45000);
        let appName: string | null = null;
        let iconFile: string | null = null;
        let iconMime: CachedAppMetadataRecord['iconMime'] = null;
        let status: 'ready' | 'unavailable' = 'unavailable';

        if (pullRes.exitCode === 0 && fs.existsSync(localApkPath)) {
          const extracted = this.extractFromApk(localApkPath);
          appName = extracted.appName ? extracted.appName.trim() || null : null;

          if (extracted.icon && ALLOWED_ICON_MIMES.has(extracted.icon.mimeType)) {
            const iconKeyHash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
            const candidateName = `${iconKeyHash}.${extracted.icon.ext}`;
            const targetPath = resolveContainedPath(this.iconsDir, candidateName);
            if (targetPath) {
              // Remove previous icon if extension changed
              if (recheck?.iconFile && recheck.iconFile !== candidateName) {
                const oldPath = resolveContainedPath(this.iconsDir, recheck.iconFile);
                if (oldPath) fs.rmSync(oldPath, { force: true });
              }
              const tmpIconPath = `${targetPath}.tmp.${process.pid}`;
              fs.writeFileSync(tmpIconPath, extracted.icon.data);
              fs.renameSync(tmpIconPath, targetPath);
              iconFile = candidateName;
              iconMime = extracted.icon.mimeType;
            }
          }

          if (appName || iconFile) {
            status = 'ready';
          }
        }

        const updatedAt = new Date().toISOString();
        const versionHash = makeVersionHash(apkPath, updatedAt, appName, iconFile);
        this.entries[key] = {
          serial,
          userId,
          packageName,
          apkPath,
          appName,
          iconFile,
          iconMime,
          status,
          versionHash,
          updatedAt,
        };
        await this.schedulePersist();

        return {
          packageName,
          userId,
          appName,
          hasIcon: Boolean(iconFile),
          metadataStatus: status,
          metadataVersion: versionHash,
        };
      } catch {
        const updatedAt = new Date().toISOString();
        const versionHash = makeVersionHash(apkPath, updatedAt, null, null);
        return {
          packageName,
          userId,
          appName: null,
          hasIcon: false,
          metadataStatus: 'unavailable',
          metadataVersion: versionHash,
        };
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        this.releaseSlot();
        this.inFlight.delete(inFlightKey);
      }
    })();

    this.inFlight.set(inFlightKey, job);
    return job;
  }

  async resolveMetadataBatch(
    serial: string,
    userId: number,
    packages: string[],
  ): Promise<AppMetadataBatchItem[]> {
    if (!isValidDeviceSerial(serial) || !Number.isInteger(userId) || userId < 0) {
      return [];
    }
    const cleanPackages = Array.from(new Set(packages.filter((p) => isValidPackageName(p)))).slice(0, 40);
    if (cleanPackages.length === 0) return [];

    const apkPaths = await this.resolveApkPathsForUser(serial, userId, cleanPackages);

    const results = await Promise.all(
      cleanPackages.map(async (pkg): Promise<AppMetadataBatchItem> => {
        const apkPath = apkPaths.get(pkg);
        if (!apkPath) {
          return {
            packageName: pkg,
            userId,
            appName: null,
            hasIcon: false,
            metadataStatus: 'unavailable',
          };
        }
        return this.extractAndCacheSingle(serial, userId, pkg, apkPath);
      }),
    );

    return results;
  }
}
