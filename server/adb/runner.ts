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
  AppOpInfo,
  AppPermissionInfo,
  BackupArchiveInfo,
  CleanableCategory,
  DeviceCapabilities,
  DeviceOverview,
  DiagnosticReport,
  DuplicateGroup,
  InstalledApp,
  LargeFileItem,
  RunningProcess,
  RunningServiceInfo,
  StorageAnalysisResult,
  StorageVolumeInfo,
} from '../types';
import {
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
  parseUsersOutput,
  parseWifiSsidFromOutput,
} from './parsers';
import {
  classifyPackage,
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
      .map((p) => (cpuByPid.has(p.pid) ? { ...p, cpuPercent: cpuByPid.get(p.pid) } : p))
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

  async listFiles(serial: string, androidDir: string): Promise<AndroidFileEntry[]> {
    const check = validateSafeAndroidPath(androidDir);
    if (!check.ok) {
      throw new Error(check.reason || 'Caminho inválido no dispositivo Android.');
    }
    const res = await this.runShell(serial, ['ls', '-la', quotePosixShellArg(check.path)], 12000);
    if (res.exitCode !== 0 && !res.stdout) {
      throw new Error(res.stderr || 'Não foi possível listar o diretório.');
    }
    return parseLsOutput(res.stdout, check.path);
  }

  async mkdirAndroid(serial: string, androidDir: string): Promise<ExecResult> {
    const check = validateSafeAndroidPath(androidDir);
    if (!check.ok) {
      return { exitCode: 1, stdout: '', stderr: check.reason || 'Caminho inválido.' };
    }
    return this.runShell(serial, ['mkdir', '-p', quotePosixShellArg(check.path)], 8000);
  }

  async renameAndroid(serial: string, oldPath: string, newPath: string): Promise<ExecResult> {
    const oldCheck = validateDestructiveAndroidPath(oldPath);
    if (!oldCheck.ok) {
      return { exitCode: 1, stdout: '', stderr: oldCheck.reason || 'Caminho de origem protegido ou inválido.' };
    }
    const newCheck = validateSafeAndroidPath(newPath);
    if (!newCheck.ok) {
      return { exitCode: 1, stdout: '', stderr: newCheck.reason || 'Caminho de destino inválido.' };
    }
    return this.runShell(serial, ['mv', quotePosixShellArg(oldCheck.path), quotePosixShellArg(newCheck.path)], 10000);
  }

  async copyAndroid(serial: string, srcPath: string, destPath: string): Promise<ExecResult> {
    const srcCheck = validateSafeAndroidPath(srcPath);
    const destCheck = validateSafeAndroidPath(destPath);
    if (!srcCheck.ok || !destCheck.ok) {
      return { exitCode: 1, stdout: '', stderr: srcCheck.reason || destCheck.reason || 'Caminho inválido.' };
    }
    return this.runShell(serial, ['cp', '-r', quotePosixShellArg(srcCheck.path), quotePosixShellArg(destCheck.path)], 25000);
  }

  async getFileChecksum(serial: string, remotePath: string): Promise<{ md5: string | null; sha256: string | null }> {
    const check = validateSafeAndroidPath(remotePath);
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
  ): Promise<{ content: string; truncated: boolean }> {
    const check = validateSafeAndroidPath(remotePath);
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

  async deleteAndroidPath(serial: string, targetPath: string): Promise<ExecResult> {
    const check = validateDestructiveAndroidPath(targetPath);
    if (!check.ok) {
      return { exitCode: 1, stdout: '', stderr: check.reason || 'Caminho protegido contra exclusão.' };
    }
    const safeNormalized = check.path;
    const quoted = quotePosixShellArg(safeNormalized);

    // Resolve symlinks & effective target on device before destructive rm -rf
    const probeScript = [
      `T=${quoted}`,
      'if [ -L "$T" ]; then echo "IS_SYMLINK=1"; fi',
      'P=$(dirname -- "$T")',
      'R_P=$(readlink -f -- "$P" 2>/dev/null || realpath -- "$P" 2>/dev/null || true)',
      'R_T=$(readlink -f -- "$T" 2>/dev/null || realpath -- "$T" 2>/dev/null || true)',
      'R_L=$(readlink -- "$T" 2>/dev/null || true)',
      'echo "REAL_PARENT=$R_P"',
      'echo "REAL_TARGET=$R_T"',
      'echo "LINK_RAW=$R_L"',
    ].join('; ');

    const probe = await this.runShell(serial, ['sh', '-c', quotePosixShellArg(probeScript)], 8000);
    if (probe.stdout.includes('REAL_PARENT=') || probe.stdout.includes('REAL_TARGET=')) {
      const kv: Record<string, string> = {};
      for (const line of probe.stdout.split(/\r?\n/)) {
        const idx = line.indexOf('=');
        if (idx > 0) {
          kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
        }
      }

      if (kv.REAL_PARENT) {
        const effectiveFromParent = path.posix.join(kv.REAL_PARENT, path.posix.basename(safeNormalized));
        const parentCheck = validateDestructiveAndroidPath(effectiveFromParent);
        if (!parentCheck.ok) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: `Exclusão bloqueada: o caminho pai resolve para destino protegido (${effectiveFromParent}).`,
          };
        }
      }

      if (kv.REAL_TARGET) {
        const targetCheck = validateDestructiveAndroidPath(kv.REAL_TARGET);
        if (!targetCheck.ok) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: `Exclusão bloqueada: o destino efetivo resolve para caminho protegido (${kv.REAL_TARGET}).`,
          };
        }
      }

      if (kv.IS_SYMLINK === '1' && kv.LINK_RAW) {
        const resolvedRawLink = kv.LINK_RAW.startsWith('/')
          ? kv.LINK_RAW
          : path.posix.resolve(path.posix.dirname(safeNormalized), kv.LINK_RAW);
        const linkCheck = validateDestructiveAndroidPath(resolvedRawLink);
        if (!linkCheck.ok) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: `Exclusão bloqueada: link simbólico aponta para caminho protegido (${kv.LINK_RAW}).`,
          };
        }
      }
    }

    return this.runShell(serial, ['rm', '-rf', quoted], 15000);
  }

  async pullFile(serial: string, androidPath: string, localDestPath: string): Promise<ExecResult> {
    const check = validateSafeAndroidPath(androidPath);
    if (!check.ok) {
      return { exitCode: 1, stdout: '', stderr: check.reason || 'Caminho remoto inválido.' };
    }
    fs.mkdirSync(path.dirname(localDestPath), { recursive: true });
    return this.runDeviceAdb(serial, ['pull', check.path, localDestPath], 120000);
  }

  async pushFile(serial: string, localSrcPath: string, androidDestPath: string): Promise<ExecResult> {
    const check = validateSafeAndroidPath(androidDestPath);
    if (!check.ok) {
      return { exitCode: 1, stdout: '', stderr: check.reason || 'Caminho de destino inválido no Android.' };
    }
    return this.runDeviceAdb(serial, ['push', localSrcPath, check.path], 120000);
  }

  async analyzeStorage(serial: string, basePath = '/sdcard', minLargeMb = 25): Promise<StorageAnalysisResult> {
    const check = validateSafeAndroidPath(basePath);
    const scanRoot = check.ok ? check.path : '/sdcard';
    const quotedRoot = quotePosixShellArg(scanRoot);
    const minBytes = Math.max(1, minLargeMb) * 1024 * 1024;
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

    const duplicateGroups: DuplicateGroup[] = [];
    for (const [sig, items] of bySizeAndName.entries()) {
      if (items.length < 2) continue;
      if (duplicateGroups.length < 40) {
        const verifiedByHash = new Map<string, typeof items>();
        for (const item of items.slice(0, 8)) {
          const hashRes = await this.runShell(serial, ['md5sum', quotePosixShellArg(item.path)], 8000);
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
    const MAX_TRACKED_PATHS = 5000;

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

  listLocalBackups(exportDir: string): BackupArchiveInfo[] {
    const backupsDir = path.resolve(exportDir, 'backups');
    if (!fs.existsSync(backupsDir)) return [];
    const results: BackupArchiveInfo[] = [];
    for (const entry of fs.readdirSync(backupsDir, { withFileTypes: true })) {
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

      results.push({
        id: entry.name,
        name: entry.name,
        kind,
        path: fullPath,
        sizeBytes,
        isDirectory: entry.isDirectory(),
        createdAt: stat.mtime.toISOString(),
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
