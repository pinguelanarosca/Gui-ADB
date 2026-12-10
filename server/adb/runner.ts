import { execFile, spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import {
  AdbBinaryStatus,
  AdbDeviceSummary,
  AdvancedSettingsSnapshot,
  AndroidFileEntry,
  AndroidUser,
  AppPermissionInfo,
  CleanableCategory,
  DeviceCapabilities,
  DeviceOverview,
  DiagnosticReport,
  DuplicateGroup,
  InstalledApp,
  LargeFileItem,
  RunningProcess,
  StorageAnalysisResult,
} from '../types';
import {
  detectOemSkin,
  parseAdbDevicesOutput,
  parseBatteryDumpsys,
  parseDfOutput,
  parseDumpsysPermissions,
  parseGetpropOutput,
  parseLsOutput,
  parsePackageListLines,
  parseProcMeminfo,
  parsePsOutput,
  parseUsersOutput,
} from './parsers';
import {
  classifyPackage,
  isSafeAndroidPath,
  isValidDeviceSerial,
  isValidPackageName,
  isValidPermissionName,
} from './safety';

const execFileAsync = promisify(execFile);

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export class AdbRunner {
  async runBinary(
    binary: string,
    args: string[],
    timeoutMs = 25000,
    maxBuffer = 16 * 1024 * 1024,
  ): Promise<ExecResult> {
    try {
      const { stdout, stderr } = await execFileAsync(binary, args, {
        timeout: timeoutMs,
        maxBuffer,
        shell: false,
      });
      return { exitCode: 0, stdout: stdout ?? '', stderr: stderr ?? '' };
    } catch (err: unknown) {
      const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
      return {
        exitCode: typeof e.code === 'number' ? e.code : 1,
        stdout: e.stdout ?? '',
        stderr: e.stderr || e.message || 'Erro ao executar comando',
      };
    }
  }

  async runAdb(args: string[], timeoutMs = 25000): Promise<ExecResult> {
    return this.runBinary('adb', args, timeoutMs);
  }

  async runDeviceAdb(serial: string, args: string[], timeoutMs = 30000): Promise<ExecResult> {
    if (!isValidDeviceSerial(serial)) {
      return { exitCode: 1, stdout: '', stderr: 'Serial de dispositivo inválido.' };
    }
    return this.runBinary('adb', ['-s', serial, ...args], timeoutMs);
  }

  async runShell(serial: string, shellArgs: string[], timeoutMs = 30000): Promise<ExecResult> {
    return this.runDeviceAdb(serial, ['shell', ...shellArgs], timeoutMs);
  }

  async getBinaryStatus(): Promise<AdbBinaryStatus> {
    const [adbRes, whichAdb, scrcpyRes, whichScrcpy, gitRes] = await Promise.all([
      this.runBinary('adb', ['version'], 5000),
      this.runBinary('which', ['adb'], 3000),
      this.runBinary('scrcpy', ['--version'], 5000),
      this.runBinary('which', ['scrcpy'], 3000),
      this.runBinary('git', ['--version'], 5000),
    ]);

    const adbAvailable = adbRes.exitCode === 0;
    const adbVerMatch = adbRes.stdout.match(/Android Debug Bridge version\s+([\d.]+)/i);

    const scrcpyAvailable = scrcpyRes.exitCode === 0;
    const scrcpyVerMatch = scrcpyRes.stdout.match(/scrcpy\s+([\d.]+)/i);

    const gitAvailable = gitRes.exitCode === 0;
    const gitVerMatch = gitRes.stdout.match(/git version\s+([^\s]+)/i);

    return {
      adbAvailable,
      adbVersion: adbVerMatch ? adbVerMatch[1] : adbAvailable ? adbRes.stdout.split('\n')[0]?.trim() || null : null,
      adbPath: whichAdb.exitCode === 0 ? whichAdb.stdout.trim() : null,
      scrcpyAvailable,
      scrcpyVersion: scrcpyVerMatch ? scrcpyVerMatch[1] : scrcpyAvailable ? scrcpyRes.stdout.split('\n')[0]?.trim() || null : null,
      scrcpyPath: whichScrcpy.exitCode === 0 ? whichScrcpy.stdout.trim() : null,
      gitAvailable,
      gitVersion: gitVerMatch ? gitVerMatch[1] : null,
    };
  }

  async listDevices(): Promise<AdbDeviceSummary[]> {
    const res = await this.runAdb(['devices', '-l'], 8000);
    if (res.exitCode !== 0 && !res.stdout) {
      return [];
    }
    return parseAdbDevicesOutput(res.stdout);
  }

  async connectWifi(hostPort: string): Promise<ExecResult> {
    const clean = hostPort.trim();
    if (!/^[a-zA-Z0-9._\-]+:\d{1,5}$/.test(clean)) {
      return { exitCode: 1, stdout: '', stderr: 'Formato esperado: IP:PORTA (ex: 192.168.1.50:5555)' };
    }
    return this.runAdb(['connect', clean], 12000);
  }

  async disconnectWifi(hostPort?: string): Promise<ExecResult> {
    if (hostPort) {
      const clean = hostPort.trim();
      if (!isValidDeviceSerial(clean)) {
        return { exitCode: 1, stdout: '', stderr: 'Endereço inválido.' };
      }
      return this.runAdb(['disconnect', clean], 8000);
    }
    return this.runAdb(['disconnect'], 8000);
  }

  async pairWifi(hostPort: string, pairingCode: string): Promise<ExecResult> {
    const cleanHost = hostPort.trim();
    const cleanCode = pairingCode.trim();
    if (!/^[a-zA-Z0-9._\-]+:\d{1,5}$/.test(cleanHost)) {
      return { exitCode: 1, stdout: '', stderr: 'Endereço de pareamento inválido (use IP:PORTA).' };
    }
    if (!/^\d{4,8}$/.test(cleanCode)) {
      return { exitCode: 1, stdout: '', stderr: 'Código de pareamento inválido.' };
    }
    return this.runAdb(['pair', cleanHost, cleanCode], 15000);
  }

  async enableTcpip(serial: string, port = 5555): Promise<ExecResult> {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      return { exitCode: 1, stdout: '', stderr: 'Porta inválida (1024-65535).' };
    }
    return this.runDeviceAdb(serial, ['tcpip', String(port)], 10000);
  }

  async getDeviceOverview(serial: string): Promise<DeviceOverview> {
    const devices = await this.listDevices();
    const devSummary = devices.find((d) => d.serial === serial);

    const [
      propRes,
      batRes,
      memRes,
      dfRes,
      usersRes,
      psRes,
      pkgAllRes,
      pkgSysRes,
      pkgUserRes,
      uptimeRes,
      ipRes,
      dnsModeRes,
      dnsSpecRes,
      suRes,
    ] = await Promise.all([
      this.runShell(serial, ['getprop'], 10000),
      this.runShell(serial, ['dumpsys', 'battery'], 10000),
      this.runShell(serial, ['cat', '/proc/meminfo'], 8000),
      this.runShell(serial, ['df', '-k'], 8000),
      this.runShell(serial, ['pm', 'list', 'users'], 8000),
      this.runShell(serial, ['ps', '-A', '-o', 'USER,PID,VSZ,RSS,S,NAME'], 10000),
      this.runShell(serial, ['pm', 'list', 'packages'], 12000),
      this.runShell(serial, ['pm', 'list', 'packages', '-s'], 12000),
      this.runShell(serial, ['pm', 'list', 'packages', '-3'], 12000),
      this.runShell(serial, ['cat', '/proc/uptime'], 5000),
      this.runShell(serial, ['ip', '-f', 'inet', 'addr', 'show', 'wlan0'], 6000),
      this.runShell(serial, ['settings', 'get', 'global', 'private_dns_mode'], 5000),
      this.runShell(serial, ['settings', 'get', 'global', 'private_dns_specifier'], 5000),
      this.runShell(serial, ['which', 'su'], 4000),
    ]);

    const props = parseGetpropOutput(propRes.stdout);
    const sdkLevel = Number(props['ro.build.version.sdk'] || '0') || 0;
    const androidVersion = props['ro.build.version.release'] || 'Desconhecido';
    const manufacturer = props['ro.product.manufacturer'] || 'Desconhecido';
    const brand = props['ro.product.brand'] || manufacturer;
    const model = props['ro.product.model'] || devSummary?.model || serial;
    const codename = props['ro.product.device'] || devSummary?.deviceCode || '';

    const oemSkin = detectOemSkin(manufacturer, brand, props);
    const users = parseUsersOutput(usersRes.stdout);

    const capabilities: DeviceCapabilities = {
      sdkLevel,
      androidVersion,
      manufacturer,
      brand,
      model,
      device: codename,
      oemSkin,
      supportsMultiUser: users.length > 0 || sdkLevel >= 21,
      supportsCmdPackage: sdkLevel >= 24,
      supportsTrimCaches: sdkLevel >= 21,
      supportsAppOps: sdkLevel >= 23,
      supportsPrivateDns: sdkLevel >= 28,
      supportsWirelessDebugging: sdkLevel >= 30,
      scopedStorageRestricted: sdkLevel >= 30,
      isRooted: suRes.exitCode === 0 && suRes.stdout.trim().length > 0,
    };

    const battery = parseBatteryDumpsys(batRes.stdout);
    const memory = parseProcMeminfo(memRes.stdout);
    const storageDf = parseDfOutput(dfRes.stdout);
    const processes = parsePsOutput(psRes.stdout);

    const countLines = (s: string) =>
      s
        .split(/\r?\n/)
        .filter((l) => l.trim().startsWith('package:')).length;

    const totalPackages = pkgAllRes.exitCode === 0 ? countLines(pkgAllRes.stdout) : null;
    const systemPackages = pkgSysRes.exitCode === 0 ? countLines(pkgSysRes.stdout) : null;
    const userPackages = pkgUserRes.exitCode === 0 ? countLines(pkgUserRes.stdout) : null;

    const uptimeMatch = uptimeRes.stdout.trim().match(/^([\d.]+)/);
    const uptimeSeconds = uptimeMatch ? Math.floor(Number(uptimeMatch[1])) : null;

    const ipMatch = ipRes.stdout.match(/inet\s+(\d{1,3}(?:\.\d{1,3}){3})/);
    const cleanSetting = (val: string) => {
      const v = val.trim();
      return !v || v === 'null' ? null : v;
    };

    const usersSummary =
      users.length > 0
        ? `${users.length} (${users.map((u) => (u.type === 'primary' ? 'Principal' : u.type === 'work' ? 'Trabalho' : u.name)).join(' + ')})`
        : null;

    return {
      serial,
      transport: devSummary?.transport || 'unknown',
      model,
      manufacturer,
      brand,
      codename,
      androidVersion,
      sdkLevel,
      securityPatch: props['ro.build.version.security_patch'] || 'N/D',
      buildId: props['ro.build.display.id'] || props['ro.build.id'] || 'N/D',
      abi: props['ro.product.cpu.abi'] || 'N/D',
      uptimeSeconds,
      capabilities,
      battery: {
        level: battery.level,
        status: battery.status,
        plugged: battery.plugged,
        temperatureC: battery.temperatureC,
        voltageMv: battery.voltageMv,
        health: battery.health,
        technology: battery.technology,
      },
      memory,
      storage: {
        totalBytes: storageDf.totalBytes,
        usedBytes: storageDf.usedBytes,
        freeBytes: storageDf.freeBytes,
        appsBytes: null,
        mediaBytes: null,
        otherBytes: null,
      },
      counts: {
        runningProcesses: psRes.exitCode === 0 ? processes.length : null,
        totalPackages,
        systemPackages,
        userPackages,
        usersCount: users.length > 0 ? users.length : null,
        usersSummary,
      },
      network: {
        wifiSsid: null,
        ipAddress: ipMatch ? ipMatch[1] : devSummary?.ipAddress || null,
        privateDnsMode: cleanSetting(dnsModeRes.stdout),
        privateDnsSpecifier: cleanSetting(dnsSpecRes.stdout),
      },
    };
  }

  async listUsers(serial: string): Promise<AndroidUser[]> {
    const res = await this.runShell(serial, ['pm', 'list', 'users'], 10000);
    if (res.exitCode !== 0) return [];
    return parseUsersOutput(res.stdout);
  }

  async createUser(serial: string, name: string, profileType: 'secondary' | 'managed' = 'secondary'): Promise<ExecResult> {
    const cleanName = name.replace(/["'`;|&$<>]/g, '').trim();
    if (!cleanName || cleanName.length > 40) {
      return { exitCode: 1, stdout: '', stderr: 'Nome de usuário inválido (1-40 caracteres).' };
    }
    const args = ['pm', 'create-user'];
    if (profileType === 'managed') {
      args.push('--profileOf', '0', '--managed');
    }
    args.push(cleanName);
    return this.runShell(serial, args, 15000);
  }

  async removeUser(serial: string, userId: number): Promise<ExecResult> {
    if (!Number.isInteger(userId) || userId <= 0) {
      return { exitCode: 1, stdout: '', stderr: 'Não é permitido remover o usuário principal (ID 0).' };
    }
    return this.runShell(serial, ['pm', 'remove-user', String(userId)], 15000);
  }

  async listApps(serial: string, userId = 0): Promise<InstalledApp[]> {
    const uid = Number.isInteger(userId) && userId >= 0 ? userId : 0;
    const [allForUserRes, disabledRes, uninstalledRes, updatedSysRes] = await Promise.all([
      this.runShell(serial, ['pm', 'list', 'packages', '-f', '--user', String(uid)], 20000),
      this.runShell(serial, ['pm', 'list', 'packages', '-d', '--user', String(uid)], 12000),
      this.runShell(serial, ['pm', 'list', 'packages', '-f', '-u', '--user', String(uid)], 20000),
      this.runShell(serial, ['pm', 'list', 'packages', '-s', '--user', String(uid)], 12000),
    ]);

    const installedList = parsePackageListLines(allForUserRes.stdout);
    const allKnownList = parsePackageListLines(uninstalledRes.stdout);

    const installedSet = new Set(installedList.map((p) => p.packageName));
    const disabledSet = new Set(
      disabledRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim().replace(/^package:/, ''))
        .filter(Boolean),
    );
    const systemSet = new Set(
      updatedSysRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim().replace(/^package:/, ''))
        .filter(Boolean),
    );

    const mergedMap = new Map<string, { packageName: string; apkPath: string }>();
    for (const item of allKnownList) {
      mergedMap.set(item.packageName, item);
    }
    for (const item of installedList) {
      mergedMap.set(item.packageName, item);
    }

    const apps: InstalledApp[] = [];
    for (const { packageName, apkPath } of mergedMap.values()) {
      const isSysFlag = systemSet.has(packageName);
      const classified = classifyPackage(packageName, apkPath, isSysFlag);
      apps.push({
        packageName,
        apkPath,
        category: classified.category,
        isSystem: classified.isSystem,
        isUpdatedSystem: isSysFlag && !apkPath.startsWith('/system/'),
        isEssential: classified.isEssential,
        essentialReason: classified.essentialReason,
        enabled: !disabledSet.has(packageName),
        installedForUser: installedSet.has(packageName),
        userId: uid,
      });
    }

    return apps.sort((a, b) => a.packageName.localeCompare(b.packageName));
  }

  async getAppDetails(serial: string, packageName: string): Promise<Record<string, string>> {
    if (!isValidPackageName(packageName)) return {};
    const res = await this.runShell(serial, ['dumpsys', 'package', packageName], 15000);
    const info: Record<string, string> = {};
    const verName = res.stdout.match(/versionName=([^\s]+)/);
    const verCode = res.stdout.match(/versionCode=(\d+)/);
    const targetSdk = res.stdout.match(/targetSdk=(\d+)/);
    const minSdk = res.stdout.match(/minSdk=(\d+)/);
    const uid = res.stdout.match(/userId=(\d+)/);
    const installer = res.stdout.match(/installerPackageName=([^\s]+)/);
    const codePath = res.stdout.match(/codePath=([^\s]+)/);
    if (verName) info.versionName = verName[1];
    if (verCode) info.versionCode = verCode[1];
    if (targetSdk) info.targetSdk = targetSdk[1];
    if (minSdk) info.minSdk = minSdk[1];
    if (uid) info.uid = uid[1];
    if (installer) info.installer = installer[1];
    if (codePath) info.codePath = codePath[1];
    return info;
  }

  async getAppPermissions(serial: string, packageName: string): Promise<AppPermissionInfo[]> {
    if (!isValidPackageName(packageName)) return [];
    const res = await this.runShell(serial, ['dumpsys', 'package', packageName], 15000);
    if (res.exitCode !== 0) return [];
    return parseDumpsysPermissions(res.stdout);
  }

  async setAppPermission(
    serial: string,
    packageName: string,
    permission: string,
    grant: boolean,
    userId = 0,
  ): Promise<ExecResult> {
    if (!isValidPackageName(packageName) || !isValidPermissionName(permission)) {
      return { exitCode: 1, stdout: '', stderr: 'Pacote ou permissão inválida.' };
    }
    const action = grant ? 'grant' : 'revoke';
    return this.runShell(serial, ['pm', action, '--user', String(userId), packageName, permission], 10000);
  }

  async listProcesses(serial: string): Promise<RunningProcess[]> {
    const res = await this.runShell(serial, ['ps', '-A', '-o', 'USER,PID,VSZ,RSS,S,NAME'], 10000);
    if (res.exitCode !== 0) return [];
    return parsePsOutput(res.stdout).sort((a, b) => b.rssKb - a.rssKb);
  }

  async forceStopApp(serial: string, packageName: string, userId = 0): Promise<ExecResult> {
    if (!isValidPackageName(packageName)) {
      return { exitCode: 1, stdout: '', stderr: 'Nome de pacote inválido.' };
    }
    return this.runShell(serial, ['am', 'force-stop', '--user', String(userId), packageName], 10000);
  }

  async listFiles(serial: string, androidDir: string): Promise<AndroidFileEntry[]> {
    if (!isSafeAndroidPath(androidDir)) {
      throw new Error('Caminho inválido no dispositivo Android.');
    }
    const res = await this.runShell(serial, ['ls', '-la', androidDir], 12000);
    if (res.exitCode !== 0 && !res.stdout) {
      throw new Error(res.stderr || 'Não foi possível listar o diretório.');
    }
    return parseLsOutput(res.stdout, androidDir);
  }

  async mkdirAndroid(serial: string, androidDir: string): Promise<ExecResult> {
    if (!isSafeAndroidPath(androidDir)) {
      return { exitCode: 1, stdout: '', stderr: 'Caminho inválido.' };
    }
    return this.runShell(serial, ['mkdir', '-p', androidDir], 8000);
  }

  async renameAndroid(serial: string, oldPath: string, newPath: string): Promise<ExecResult> {
    if (!isSafeAndroidPath(oldPath) || !isSafeAndroidPath(newPath)) {
      return { exitCode: 1, stdout: '', stderr: 'Caminho inválido.' };
    }
    return this.runShell(serial, ['mv', oldPath, newPath], 10000);
  }

  async deleteAndroidPath(serial: string, targetPath: string): Promise<ExecResult> {
    if (!isSafeAndroidPath(targetPath) || targetPath === '/' || targetPath === '/sdcard' || targetPath === '/storage/emulated/0') {
      return { exitCode: 1, stdout: '', stderr: 'Caminho protegido contra exclusão.' };
    }
    return this.runShell(serial, ['rm', '-rf', targetPath], 15000);
  }

  async pullFile(serial: string, androidPath: string, localDestPath: string): Promise<ExecResult> {
    if (!isSafeAndroidPath(androidPath)) {
      return { exitCode: 1, stdout: '', stderr: 'Caminho remoto inválido.' };
    }
    fs.mkdirSync(path.dirname(localDestPath), { recursive: true });
    return this.runDeviceAdb(serial, ['pull', androidPath, localDestPath], 120000);
  }

  async pushFile(serial: string, localSrcPath: string, androidDestPath: string): Promise<ExecResult> {
    if (!isSafeAndroidPath(androidDestPath)) {
      return { exitCode: 1, stdout: '', stderr: 'Caminho de destino inválido no Android.' };
    }
    return this.runDeviceAdb(serial, ['push', localSrcPath, androidDestPath], 120000);
  }

  async analyzeStorage(serial: string, basePath = '/sdcard', minLargeMb = 25): Promise<StorageAnalysisResult> {
    const scanRoot = isSafeAndroidPath(basePath) ? basePath : '/sdcard';
    const minBytes = Math.max(1, minLargeMb) * 1024 * 1024;
    const limitations: string[] = [];

    // Directory usage top-level
    const duRes = await this.runShell(serial, ['du', '-d', '1', '-k', scanRoot], 20000);
    const directories: Array<{ path: string; name: string; sizeBytes: number }> = [];
    if (duRes.exitCode === 0 || duRes.stdout) {
      for (const line of duRes.stdout.split(/\r?\n/)) {
        const m = line.trim().match(/^(\d+)\s+(.+)$/);
        if (!m) continue;
        const p = m[2].trim();
        if (p === scanRoot) continue;
        directories.push({
          path: p,
          name: path.posix.basename(p),
          sizeBytes: Number(m[1]) * 1024,
        });
      }
      directories.sort((a, b) => b.sizeBytes - a.sizeBytes);
    }

    // List files with size + timestamp + path using toybox find + stat or ls -laR
    const findRes = await this.runShell(
      serial,
      ['find', scanRoot, '-maxdepth', '5', '-type', 'f', '-exec', 'stat', '-c', '%s|%Y|%n', '{}', '+'],
      35000,
    );

    const largeFiles: LargeFileItem[] = [];
    const bySizeAndName = new Map<string, Array<{ path: string; name: string; sizeBytes: number; modifiedAt: string }>>();
    let totalScannedFiles = 0;

    if (findRes.stdout.trim()) {
      for (const line of findRes.stdout.split(/\r?\n/)) {
        const firstSep = line.indexOf('|');
        const secondSep = firstSep > 0 ? line.indexOf('|', firstSep + 1) : -1;
        if (firstSep < 0 || secondSep < 0) continue;

        const sizeBytes = Number(line.slice(0, firstSep));
        const mtimeSec = Number(line.slice(firstSep + 1, secondSep));
        const filePath = line.slice(secondSep + 1).trim();
        if (Number.isNaN(sizeBytes) || !filePath) continue;

        totalScannedFiles++;
        const name = path.posix.basename(filePath);
        const modifiedAt = !Number.isNaN(mtimeSec) ? new Date(mtimeSec * 1000).toISOString() : '';
        const ext = path.posix.extname(name).toLowerCase();

        if (sizeBytes >= minBytes) {
          largeFiles.push({ path: filePath, name, sizeBytes, modifiedAt, extension: ext });
        }

        if (sizeBytes >= 64 * 1024) {
          // Group candidate duplicates by exact size + normalized name (or exact size if > 1MB for hash verification)
          const key = `${sizeBytes}:${name.toLowerCase()}`;
          const list = bySizeAndName.get(key) || [];
          list.push({ path: filePath, name, sizeBytes, modifiedAt });
          bySizeAndName.set(key, list);
        }
      }
    } else {
      limitations.push('Algumas pastas protegidas (Android/data ou Android/obb no Android 11+) podem exigir permissão especial ou acesso direto via computador.');
    }

    largeFiles.sort((a, b) => b.sizeBytes - a.sizeBytes);

    const duplicateGroups: DuplicateGroup[] = [];
    for (const [sig, items] of bySizeAndName.entries()) {
      if (items.length < 2) continue;
      // Verify checksum via md5sum/sha256sum on device for small candidate groups (up to 40 groups)
      if (duplicateGroups.length < 40) {
        const verifiedByHash = new Map<string, typeof items>();
        for (const item of items.slice(0, 8)) {
          const hashRes = await this.runShell(serial, ['md5sum', item.path], 8000);
          const hash = hashRes.stdout.trim().split(/\s+/)[0];
          if (hash && /^[a-f0-9]{32}$/i.test(hash)) {
            const arr = verifiedByHash.get(hash) || [];
            arr.push(item);
            verifiedByHash.set(hash, arr);
          }
        }
        for (const [hash, group] of verifiedByHash.entries()) {
          if (group.length >= 2) {
            duplicateGroups.push({
              signature: hash,
              sizeBytes: group[0].sizeBytes,
              totalWastedBytes: group[0].sizeBytes * (group.length - 1),
              files: group.map((g) => ({ path: g.path, name: g.name, modifiedAt: g.modifiedAt })),
            });
          }
        }
      } else {
        duplicateGroups.push({
          signature: sig,
          sizeBytes: items[0].sizeBytes,
          totalWastedBytes: items[0].sizeBytes * (items.length - 1),
          files: items.map((g) => ({ path: g.path, name: g.name, modifiedAt: g.modifiedAt })),
        });
      }
    }

    duplicateGroups.sort((a, b) => b.totalWastedBytes - a.totalWastedBytes);

    if (scanRoot === '/sdcard') {
      limitations.push('Pastas internas /data/data requerem root; a análise abrange o armazenamento compartilhado acessível ao ADB.');
    }

    return {
      scannedPath: scanRoot,
      totalScannedFiles,
      directories,
      largeFiles: largeFiles.slice(0, 200),
      duplicateGroups: duplicateGroups.slice(0, 100),
      limitations,
    };
  }

  async scanCleanableItems(serial: string): Promise<CleanableCategory[]> {
    const categories: CleanableCategory[] = [];

    const scanFolder = async (
      id: string,
      label: string,
      description: string,
      findArgs: string[],
      type: CleanableCategory['type'],
      pathOrScope: string,
    ) => {
      const res = await this.runShell(serial, findArgs, 15000);
      const lines = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      let totalBytes = 0;
      const samplePaths: string[] = [];
      for (const line of lines) {
        const sep = line.indexOf('|');
        if (sep > 0) {
          const sz = Number(line.slice(0, sep));
          const p = line.slice(sep + 1);
          if (!Number.isNaN(sz)) totalBytes += sz;
          if (samplePaths.length < 30 && p) samplePaths.push(p);
        } else {
          if (samplePaths.length < 30) samplePaths.push(line);
        }
      }

      categories.push({
        id,
        label,
        description,
        pathOrScope,
        estimatedBytes: totalBytes,
        itemCount: lines.length,
        type,
        samplePaths,
      });
    };

    await Promise.all([
      scanFolder(
        'thumbnails',
        'Miniaturas em Cache (.thumbnails)',
        'Arquivos de miniaturas gerados pela galeria que podem ser recriados automaticamente',
        ['find', '/sdcard/DCIM/.thumbnails', '/sdcard/Pictures/.thumbnails', '-type', 'f', '-exec', 'stat', '-c', '%s|%n', '{}', '+'],
        'thumbnails',
        '/sdcard/DCIM/.thumbnails',
      ),
      scanFolder(
        'temp_logs',
        'Arquivos Temporários e Logs (.tmp, .log, .bak)',
        'Arquivos temporários residuais no armazenamento compartilhado',
        ['find', '/sdcard', '-maxdepth', '4', '-type', 'f', '(', '-name', '*.tmp', '-o', '-name', '*.log', '-o', '-name', '*.bak', ')', '-exec', 'stat', '-c', '%s|%n', '{}', '+'],
        'temp',
        '/sdcard/**/*.tmp|log|bak',
      ),
      scanFolder(
        'empty_dirs',
        'Pastas Vazias Residuais',
        'Diretórios vazios deixados por aplicativos desinstalados em /sdcard',
        ['find', '/sdcard', '-maxdepth', '3', '-type', 'd', '-empty'],
        'empty_dirs',
        '/sdcard (diretórios vazios)',
      ),
    ]);

    // System trim-caches capability (always safe & non-root)
    categories.unshift({
      id: 'system_trim_caches',
      label: 'Cache Global de Aplicativos (pm trim-caches)',
      description: 'Solicita ao sistema Android a liberação de todos os caches temporários gerenciados sem apagar dados de login ou configurações.',
      pathOrScope: 'Gerenciador de Pacotes Android (Seguro · Não remove dados)',
      estimatedBytes: 0,
      itemCount: 1,
      type: 'cache',
      note: 'Operação nativa do Android via pm trim-caches; segura e não destrutiva.',
      samplePaths: [],
    });

    return categories;
  }

  async getAdvancedSettings(serial: string): Promise<AdvancedSettingsSnapshot> {
    const clean = (r: ExecResult) => {
      const v = r.stdout.trim();
      return !v || v === 'null' ? null : v;
    };

    const [
      winAnim,
      transAnim,
      animDur,
      screenOff,
      stayOn,
      showTouches,
      pointerLoc,
      dnsMode,
      dnsSpec,
      wmDensity,
      wmSize,
      usbConfig,
      adbWifi,
    ] = await Promise.all([
      this.runShell(serial, ['settings', 'get', 'global', 'window_animation_scale']),
      this.runShell(serial, ['settings', 'get', 'global', 'transition_animation_scale']),
      this.runShell(serial, ['settings', 'get', 'global', 'animator_duration_scale']),
      this.runShell(serial, ['settings', 'get', 'system', 'screen_off_timeout']),
      this.runShell(serial, ['settings', 'get', 'global', 'stay_on_while_plugged_in']),
      this.runShell(serial, ['settings', 'get', 'system', 'show_touches']),
      this.runShell(serial, ['settings', 'get', 'system', 'pointer_location']),
      this.runShell(serial, ['settings', 'get', 'global', 'private_dns_mode']),
      this.runShell(serial, ['settings', 'get', 'global', 'private_dns_specifier']),
      this.runShell(serial, ['wm', 'density']),
      this.runShell(serial, ['wm', 'size']),
      this.runShell(serial, ['getprop', 'sys.usb.config']),
      this.runShell(serial, ['settings', 'get', 'global', 'adb_wifi_enabled']),
    ]);

    const parseWm = (out: string) => {
      const phys = out.match(/Physical (?:density|size):\s*([^\r\n]+)/i)?.[1]?.trim() || null;
      const over = out.match(/Override (?:density|size):\s*([^\r\n]+)/i)?.[1]?.trim() || null;
      return { phys, over };
    };

    const dens = parseWm(wmDensity.stdout);
    const sz = parseWm(wmSize.stdout);

    return {
      windowAnimationScale: clean(winAnim),
      transitionAnimationScale: clean(transAnim),
      animatorDurationScale: clean(animDur),
      screenOffTimeoutMs: clean(screenOff),
      stayOnWhilePluggedIn: clean(stayOn),
      showTouches: clean(showTouches),
      pointerLocation: clean(pointerLoc),
      privateDnsMode: clean(dnsMode),
      privateDnsSpecifier: clean(dnsSpec),
      wmDensityPhysical: dens.phys,
      wmDensityOverride: dens.over,
      wmSizePhysical: sz.phys,
      wmSizeOverride: sz.over,
      usbConfiguration: clean(usbConfig),
      adbWifiEnabled: clean(adbWifi),
    };
  }

  async getDiagnostics(serial: string): Promise<DiagnosticReport> {
    const [overview, batRes, netRes, sensRes, dispRes, thermalRes] = await Promise.all([
      this.getDeviceOverview(serial),
      this.runShell(serial, ['dumpsys', 'battery'], 8000),
      this.runShell(serial, ['ip', '-o', 'addr'], 8000),
      this.runShell(serial, ['dumpsys', 'sensorservice'], 10000),
      this.runShell(serial, ['dumpsys', 'display'], 10000),
      this.runShell(serial, ['sh', '-c', 'for z in /sys/class/thermal/thermal_zone*; do echo "$(cat $z/type 2>/dev/null)|$(cat $z/temp 2>/dev/null)"; done'], 8000),
    ]);

    const batParsed = parseBatteryDumpsys(batRes.stdout);

    // Parse interfaces
    const ifMap = new Map<string, { name: string; addresses: string[]; state: string }>();
    for (const line of netRes.stdout.split(/\r?\n/)) {
      const m = line.match(/^\d+:\s+([^\s]+)\s+(inet6?)\s+([^\s]+)/);
      if (m) {
        const name = m[1];
        const addr = m[3];
        const existing = ifMap.get(name) || { name, addresses: [], state: 'UP' };
        existing.addresses.push(addr);
        ifMap.set(name, existing);
      }
    }

    // Parse sensors (lines containing `|`)
    const sensors: string[] = [];
    for (const line of sensRes.stdout.split(/\r?\n/)) {
      if (line.includes('|') && !line.includes('Sensor List')) {
        const name = line.split('|')[0]?.trim();
        if (name && name.length > 2 && sensors.length < 60) {
          sensors.push(name);
        }
      }
    }

    const thermalZones: Array<{ type: string; tempC: number }> = [];
    for (const line of thermalRes.stdout.split(/\r?\n/)) {
      const [type, rawTemp] = line.split('|');
      if (type && rawTemp) {
        const num = Number(rawTemp.trim());
        if (!Number.isNaN(num) && num > 0) {
          const tempC = num > 1000 ? Math.round((num / 1000) * 10) / 10 : num > 100 ? Math.round((num / 10) * 10) / 10 : num;
          if (tempC > 0 && tempC < 130) {
            thermalZones.push({ type: type.trim(), tempC });
          }
        }
      }
    }

    const displayLines = dispRes.stdout
      .split(/\r?\n/)
      .filter((l) => /mBaseDisplayInfo|DisplayDeviceInfo|supportedModes|refreshRate/i.test(l))
      .slice(0, 8)
      .join('\n');

    return {
      generatedAt: new Date().toISOString(),
      overview,
      sensors,
      networkInterfaces: Array.from(ifMap.values()),
      thermalZones: thermalZones.slice(0, 20),
      batteryDetails: batParsed.rawMap,
      displayInfo: displayLines || 'Informações detalhadas de display indisponíveis neste dispositivo.',
    };
  }

  async captureScreenshot(serial: string): Promise<Buffer | null> {
    if (!isValidDeviceSerial(serial)) return null;
    return new Promise((resolve) => {
      const child = spawn('adb', ['-s', serial, 'exec-out', 'screencap', '-p'], { shell: false });
      const chunks: Buffer[] = [];
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve(null);
      }, 10000);

      child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
      child.on('error', () => {
        clearTimeout(timer);
        resolve(null);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0 && chunks.length > 0) {
          resolve(Buffer.concat(chunks));
        } else {
          resolve(null);
        }
      });
    });
  }

  spawnLogcat(serial: string, buffer = 'main'): ChildProcess {
    if (!isValidDeviceSerial(serial)) {
      throw new Error('Serial inválido');
    }
    const allowedBuffers = new Set(['main', 'system', 'radio', 'events', 'crash', 'all']);
    const safeBuffer = allowedBuffers.has(buffer) ? buffer : 'main';
    return spawn('adb', ['-s', serial, 'logcat', '-v', 'threadtime', '-b', safeBuffer, '-T', '120'], {
      shell: false,
    });
  }
}
