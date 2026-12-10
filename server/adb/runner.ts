import { execFile, spawn, ChildProcess } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import {
  AdbBinaryStatus,
  AdbDeviceSummary,
  AdvancedSettingsSnapshot,
  AndroidFileEntry,
  AndroidUser,
  AppOpInfo,
  AppPermissionInfo,
  BackupArchiveInfo,
  CleanableCategory,
  DeviceCapabilities,
  DeviceOverview,
  DiagnosticReport,
  DuplicateGroup,
  ExportedApkEntry,
  InstalledApp,
  LargeFileItem,
  RunningProcess,
  RunningServiceInfo,
  StorageAnalysisResult,
  StorageCategorySummary,
  StorageVolumeInfo,
} from '../types';
import {
  categorizeFileExtension,
  detectOemSkin,
  enrichUsersWithDumpsysUser,
  parseAdbDevicesOutput,
  parseAppOpsOutput,
  parseBatteryDumpsys,
  parseCpuInfoOutput,
  parseDfOutput,
  parseDumpsysPermissions,
  parseGetpropOutput,
  parseLsOutput,
  parsePackageListLines,
  parseProcMeminfo,
  parsePsOutput,
  parseRunningServicesOutput,
  parseStorageVolumesOutput,
  parseUserIdFromPsUser,
  parseUsersOutput,
  parseWifiSsidFromOutput,
} from './parsers';
import {
  classifyPackage,
  getUserStorageBase,
  isEssentialPackage,
  isSafeAndroidPath,
  isSafeUserName,
  isValidDeviceSerial,
  isValidPackageName,
  isValidPermissionName,
  quotePosixShellArg,
  validateDestructiveAndroidPath,
  validateSafeAndroidPath,
} from './safety';

const execFileAsync = promisify(execFile);

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  signal?: string | null;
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
      const e = err as {
        code?: number | string;
        killed?: boolean;
        signal?: string | null;
        stdout?: string;
        stderr?: string;
        message?: string;
      };
      const timedOut = Boolean(e.killed || e.code === 'ETIMEDOUT' || e.signal === 'SIGTERM' || e.signal === 'SIGKILL');
      return {
        exitCode: typeof e.code === 'number' ? e.code : 1,
        stdout: e.stdout ?? '',
        stderr: e.stderr || e.message || 'Erro ao executar comando',
        timedOut,
        signal: e.signal ?? null,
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
      dumpsysUserRes,
      currentUserRes,
      maxUsersRes,
      psRes,
      pkgAllRes,
      pkgSysRes,
      pkgUserRes,
      uptimeRes,
      ipRes,
      wifiRes,
      dnsModeRes,
      dnsSpecRes,
      suRes,
      toolsRes,
      diskStatsRes,
    ] = await Promise.all([
      this.runShell(serial, ['getprop'], 10000),
      this.runShell(serial, ['dumpsys', 'battery'], 10000),
      this.runShell(serial, ['cat', '/proc/meminfo'], 8000),
      this.runShell(serial, ['df', '-k'], 8000),
      this.runShell(serial, ['pm', 'list', 'users'], 8000),
      this.runShell(serial, ['dumpsys', 'user'], 8000),
      this.runShell(serial, ['am', 'get-current-user'], 5000),
      this.runShell(serial, ['pm', 'get-max-users'], 5000),
      this.runShell(serial, ['ps', '-A', '-o', 'USER,PID,VSZ,RSS,S,NAME'], 10000),
      this.runShell(serial, ['pm', 'list', 'packages'], 12000),
      this.runShell(serial, ['pm', 'list', 'packages', '-s'], 12000),
      this.runShell(serial, ['pm', 'list', 'packages', '-3'], 12000),
      this.runShell(serial, ['cat', '/proc/uptime'], 5000),
      this.runShell(serial, ['ip', '-f', 'inet', 'addr', 'show', 'wlan0'], 6000),
      this.runShell(serial, ['cmd', 'wifi', 'status'], 6000),
      this.runShell(serial, ['settings', 'get', 'global', 'private_dns_mode'], 5000),
      this.runShell(serial, ['settings', 'get', 'global', 'private_dns_specifier'], 5000),
      this.runShell(serial, ['which', 'su'], 4000),
      this.runShell(
        serial,
        ['sh', '-c', 'command -v toybox >/dev/null && echo TOYBOX=1; command -v stat >/dev/null && echo STAT=1; command -v md5sum >/dev/null && echo MD5=1; command -v sha256sum >/dev/null && echo SHA256=1'],
        5000,
      ),
      this.runShell(serial, ['dumpsys', 'diskstats'], 8000),
    ]);

    const props = parseGetpropOutput(propRes.stdout);
    const sdkLevel = Number(props['ro.build.version.sdk'] || '0') || 0;
    const androidVersion = props['ro.build.version.release'] || 'Desconhecido';
    const manufacturer = props['ro.product.manufacturer'] || 'Desconhecido';
    const brand = props['ro.product.brand'] || manufacturer;
    const model = props['ro.product.model'] || devSummary?.model || serial;
    const codename = props['ro.product.device'] || devSummary?.deviceCode || '';

    const oemSkin = detectOemSkin(manufacturer, brand, props);
    const curUidMatch = currentUserRes.stdout.trim().match(/^\d+$/);
    const currentUserId = curUidMatch ? Number(curUidMatch[0]) : null;
    const users = enrichUsersWithDumpsysUser(
      parseUsersOutput(usersRes.stdout, currentUserId),
      dumpsysUserRes.stdout,
      currentUserId,
    );

    const maxUsersMatch = maxUsersRes.stdout.match(/Maximum supported users:\s*(\d+)/i);
    const maxUsers = maxUsersMatch ? Number(maxUsersMatch[1]) : null;
    const toolsOut = toolsRes.stdout;

    const capabilities: DeviceCapabilities = {
      sdkLevel,
      androidVersion,
      manufacturer,
      brand,
      model,
      device: codename,
      oemSkin,
      supportsMultiUser: users.length > 0 || sdkLevel >= 21,
      supportsSecondaryUsers: maxUsers !== null ? maxUsers > 1 : sdkLevel >= 21,
      supportsManagedProfile: sdkLevel >= 21,
      supportsPrivateSpace: sdkLevel >= 35,
      maxUsers,
      supportsCmdPackage: sdkLevel >= 24,
      supportsTrimCaches: sdkLevel >= 21,
      supportsAppOps: sdkLevel >= 23,
      supportsPrivateDns: sdkLevel >= 28,
      supportsWirelessDebugging: sdkLevel >= 30,
      supportsAdbBackup: sdkLevel > 0 ? sdkLevel < 31 : true,
      supportsBugreport: true,
      hasToybox: toolsOut.includes('TOYBOX=1'),
      hasStat: toolsOut.includes('STAT=1'),
      hasMd5sum: toolsOut.includes('MD5=1'),
      hasSha256sum: toolsOut.includes('SHA256=1'),
      scopedStorageRestricted: sdkLevel >= 30,
      isRooted: suRes.exitCode === 0 && suRes.stdout.trim().length > 0,
    };

    const battery = parseBatteryDumpsys(batRes.stdout);
    const memory = parseProcMeminfo(memRes.stdout);
    const storageDf = parseDfOutput(dfRes.stdout);
    const processes = parsePsOutput(psRes.stdout);

    // Try extracting App/Media breakdown from dumpsys diskstats when exposed
    let appsBytes: number | null = null;
    let mediaBytes: number | null = null;
    if (diskStatsRes.exitCode === 0 && diskStatsRes.stdout) {
      const parseDiskStatLine = (rx: RegExp): number | null => {
        const m = diskStatsRes.stdout.match(rx);
        return m ? Number(m[1]) : null;
      };
      const appSz = parseDiskStatLine(/App Size:\s*(\d+)/i);
      const photosSz = parseDiskStatLine(/Photos Size:\s*(\d+)/i) ?? 0;
      const videosSz = parseDiskStatLine(/Videos Size:\s*(\d+)/i) ?? 0;
      const audioSz = parseDiskStatLine(/Audio Size:\s*(\d+)/i) ?? 0;
      const dlSz = parseDiskStatLine(/Downloads Size:\s*(\d+)/i) ?? 0;
      if (appSz !== null && !Number.isNaN(appSz)) appsBytes = appSz;
      const sumMedia = photosSz + videosSz + audioSz + dlSz;
      if (sumMedia > 0) mediaBytes = sumMedia;
    }

    const otherBytes =
      storageDf.usedBytes !== null && appsBytes !== null && mediaBytes !== null
        ? Math.max(0, storageDf.usedBytes - appsBytes - mediaBytes)
        : null;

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
    let wifiSsid = parseWifiSsidFromOutput(wifiRes.stdout);
    if (!wifiSsid) {
      const fallbackWifi = await this.runShell(serial, ['dumpsys', 'wifi'], 6000);
      wifiSsid = parseWifiSsidFromOutput(fallbackWifi.stdout);
    }

    const cleanSetting = (val: string) => {
      const v = val.trim();
      return !v || v === 'null' ? null : v;
    };

    const usersSummary =
      users.length > 0
        ? `${users.length} (${users
            .map((u) =>
              u.type === 'primary'
                ? 'Principal'
                : u.type === 'work'
                  ? 'Trabalho'
                  : u.type === 'private'
                    ? 'Espaço Privado'
                    : u.name,
            )
            .join(' + ')})`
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
        appsBytes,
        mediaBytes,
        otherBytes,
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
        wifiSsid,
        ipAddress: ipMatch ? ipMatch[1] : devSummary?.ipAddress || null,
        privateDnsMode: cleanSetting(dnsModeRes.stdout),
        privateDnsSpecifier: cleanSetting(dnsSpecRes.stdout),
      },
    };
  }

  async listUsers(serial: string): Promise<AndroidUser[]> {
    const [res, dumpsysRes, curRes] = await Promise.all([
      this.runShell(serial, ['pm', 'list', 'users'], 10000),
      this.runShell(serial, ['dumpsys', 'user'], 10000),
      this.runShell(serial, ['am', 'get-current-user'], 5000),
    ]);
    if (res.exitCode !== 0) return [];
    const curMatch = curRes.stdout.trim().match(/^\d+$/);
    const currentUserId = curMatch ? Number(curMatch[0]) : null;
    const base = parseUsersOutput(res.stdout, currentUserId);
    return enrichUsersWithDumpsysUser(base, dumpsysRes.stdout, currentUserId);
  }

  async getCurrentUser(serial: string): Promise<number | null> {
    const res = await this.runShell(serial, ['am', 'get-current-user'], 5000);
    const m = res.stdout.trim().match(/^\d+$/);
    return m ? Number(m[0]) : null;
  }

  async getMaxUsers(serial: string): Promise<number | null> {
    const res = await this.runShell(serial, ['pm', 'get-max-users'], 5000);
    const m = res.stdout.match(/Maximum supported users:\s*(\d+)/i);
    return m ? Number(m[1]) : null;
  }

  async createUser(
    serial: string,
    name: string,
    profileType: 'secondary' | 'managed' | 'restricted' | 'guest' | 'private' = 'secondary',
  ): Promise<ExecResult> {
    const trimmed = name.trim();
    if (!isSafeUserName(trimmed)) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Nome de usuário inválido (1-40 caracteres alfanuméricos, espaços, _ . -).',
      };
    }
    const args = ['pm', 'create-user'];
    if (profileType === 'managed') {
      args.push('--profileOf', '0', '--managed');
    } else if (profileType === 'private') {
      args.push('--profileOf', '0', '--user-type', 'android.os.usertype.profile.PRIVATE');
    } else if (profileType === 'restricted') {
      args.push('--restricted');
    } else if (profileType === 'guest') {
      args.push('--guest');
    }
    args.push(quotePosixShellArg(trimmed));
    return this.runShell(serial, args, 15000);
  }

  async removeUser(serial: string, userId: number): Promise<ExecResult> {
    if (!Number.isInteger(userId) || userId <= 0) {
      return { exitCode: 1, stdout: '', stderr: 'Não é permitido remover o usuário principal (ID 0).' };
    }
    return this.runShell(serial, ['pm', 'remove-user', String(userId)], 15000);
  }

  async switchUser(serial: string, userId: number): Promise<ExecResult> {
    if (!Number.isInteger(userId) || userId < 0) {
      return { exitCode: 1, stdout: '', stderr: 'ID de usuário inválido.' };
    }
    return this.runShell(serial, ['am', 'switch-user', String(userId)], 15000);
  }

  async startUser(serial: string, userId: number): Promise<ExecResult> {
    if (!Number.isInteger(userId) || userId < 0) {
      return { exitCode: 1, stdout: '', stderr: 'ID de usuário inválido.' };
    }
    return this.runShell(serial, ['am', 'start-user', String(userId)], 15000);
  }

  async stopUser(serial: string, userId: number): Promise<ExecResult> {
    if (!Number.isInteger(userId) || userId <= 0) {
      return { exitCode: 1, stdout: '', stderr: 'Não é possível parar o usuário principal (ID 0).' };
    }
    return this.runShell(serial, ['am', 'stop-user', String(userId)], 15000);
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
    const [res, pathRes] = await Promise.all([
      this.runShell(serial, ['dumpsys', 'package', packageName], 15000),
      this.runShell(serial, ['pm', 'path', packageName], 6000),
    ]);
    const info: Record<string, string> = {};
    const verName = res.stdout.match(/versionName=([^\s]+)/);
    const verCode = res.stdout.match(/versionCode=(\d+)/);
    const targetSdk = res.stdout.match(/targetSdk=(\d+)/);
    const minSdk = res.stdout.match(/minSdk=(\d+)/);
    const uid = res.stdout.match(/userId=(\d+)/);
    const installer = res.stdout.match(/installerPackageName=([^\s]+)/);
    const codePath = res.stdout.match(/codePath=([^\s]+)/);
    const firstInstall = res.stdout.match(/firstInstallTime=([^\r\n]+)/);
    const lastUpdate = res.stdout.match(/lastUpdateTime=([^\r\n]+)/);
    if (verName) info.versionName = verName[1];
    if (verCode) info.versionCode = verCode[1];
    if (targetSdk) info.targetSdk = targetSdk[1];
    if (minSdk) info.minSdk = minSdk[1];
    if (uid) info.uid = uid[1];
    if (installer) info.installer = installer[1];
    if (codePath) info.codePath = codePath[1];
    if (firstInstall) info.firstInstallTime = firstInstall[1].trim();
    if (lastUpdate) info.lastUpdateTime = lastUpdate[1].trim();

    const apkPaths = pathRes.stdout
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^package:/, ''))
      .filter((p) => p.startsWith('/'));
    if (apkPaths.length > 0) {
      info.splitCount = String(Math.max(0, apkPaths.length - 1));
      const statRes = await this.runShell(
        serial,
        ['stat', '-c', '%s', ...apkPaths.map((p) => quotePosixShellArg(p))],
        6000,
      );
      if (statRes.exitCode === 0 && statRes.stdout.trim()) {
        const totalSize = statRes.stdout
          .split(/\r?\n/)
          .map((n) => Number(n.trim()))
          .filter((n) => Number.isFinite(n) && n > 0)
          .reduce((acc, n) => acc + n, 0);
        if (totalSize > 0) info.apkSizeBytes = String(totalSize);
      }
    }
    return info;
  }

  async openAppSettings(serial: string, packageName: string, userId = 0): Promise<ExecResult> {
    if (!isValidPackageName(packageName)) {
      return { exitCode: 1, stdout: '', stderr: 'Nome de pacote inválido.' };
    }
    const uid = Number.isInteger(userId) && userId >= 0 ? userId : 0;
    return this.runShell(
      serial,
      [
        'am',
        'start',
        '--user',
        String(uid),
        '-a',
        'android.settings.APPLICATION_DETAILS_SETTINGS',
        '-d',
        `package:${packageName}`,
      ],
      10000,
    );
  }

  async launchApp(serial: string, packageName: string, userId = 0): Promise<ExecResult> {
    if (!isValidPackageName(packageName)) {
      return { exitCode: 1, stdout: '', stderr: 'Nome de pacote inválido.' };
    }
    const uid = Number.isInteger(userId) && userId >= 0 ? userId : 0;
    const resolved = await this.runShell(
      serial,
      ['cmd', 'package', 'resolve-activity', '--brief', packageName],
      8000,
    );
    const lines = resolved.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('priority=') && l.includes('/'));
    const component = lines[lines.length - 1];
    if (component && /^[a-zA-Z0-9._/$]+$/.test(component)) {
      return this.runShell(serial, ['am', 'start', '--user', String(uid), '-n', component], 10000);
    }
    return this.runShell(
      serial,
      ['monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1'],
      10000,
    );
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
    const uid = Number.isInteger(userId) && userId >= 0 ? userId : 0;
    const action = grant ? 'grant' : 'revoke';
    return this.runShell(serial, ['pm', action, '--user', String(uid), packageName, permission], 10000);
  }

  async getAppOps(serial: string, packageName: string, userId = 0): Promise<AppOpInfo[]> {
    if (!isValidPackageName(packageName)) return [];
    const uid = Number.isInteger(userId) && userId >= 0 ? userId : 0;
    const args = uid > 0 ? ['appops', 'get', '--user', String(uid), packageName] : ['appops', 'get', packageName];
    const res = await this.runShell(serial, args, 10000);
    if (res.exitCode !== 0 && !res.stdout) return [];
    return parseAppOpsOutput(res.stdout);
  }

  async setAppOp(
    serial: string,
    packageName: string,
    op: string,
    mode: string,
    userId = 0,
  ): Promise<ExecResult> {
    const cleanOp = op.trim().toUpperCase();
    const cleanMode = mode.trim().toLowerCase();
    const allowedModes = new Set(['allow', 'ignore', 'deny', 'default', 'foreground']);
    if (!isValidPackageName(packageName) || !/^[A-Z0-9_]{2,80}$/.test(cleanOp) || !allowedModes.has(cleanMode)) {
      return { exitCode: 1, stdout: '', stderr: 'Parâmetros de AppOp inválidos.' };
    }
    const uid = Number.isInteger(userId) && userId >= 0 ? userId : 0;
    return this.runShell(
      serial,
      ['appops', 'set', '--user', String(uid), packageName, cleanOp, cleanMode],
      10000,
    );
  }

  async listProcesses(serial: string): Promise<RunningProcess[]> {
    const [res, topRes] = await Promise.all([
      this.runShell(serial, ['ps', '-A', '-o', 'USER,PID,VSZ,RSS,S,NAME'], 10000),
      this.runShell(serial, ['top', '-b', '-n', '1', '-o', 'PID,%CPU'], 6000),
    ]);
    if (res.exitCode !== 0) return [];
    const cpuByPid = new Map<number, number>();
    if (topRes.stdout) {
      for (const line of topRes.stdout.split(/\r?\n/)) {
        const m = line.trim().match(/^(\d+)\s+([\d.]+)/);
        if (m) {
          const pid = Number(m[1]);
          const cpu = Number(m[2]);
          if (!Number.isNaN(pid) && !Number.isNaN(cpu)) {
            cpuByPid.set(pid, cpu);
          }
        }
      }
    }
    return parsePsOutput(res.stdout)
      .map((p) => {
        const pkgBase = p.packageName.split(':')[0];
        const ess = isEssentialPackage(pkgBase);
        return {
          ...p,
          userId: parseUserIdFromPsUser(p.user),
          isEssential: ess.essential,
          essentialReason: ess.reason,
          ...(cpuByPid.has(p.pid) ? { cpuPercent: cpuByPid.get(p.pid) } : {}),
        };
      })
      .sort((a, b) => b.rssKb - a.rssKb);
  }

  async listRunningServices(serial: string): Promise<RunningServiceInfo[]> {
    const res = await this.runShell(serial, ['dumpsys', 'activity', 'services'], 15000);
    if (res.exitCode !== 0 && !res.stdout) return [];
    return parseRunningServicesOutput(res.stdout);
  }

  async getTopActivity(serial: string): Promise<string | null> {
    const res = await this.runShell(serial, ['dumpsys', 'activity', 'activities'], 10000);
    if (!res.stdout) return null;
    for (const line of res.stdout.split(/\r?\n/)) {
      if (/(?:topResumedActivity|mResumedActivity|ResumedActivity):/i.test(line)) {
        return line.trim();
      }
    }
    return null;
  }

  async forceStopApp(serial: string, packageName: string, userId = 0): Promise<ExecResult> {
    if (!isValidPackageName(packageName)) {
      return { exitCode: 1, stdout: '', stderr: 'Nome de pacote inválido.' };
    }
    const uid = Number.isInteger(userId) && userId >= 0 ? userId : 0;
    return this.runShell(serial, ['am', 'force-stop', '--user', String(uid), packageName], 10000);
  }

  async getStorageVolumes(serial: string): Promise<StorageVolumeInfo[]> {
    const [smRes, dfRes] = await Promise.all([
      this.runShell(serial, ['sm', 'list-volumes'], 6000),
      this.runShell(serial, ['df', '-k'], 6000),
    ]);
    return parseStorageVolumesOutput(smRes.stdout, dfRes.stdout);
  }

  async listFiles(serial: string, androidDir: string, userId = 0): Promise<AndroidFileEntry[]> {
    const check = validateSafeAndroidPath(androidDir, userId);
    if (!check.ok) {
      throw new Error(check.reason || 'Caminho inválido no dispositivo Android.');
    }
    const res = await this.runShell(serial, ['ls', '-la', quotePosixShellArg(check.path)], 12000);
    if (res.exitCode !== 0 && !res.stdout) {
      throw new Error(res.stderr || 'Não foi possível listar o diretório.');
    }
    return parseLsOutput(res.stdout, check.path);
  }

  async mkdirAndroid(serial: string, androidDir: string, userId = 0): Promise<ExecResult> {
    const check = validateSafeAndroidPath(androidDir, userId);
    if (!check.ok) {
      return { exitCode: 1, stdout: '', stderr: check.reason || 'Caminho inválido.' };
    }
    return this.runShell(serial, ['mkdir', '-p', quotePosixShellArg(check.path)], 8000);
  }

  async existsAndroidPath(serial: string, remotePath: string, userId = 0): Promise<boolean> {
    const check = validateSafeAndroidPath(remotePath, userId);
    if (!check.ok) return false;
    const res = await this.runShell(serial, ['test', '-e', quotePosixShellArg(check.path)], 5000);
    return res.exitCode === 0;
  }

  async probeAndValidateRemotePath(
    serial: string,
    rawPath: string,
    opts: { destructive: boolean; userId?: number; requireParentExists?: boolean },
  ): Promise<
    | {
        ok: true;
        safePath: string;
        realParent: string;
        realTarget: string | null;
        exists: boolean;
        isSymlink: boolean;
        linkRaw: string;
      }
    | { ok: false; reason: string }
  > {
    const userId = opts.userId ?? 0;
    const localCheck = opts.destructive
      ? validateDestructiveAndroidPath(rawPath, userId)
      : validateSafeAndroidPath(rawPath, userId);
    if (!localCheck.ok) {
      return { ok: false, reason: localCheck.reason || 'Caminho Android protegido ou inválido.' };
    }

    const safeNormalized = localCheck.path;
    const quoted = quotePosixShellArg(safeNormalized);

    const probeScript = [
      `T=${quoted}`,
      'P=$(dirname -- "$T")',
      'if [ -e "$P" ]; then echo "PARENT_EXISTS=1"; else echo "PARENT_EXISTS=0"; fi',
      'if [ -e "$T" ]; then echo "EXISTS=1"; else echo "EXISTS=0"; fi',
      'if [ -L "$T" ]; then echo "IS_SYMLINK=1"; else echo "IS_SYMLINK=0"; fi',
      'R_P=$(readlink -f -- "$P" 2>/dev/null || realpath -- "$P" 2>/dev/null || true)',
      'R_T=$(readlink -f -- "$T" 2>/dev/null || realpath -- "$T" 2>/dev/null || true)',
      'R_L=$(readlink -- "$T" 2>/dev/null || true)',
      'echo "REAL_PARENT=$R_P"',
      'echo "REAL_TARGET=$R_T"',
      'echo "LINK_RAW=$R_L"',
      'echo "PROBE_OK=1"',
    ].join('; ');

    const probe = await this.runShell(serial, ['sh', '-c', quotePosixShellArg(probeScript)], 8000);
    if (probe.timedOut) {
      return {
        ok: false,
        reason: 'Operação bloqueada: timeout ao validar caminho efetivo no dispositivo Android.',
      };
    }
    if (probe.exitCode !== 0 || !probe.stdout.trim()) {
      return {
        ok: false,
        reason: `Operação bloqueada: falha ao inspecionar caminho efetivo (${probe.stderr || 'sem resposta válida'}).`,
      };
    }

    const kv: Record<string, string> = {};
    for (const line of probe.stdout.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx > 0) {
        kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
    }

    if (kv.PROBE_OK !== '1' || !kv.REAL_PARENT) {
      return {
        ok: false,
        reason: 'Operação bloqueada: resolução do diretório pai efetivo retornou dados insuficientes.',
      };
    }

    if (opts.requireParentExists !== false && kv.PARENT_EXISTS !== '1') {
      return {
        ok: false,
        reason: 'Operação bloqueada: diretório pai inexistente ou inacessível no dispositivo.',
      };
    }

    const realParentCheck = validateSafeAndroidPath(kv.REAL_PARENT, userId);
    if (!realParentCheck.ok) {
      return {
        ok: false,
        reason: `Operação bloqueada: diretório pai efetivo inválido (${kv.REAL_PARENT}).`,
      };
    }

    // Validate intermediate ancestors up to realParent
    const effectiveFromParent = path.posix.join(realParentCheck.path, path.posix.basename(safeNormalized));
    const validator = opts.destructive ? validateDestructiveAndroidPath : validateSafeAndroidPath;
    const parentEffectiveCheck = validator(effectiveFromParent, userId);
    if (!parentEffectiveCheck.ok) {
      return {
        ok: false,
        reason: `Operação bloqueada: o caminho pai resolve para destino protegido (${effectiveFromParent}).`,
      };
    }

    const exists = kv.EXISTS === '1';
    const isSymlink = kv.IS_SYMLINK === '1';

    if (isSymlink) {
      if (!kv.LINK_RAW) {
        return {
          ok: false,
          reason: 'Operação bloqueada: não foi possível resolver o destino do link simbólico.',
        };
      }
      const resolvedRawLink = kv.LINK_RAW.startsWith('/')
        ? kv.LINK_RAW
        : path.posix.resolve(realParentCheck.path, kv.LINK_RAW);
      const linkCheck = validator(resolvedRawLink, userId);
      if (!linkCheck.ok) {
        return {
          ok: false,
          reason: `Operação bloqueada: link simbólico aponta para caminho protegido (${kv.LINK_RAW}).`,
        };
      }
    }

    if (exists && !kv.REAL_TARGET) {
      return {
        ok: false,
        reason: 'Operação bloqueada: caminho existente não retornou destino real após resolução.',
      };
    }

    if (kv.REAL_TARGET) {
      const targetCheck = validator(kv.REAL_TARGET, userId);
      if (!targetCheck.ok) {
        return {
          ok: false,
          reason: `Operação bloqueada: o destino efetivo resolve para caminho protegido (${kv.REAL_TARGET}).`,
        };
      }
    }

    return {
      ok: true,
      safePath: safeNormalized,
      realParent: realParentCheck.path,
      realTarget: kv.REAL_TARGET || null,
      exists,
      isSymlink,
      linkRaw: kv.LINK_RAW || '',
    };
  }

  async renameAndroid(
    serial: string,
    oldPath: string,
    newPath: string,
    opts?: { overwrite?: boolean; userId?: number },
  ): Promise<ExecResult> {
    const userId = opts?.userId ?? 0;
    const oldProbe = await this.probeAndValidateRemotePath(serial, oldPath, { destructive: true, userId });
    if (!oldProbe.ok) {
      return { exitCode: 1, stdout: '', stderr: oldProbe.reason };
    }
    const newProbe = await this.probeAndValidateRemotePath(serial, newPath, { destructive: true, userId });
    if (!newProbe.ok) {
      return { exitCode: 1, stdout: '', stderr: newProbe.reason };
    }
    if ((newProbe.exists || newProbe.isSymlink) && !opts?.overwrite) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Destino já existe no dispositivo. Confirme a sobrescrita antes de mover ou renomear.',
      };
    }
    if (newProbe.isSymlink) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Operação bloqueada: não é permitido sobrescrever diretamente um link simbólico.',
      };
    }

    const oldQ = quotePosixShellArg(oldProbe.safePath);
    const newQ = quotePosixShellArg(newProbe.safePath);
    const expOldParentQ = quotePosixShellArg(oldProbe.realParent);
    const expNewParentQ = quotePosixShellArg(newProbe.realParent);
    const overwriteGuard = opts?.overwrite ? '' : 'if [ -e "$D" ] || [ -L "$D" ]; then echo "COLLISION" >&2; exit 43; fi; ';

    const guardedMv = [
      `S=${oldQ}`,
      `D=${newQ}`,
      'SP=$(dirname -- "$S")',
      'DP=$(dirname -- "$D")',
      'RSP=$(readlink -f -- "$SP" 2>/dev/null || realpath -- "$SP" 2>/dev/null || true)',
      'RDP=$(readlink -f -- "$DP" 2>/dev/null || realpath -- "$DP" 2>/dev/null || true)',
      `if [ "$RSP" != ${expOldParentQ} ] || [ "$RDP" != ${expNewParentQ} ]; then echo "RACE_DETECTED" >&2; exit 42; fi`,
      `${overwriteGuard}mv -- "$S" "$D"`,
    ].join('; ');

    return this.runShell(serial, ['sh', '-c', quotePosixShellArg(guardedMv)], 10000);
  }

  async copyAndroid(
    serial: string,
    srcPath: string,
    destPath: string,
    opts?: { overwrite?: boolean; userId?: number },
  ): Promise<ExecResult> {
    const userId = opts?.userId ?? 0;
    const srcProbe = await this.probeAndValidateRemotePath(serial, srcPath, { destructive: false, userId });
    if (!srcProbe.ok) {
      return { exitCode: 1, stdout: '', stderr: srcProbe.reason };
    }
    const destProbe = await this.probeAndValidateRemotePath(serial, destPath, { destructive: true, userId });
    if (!destProbe.ok) {
      return { exitCode: 1, stdout: '', stderr: destProbe.reason };
    }
    if ((destProbe.exists || destProbe.isSymlink) && !opts?.overwrite) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Destino já existe no dispositivo. Confirme a sobrescrita antes de copiar.',
      };
    }
    if (destProbe.isSymlink) {
      return {
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: 'Operação bloqueada: não é permitido copiar sobrescrevendo um link simbólico.',
      } as ExecResult;
    }

    const srcQ = quotePosixShellArg(srcProbe.safePath);
    const destQ = quotePosixShellArg(destProbe.safePath);
    const expSrcParentQ = quotePosixShellArg(srcProbe.realParent);
    const expDestParentQ = quotePosixShellArg(destProbe.realParent);
    const overwriteGuard = opts?.overwrite ? '' : 'if [ -e "$D" ] || [ -L "$D" ]; then echo "COLLISION" >&2; exit 43; fi; ';

    const guardedCp = [
      `S=${srcQ}`,
      `D=${destQ}`,
      'SP=$(dirname -- "$S")',
      'DP=$(dirname -- "$D")',
      'RSP=$(readlink -f -- "$SP" 2>/dev/null || realpath -- "$SP" 2>/dev/null || true)',
      'RDP=$(readlink -f -- "$DP" 2>/dev/null || realpath -- "$DP" 2>/dev/null || true)',
      `if [ "$RSP" != ${expSrcParentQ} ] || [ "$RDP" != ${expDestParentQ} ]; then echo "RACE_DETECTED" >&2; exit 42; fi`,
      `${overwriteGuard}cp -r -- "$S" "$D"`,
    ].join('; ');

    return this.runShell(serial, ['sh', '-c', quotePosixShellArg(guardedCp)], 25000);
  }

  async getFileChecksum(serial: string, remotePath: string, userId = 0): Promise<{ md5: string | null; sha256: string | null }> {
    const check = validateSafeAndroidPath(remotePath, userId);
    if (!check.ok) {
      throw new Error(check.reason || 'Caminho inválido.');
    }
    const quoted = quotePosixShellArg(check.path);
    const [md5Res, shaRes] = await Promise.all([
      this.runShell(serial, ['md5sum', quoted], 15000),
      this.runShell(serial, ['sha256sum', quoted], 15000),
    ]);
    const md5Token = md5Res.stdout.trim().split(/\s+/)[0];
    const shaToken = shaRes.stdout.trim().split(/\s+/)[0];
    return {
      md5: md5Token && /^[a-f0-9]{32}$/i.test(md5Token) ? md5Token : null,
      sha256: shaToken && /^[a-f0-9]{64}$/i.test(shaToken) ? shaToken : null,
    };
  }

  async previewTextFile(
    serial: string,
    remotePath: string,
    maxBytes = 65536,
    userId = 0,
  ): Promise<{ content: string; truncated: boolean }> {
    const check = validateSafeAndroidPath(remotePath, userId);
    if (!check.ok) {
      throw new Error(check.reason || 'Caminho inválido.');
    }
    const bytes = Math.min(Math.max(1024, Math.floor(maxBytes)), 262144);
    const res = await this.runShell(
      serial,
      ['head', '-c', String(bytes + 1), quotePosixShellArg(check.path)],
      10000,
    );
    if (res.exitCode !== 0 && !res.stdout) {
      throw new Error(res.stderr || 'Não foi possível ler o conteúdo do arquivo.');
    }
    const buf = Buffer.from(res.stdout, 'utf-8');
    const truncated = buf.length > bytes;
    const content = truncated ? buf.subarray(0, bytes).toString('utf-8') : res.stdout;
    return { content, truncated };
  }

  async deleteAndroidPath(serial: string, targetPath: string, userId = 0): Promise<ExecResult> {
    const probed = await this.probeAndValidateRemotePath(serial, targetPath, { destructive: true, userId });
    if (!probed.ok) {
      return { exitCode: 1, stdout: '', stderr: probed.reason };
    }

    const quotedTarget = quotePosixShellArg(probed.safePath);
    const expParentQ = quotePosixShellArg(probed.realParent);
    const symlinkGuard = probed.isSymlink
      ? `if [ ! -L "$T" ]; then echo "RACE_DETECTED" >&2; exit 42; fi; L_NOW=$(readlink -- "$T" 2>/dev/null || true); if [ "$L_NOW" != ${quotePosixShellArg(probed.linkRaw)} ]; then echo "RACE_DETECTED" >&2; exit 42; fi`
      : 'if [ -L "$T" ]; then echo "RACE_DETECTED" >&2; exit 42; fi';

    const guardedRm = [
      `T=${quotedTarget}`,
      'P=$(dirname -- "$T")',
      'R_P_NOW=$(readlink -f -- "$P" 2>/dev/null || realpath -- "$P" 2>/dev/null || true)',
      `if [ "$R_P_NOW" != ${expParentQ} ]; then echo "RACE_DETECTED" >&2; exit 42; fi`,
      symlinkGuard,
      'rm -rf -- "$T"',
    ].join('; ');

    return this.runShell(serial, ['sh', '-c', quotePosixShellArg(guardedRm)], 15000);
  }

  async pullFile(serial: string, androidPath: string, localDestPath: string, userId = 0): Promise<ExecResult> {
    const check = validateSafeAndroidPath(androidPath, userId);
    if (!check.ok) {
      return { exitCode: 1, stdout: '', stderr: check.reason || 'Caminho remoto inválido.' };
    }
    fs.mkdirSync(path.dirname(localDestPath), { recursive: true });
    return this.runDeviceAdb(serial, ['pull', check.path, localDestPath], 120000);
  }

  async pushFile(
    serial: string,
    localSrcPath: string,
    androidDestPath: string,
    opts?: { overwrite?: boolean; userId?: number },
  ): Promise<ExecResult> {
    const userId = opts?.userId ?? 0;
    const destProbe = await this.probeAndValidateRemotePath(serial, androidDestPath, { destructive: true, userId });
    if (!destProbe.ok) {
      return { exitCode: 1, stdout: '', stderr: destProbe.reason };
    }
    if ((destProbe.exists || destProbe.isSymlink) && !opts?.overwrite) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Arquivo de destino já existe no dispositivo. Confirme a sobrescrita.',
      };
    }
    if (destProbe.isSymlink) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Operação bloqueada: não é permitido enviar arquivo sobrescrevendo link simbólico.',
      };
    }
    return this.runDeviceAdb(serial, ['push', localSrcPath, destProbe.safePath], 120000);
  }

  async analyzeStorage(
    serial: string,
    basePath = '/sdcard',
    minLargeMb = 25,
    userId = 0,
    minAgeDays = 90,
  ): Promise<StorageAnalysisResult> {
    const check = validateSafeAndroidPath(basePath, userId);
    const scanRoot = check.ok ? check.path : getUserStorageBase(userId);
    const quotedRoot = quotePosixShellArg(scanRoot);
    const minBytes = Math.max(1, minLargeMb) * 1024 * 1024;
    const ageCutoffMs = Date.now() - Math.max(1, minAgeDays) * 24 * 3600 * 1000;
    const limitations: string[] = [];

    // Directory usage top-level
    const duRes = await this.runShell(serial, ['du', '-d', '1', '-k', quotedRoot], 20000);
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

    // List files with size + timestamp + path using toybox find + stat
    const findRes = await this.runShell(
      serial,
      ['find', quotedRoot, '-maxdepth', '5', '-type', 'f', '-exec', 'stat', '-c', '%s|%Y|%n', '{}', '+'],
      35000,
    );

    const largeFiles: LargeFileItem[] = [];
    const oldFiles: LargeFileItem[] = [];
    const categoryTotals = new Map<string, { count: number; totalBytes: number }>();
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
        const mtimeMs = !Number.isNaN(mtimeSec) && mtimeSec > 0 ? mtimeSec * 1000 : 0;
        const modifiedAt = mtimeMs > 0 ? new Date(mtimeMs).toISOString() : '';
        const ext = path.posix.extname(name).toLowerCase();

        const cat = categorizeFileExtension(ext);
        const prevCat = categoryTotals.get(cat) || { count: 0, totalBytes: 0 };
        prevCat.count += 1;
        prevCat.totalBytes += sizeBytes;
        categoryTotals.set(cat, prevCat);

        if (sizeBytes >= minBytes) {
          largeFiles.push({ path: filePath, name, sizeBytes, modifiedAt, extension: ext });
        }

        if (mtimeMs > 0 && mtimeMs < ageCutoffMs && sizeBytes >= 128 * 1024) {
          oldFiles.push({ path: filePath, name, sizeBytes, modifiedAt, extension: ext });
        }

        if (sizeBytes >= 64 * 1024) {
          const key = `${sizeBytes}:${name.toLowerCase()}`;
          const list = bySizeAndName.get(key) || [];
          list.push({ path: filePath, name, sizeBytes, modifiedAt });
          bySizeAndName.set(key, list);
        }
      }
    } else {
      limitations.push('Algumas pastas protegidas (Android/data ou Android/obb no Android 11+) ou ausência do utilitário stat podem restringir a listagem completa.');
    }

    largeFiles.sort((a, b) => b.sizeBytes - a.sizeBytes);
    oldFiles.sort((a, b) => b.sizeBytes - a.sizeBytes);

    const categoryBreakdown: StorageCategorySummary[] = Array.from(categoryTotals.entries())
      .map(([category, v]) => ({ category, count: v.count, totalBytes: v.totalBytes }))
      .sort((a, b) => b.totalBytes - a.totalBytes);

    // Verify candidate duplicate groups via SHA-256 first, falling back to MD5 if unavailable
    const candidateGroups = Array.from(bySizeAndName.entries()).filter(([, items]) => items.length >= 2);
    const MAX_HASHED_GROUPS = 40;
    const duplicatesTruncated = candidateGroups.length > MAX_HASHED_GROUPS;
    let duplicatesHashedWith: StorageAnalysisResult['duplicatesHashedWith'] = 'size_name';
    const duplicateGroups: DuplicateGroup[] = [];

    for (const [, items] of candidateGroups.slice(0, MAX_HASHED_GROUPS)) {
      const verifiedByHash = new Map<string, typeof items>();
      for (const item of items.slice(0, 8)) {
        const quotedItem = quotePosixShellArg(item.path);
        const shaRes = await this.runShell(serial, ['sha256sum', quotedItem], 8000);
        const shaToken = shaRes.stdout.trim().split(/\s+/)[0];
        let hash: string | null = null;
        if (shaToken && /^[a-f0-9]{64}$/i.test(shaToken)) {
          hash = shaToken;
          duplicatesHashedWith = 'sha256';
        } else {
          const md5Res = await this.runShell(serial, ['md5sum', quotedItem], 8000);
          const md5Token = md5Res.stdout.trim().split(/\s+/)[0];
          if (md5Token && /^[a-f0-9]{32}$/i.test(md5Token)) {
            hash = md5Token;
            if (duplicatesHashedWith !== 'sha256') duplicatesHashedWith = 'md5';
          }
        }
        if (hash) {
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
    }

    duplicateGroups.sort((a, b) => b.totalWastedBytes - a.totalWastedBytes);

    if (duplicatesTruncated) {
      limitations.push(`Verificação por hash aplicada aos primeiros ${MAX_HASHED_GROUPS} grupos candidatos de duplicidade (${candidateGroups.length} encontrados no total).`);
    }
    if (scanRoot === '/sdcard' || scanRoot.startsWith('/storage/emulated/')) {
      limitations.push('Pastas internas /data/data requerem root; a análise abrange o armazenamento compartilhado acessível ao ADB.');
    }

    return {
      scannedPath: scanRoot,
      totalScannedFiles,
      directories,
      largeFiles: largeFiles.slice(0, 200),
      oldFiles: oldFiles.slice(0, 150),
      categoryBreakdown,
      duplicateGroups: duplicateGroups.slice(0, 100),
      duplicatesHashedWith,
      duplicatesTruncated,
      limitations,
    };
  }

  async scanCleanableItems(serial: string, userId = 0): Promise<CleanableCategory[]> {
    const categories: CleanableCategory[] = [];
    const MAX_TRACKED_PATHS = 5000;
    const base = getUserStorageBase(userId);
    const quotedBase = quotePosixShellArg(base);

    const scanFolder = async (
      id: string,
      label: string,
      description: string,
      findArgs: string[],
      type: CleanableCategory['type'],
      pathOrScope: string,
      note?: string,
    ) => {
      const res = await this.runShell(serial, findArgs, 15000);
      const lines = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      let totalBytes = 0;
      const allPaths: string[] = [];
      for (const line of lines) {
        const sep = line.indexOf('|');
        if (sep > 0) {
          const sz = Number(line.slice(0, sep));
          const p = line.slice(sep + 1);
          if (!Number.isNaN(sz)) totalBytes += sz;
          if (p && allPaths.length < MAX_TRACKED_PATHS) allPaths.push(p);
        } else {
          if (allPaths.length < MAX_TRACKED_PATHS) allPaths.push(line);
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
        ...(note ? { note } : {}),
        samplePaths: allPaths.slice(0, 30),
        allPaths,
        truncated: lines.length > MAX_TRACKED_PATHS,
      });
    };

    await Promise.all([
      scanFolder(
        'thumbnails',
        'Miniaturas em Cache (.thumbnails)',
        'Arquivos de miniaturas gerados pela galeria que podem ser recriados automaticamente',
        ['find', quotePosixShellArg(`${base}/DCIM/.thumbnails`), quotePosixShellArg(`${base}/Pictures/.thumbnails`), '-type', 'f', '-exec', 'stat', '-c', '%s|%n', '{}', '+'],
        'thumbnails',
        `${base}/DCIM/.thumbnails`,
      ),
      scanFolder(
        'temp_logs',
        'Arquivos Temporários e Logs (.tmp, .log, .bak)',
        'Arquivos temporários residuais no armazenamento compartilhado',
        ['find', quotedBase, '-maxdepth', '4', '-type', 'f', '(', '-name', '*.tmp', '-o', '-name', '*.log', '-o', '-name', '*.bak', ')', '-exec', 'stat', '-c', '%s|%n', '{}', '+'],
        'temp',
        `${base}/**/*.tmp|log|bak`,
      ),
      scanFolder(
        'apk_leftovers',
        'Instaladores .apk Abandonados',
        'Pacotes instaladores (.apk) armazenados em Downloads ou pastas compartilhadas que ocupam espaço após instalação',
        ['find', quotedBase, '-maxdepth', '4', '-type', 'f', '-name', '*.apk', '-exec', 'stat', '-c', '%s|%n', '{}', '+'],
        'apk',
        `${base}/**/*.apk`,
        'Verifique a lista antes de confirmar caso mantenha instaladores offline intencionalmente.',
      ),
      scanFolder(
        'empty_dirs',
        'Pastas Vazias Residuais',
        'Diretórios vazios deixados por aplicativos desinstalados no armazenamento compartilhado',
        ['find', quotedBase, '-maxdepth', '3', '-type', 'd', '-empty'],
        'empty_dirs',
        `${base} (diretórios vazios)`,
      ),
    ]);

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
      brightness,
      brightnessMode,
      rotation,
      stayOn,
      showTouches,
      pointerLoc,
      fontScale,
      nightMode,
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
      this.runShell(serial, ['settings', 'get', 'system', 'screen_brightness']),
      this.runShell(serial, ['settings', 'get', 'system', 'screen_brightness_mode']),
      this.runShell(serial, ['settings', 'get', 'system', 'accelerometer_rotation']),
      this.runShell(serial, ['settings', 'get', 'global', 'stay_on_while_plugged_in']),
      this.runShell(serial, ['settings', 'get', 'system', 'show_touches']),
      this.runShell(serial, ['settings', 'get', 'system', 'pointer_location']),
      this.runShell(serial, ['settings', 'get', 'system', 'font_scale']),
      this.runShell(serial, ['cmd', 'uimode', 'night']),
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
    const nightMatch = nightMode.stdout.match(/Night mode:\s*(yes|no|auto)/i);

    return {
      windowAnimationScale: clean(winAnim),
      transitionAnimationScale: clean(transAnim),
      animatorDurationScale: clean(animDur),
      screenOffTimeoutMs: clean(screenOff),
      screenBrightness: clean(brightness),
      screenBrightnessMode: clean(brightnessMode),
      accelerometerRotation: clean(rotation),
      stayOnWhilePluggedIn: clean(stayOn),
      showTouches: clean(showTouches),
      pointerLocation: clean(pointerLoc),
      fontScale: clean(fontScale),
      nightMode: nightMatch ? nightMatch[1].toLowerCase() : null,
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

  async sendPowerKeyEvent(serial: string, action: 'power' | 'wakeup' | 'sleep'): Promise<ExecResult> {
    const keycode = action === 'wakeup' ? '224' : action === 'sleep' ? '223' : '26';
    return this.runShell(serial, ['input', 'keyevent', keycode], 8000);
  }

  async getDiagnostics(serial: string): Promise<DiagnosticReport> {
    const [overview, batRes, netRes, sensRes, dispRes, thermalRes, cpuRes, freqRes, wifiRes, btRes] = await Promise.all([
      this.getDeviceOverview(serial),
      this.runShell(serial, ['dumpsys', 'battery'], 8000),
      this.runShell(serial, ['ip', '-o', 'addr'], 8000),
      this.runShell(serial, ['dumpsys', 'sensorservice'], 10000),
      this.runShell(serial, ['dumpsys', 'display'], 10000),
      this.runShell(serial, ['sh', '-c', 'for z in /sys/class/thermal/thermal_zone*; do echo "$(cat $z/type 2>/dev/null)|$(cat $z/temp 2>/dev/null)"; done'], 8000),
      this.runShell(serial, ['cat', '/proc/cpuinfo'], 6000),
      this.runShell(serial, ['sh', '-c', 'cat /sys/devices/system/cpu/cpu*/cpufreq/scaling_cur_freq 2>/dev/null'], 5000),
      this.runShell(serial, ['cmd', 'wifi', 'status'], 6000),
      this.runShell(serial, ['dumpsys', 'bluetooth_manager'], 6000),
    ]);

    const batParsed = parseBatteryDumpsys(batRes.stdout);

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

    const cpuParsed = parseCpuInfoOutput(cpuRes.stdout);
    const frequenciesMhz = freqRes.stdout
      .split(/\r?\n/)
      .map((l) => Math.round(Number(l.trim()) / 1000))
      .filter((mhz) => !Number.isNaN(mhz) && mhz > 0);

    const wifiEnabled = /Wifi is enabled/i.test(wifiRes.stdout)
      ? true
      : /Wifi is disabled/i.test(wifiRes.stdout)
        ? false
        : null;
    const btEnabledMatch = btRes.stdout.match(/enabled:\s*(true|false)/i);
    const btNameMatch = btRes.stdout.match(/name:\s*([^\r\n]+)/i);

    return {
      generatedAt: new Date().toISOString(),
      overview,
      sensors,
      networkInterfaces: Array.from(ifMap.values()),
      thermalZones: thermalZones.slice(0, 20),
      batteryDetails: batParsed.rawMap,
      displayInfo: displayLines || 'Informações detalhadas de display indisponíveis neste dispositivo.',
      cpuInfo: {
        hardware: cpuParsed.hardware,
        cores: cpuParsed.cores,
        frequenciesMhz,
      },
      connectivity: {
        wifiEnabled,
        wifiSsid: parseWifiSsidFromOutput(wifiRes.stdout) || overview.network.wifiSsid,
        bluetoothEnabled: btEnabledMatch ? btEnabledMatch[1].toLowerCase() === 'true' : null,
        bluetoothName: btNameMatch ? btNameMatch[1].trim() : null,
      },
    };
  }

  async generateBugreport(serial: string, destFilePath: string): Promise<ExecResult> {
    fs.mkdirSync(path.dirname(destFilePath), { recursive: true });
    return this.runDeviceAdb(serial, ['bugreport', destFilePath], 180000);
  }

  async runAdbBackup(
    serial: string,
    destAbPath: string,
    opts: { apk?: boolean; shared?: boolean; all?: boolean; nosystem?: boolean; packages?: string[] },
  ): Promise<ExecResult> {
    const pkgs = (opts.packages || []).filter((p) => isValidPackageName(p));
    if (opts.packages && opts.packages.some((p) => !isValidPackageName(p))) {
      return { exitCode: 1, stdout: '', stderr: 'Um ou mais nomes de pacotes são inválidos.' };
    }
    fs.mkdirSync(path.dirname(destAbPath), { recursive: true });
    const args: string[] = ['backup', opts.apk ? '-apk' : '-noapk', opts.shared ? '-shared' : '-noshared'];
    if (opts.nosystem) args.push('-nosystem');
    if (opts.all || pkgs.length === 0) {
      args.push('-all');
    }
    args.push('-f', destAbPath, ...pkgs);
    return this.runDeviceAdb(serial, args, 300000);
  }

  async runAdbRestore(serial: string, abPath: string): Promise<ExecResult> {
    if (!fs.existsSync(abPath)) {
      return { exitCode: 1, stdout: '', stderr: 'Arquivo de backup (.ab) não encontrado.' };
    }
    return this.runDeviceAdb(serial, ['restore', abPath], 300000);
  }

  async pullDirectorySnapshot(
    serial: string,
    remoteDirs: string[],
    destRootDir: string,
  ): Promise<{ copiedDirs: string[]; errors: string[] }> {
    const safeDirs = remoteDirs.filter((d) => isSafeAndroidPath(d));
    fs.mkdirSync(destRootDir, { recursive: true });
    const copiedDirs: string[] = [];
    const errors: string[] = [];
    for (const remoteDir of safeDirs) {
      const checkRes = await this.runShell(serial, ['test', '-e', quotePosixShellArg(remoteDir)], 5000);
      if (checkRes.exitCode !== 0) continue;
      const folderName = path.posix.basename(remoteDir.replace(/\/+$/, '')) || 'root';
      const localSub = path.resolve(destRootDir, folderName);
      if (!localSub.startsWith(path.resolve(destRootDir) + path.sep)) continue;
      const pullRes = await this.runDeviceAdb(serial, ['pull', remoteDir, localSub], 180000);
      if (pullRes.exitCode === 0) {
        copiedDirs.push(remoteDir);
      } else {
        errors.push(`${remoteDir}: ${pullRes.stderr || pullRes.stdout || 'erro'}`);
      }
    }
    return { copiedDirs, errors };
  }

  async exportSettingsSnapshot(serial: string): Promise<Record<string, Record<string, string>>> {
    const parseSettingsLines = (out: string): Record<string, string> => {
      const rec: Record<string, string> = {};
      for (const line of out.split(/\r?\n/)) {
        const idx = line.indexOf('=');
        if (idx <= 0) continue;
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        if (/^[a-zA-Z0-9_.-]+$/.test(k)) {
          rec[k] = v;
        }
      }
      return rec;
    };

    const [globalRes, systemRes, secureRes] = await Promise.all([
      this.runShell(serial, ['settings', 'list', 'global'], 10000),
      this.runShell(serial, ['settings', 'list', 'system'], 10000),
      this.runShell(serial, ['settings', 'list', 'secure'], 10000),
    ]);

    return {
      global: parseSettingsLines(globalRes.stdout),
      system: parseSettingsLines(systemRes.stdout),
      secure: parseSettingsLines(secureRes.stdout),
    };
  }

  async restoreSettingsSnapshot(
    serial: string,
    snapshot: Partial<Record<'global' | 'system' | 'secure', Record<string, string>>>,
    allowedKeys?: Set<string>,
  ): Promise<{ applied: number; failed: number }> {
    const safeKeys =
      allowedKeys ||
      new Set([
        'window_animation_scale',
        'transition_animation_scale',
        'animator_duration_scale',
        'screen_off_timeout',
        'screen_brightness',
        'screen_brightness_mode',
        'accelerometer_rotation',
        'stay_on_while_plugged_in',
        'show_touches',
        'pointer_location',
        'font_scale',
        'private_dns_mode',
        'private_dns_specifier',
      ]);

    let applied = 0;
    let failed = 0;
    for (const ns of ['global', 'system', 'secure'] as const) {
      const entries = snapshot[ns];
      if (!entries) continue;
      for (const [k, v] of Object.entries(entries)) {
        if (!safeKeys.has(k) || !/^[a-zA-Z0-9_.-]+$/.test(k)) continue;
        if (typeof v !== 'string' || /[\x00-\x1f\x7f]/.test(v)) continue;
        const res = await this.runShell(
          serial,
          ['settings', 'put', ns, k, quotePosixShellArg(v)],
          8000,
        );
        if (res.exitCode === 0) applied++;
        else failed++;
      }
    }
    return { applied, failed };
  }

  writeBackupManifest(
    exportDir: string,
    backupId: string,
    manifest: {
      deviceSerial?: string;
      deviceModel?: string;
      userId?: number;
      sha256?: string;
      packages?: string[];
      notes?: string;
    },
  ): void {
    const manifestsDir = path.resolve(exportDir, 'backups', '.manifests');
    fs.mkdirSync(manifestsDir, { recursive: true });
    const safeId = path.basename(backupId).replace(/[^a-zA-Z0-9._-]/g, '_');
    const target = path.resolve(manifestsDir, `${safeId}.json`);
    if (!target.startsWith(manifestsDir + path.sep)) return;
    fs.writeFileSync(target, JSON.stringify(manifest, null, 2), 'utf-8');
  }

  computeFileSha256(filePath: string): string | undefined {
    try {
      const hash = crypto.createHash('sha256');
      hash.update(fs.readFileSync(filePath));
      return hash.digest('hex');
    } catch {
      return undefined;
    }
  }

  listExportedApks(exportDir: string): ExportedApkEntry[] {
    const apksDir = path.resolve(exportDir, 'apks');
    if (!fs.existsSync(apksDir)) return [];
    const results: ExportedApkEntry[] = [];
    for (const entry of fs.readdirSync(apksDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isValidPackageName(entry.name)) continue;
      const pkgDir = path.join(apksDir, entry.name);
      const files = fs
        .readdirSync(pkgDir, { withFileTypes: true })
        .filter((f) => f.isFile() && f.name.toLowerCase().endsWith('.apk'))
        .map((f) => f.name)
        .sort((a, b) => (a === 'base.apk' ? -1 : b === 'base.apk' ? 1 : a.localeCompare(b)));
      if (files.length === 0) continue;
      let totalBytes = 0;
      let latestMtime = 0;
      for (const fileName of files) {
        const st = fs.statSync(path.join(pkgDir, fileName));
        totalBytes += st.size;
        if (st.mtimeMs > latestMtime) latestMtime = st.mtimeMs;
      }
      results.push({
        packageName: entry.name,
        files,
        totalBytes,
        updatedAt: new Date(latestMtime || Date.now()).toISOString(),
      });
    }
    return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  listLocalBackups(exportDir: string): BackupArchiveInfo[] {
    const backupsDir = path.resolve(exportDir, 'backups');
    if (!fs.existsSync(backupsDir)) return [];
    const manifestsDir = path.resolve(backupsDir, '.manifests');
    const results: BackupArchiveInfo[] = [];

    const apksRoot = path.resolve(exportDir, 'apks');
    if (fs.existsSync(apksRoot)) {
      const exported = this.listExportedApks(exportDir);
      if (exported.length > 0) {
        results.push({
          id: 'exported-apks-library',
          name: `Biblioteca de APKs Exportados (${exported.length} pacote(s))`,
          kind: 'apk_bundle',
          path: apksRoot,
          sizeBytes: exported.reduce((sum, e) => sum + e.totalBytes, 0),
          isDirectory: true,
          createdAt: exported[0].updatedAt,
          packages: exported.map((e) => e.packageName),
          notes: 'Pasta gerada via Exportar APK / Bundle de APKs; permite reinstalação direta.',
        });
      }
    }

    for (const entry of fs.readdirSync(backupsDir, { withFileTypes: true })) {
      if (entry.name === '.manifests') continue;
      const fullPath = path.join(backupsDir, entry.name);
      const stat = fs.statSync(fullPath);
      let kind: BackupArchiveInfo['kind'] = 'media_snapshot';
      if (entry.isFile() && entry.name.endsWith('.ab')) kind = 'adb_ab';
      else if (entry.isFile() && entry.name.endsWith('.json')) kind = 'settings_json';
      else if (entry.isDirectory() && entry.name.startsWith('apks-')) kind = 'apk_bundle';

      let sizeBytes = stat.isFile() ? stat.size : 0;
      if (entry.isDirectory()) {
        const calcDir = (d: string): number => {
          let sum = 0;
          for (const sub of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, sub.name);
            if (sub.isDirectory()) sum += calcDir(p);
            else sum += fs.statSync(p).size;
          }
          return sum;
        };
        sizeBytes = calcDir(fullPath);
      }

      let meta: {
        deviceSerial?: string;
        deviceModel?: string;
        userId?: number;
        sha256?: string;
        packages?: string[];
        notes?: string;
      } = {};
      const manifestPath = path.join(manifestsDir, `${entry.name}.json`);
      if (fs.existsSync(manifestPath)) {
        try {
          meta = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as typeof meta;
        } catch {
          // ignore malformed manifest
        }
      }

      results.push({
        id: entry.name,
        name: entry.name,
        kind,
        path: fullPath,
        sizeBytes,
        isDirectory: entry.isDirectory(),
        createdAt: stat.mtime.toISOString(),
        ...meta,
      });
    }
    return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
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
