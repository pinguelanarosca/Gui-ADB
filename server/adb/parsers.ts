import {
  AdbDeviceSummary,
  AndroidFileEntry,
  AndroidUser,
  AppOpInfo,
  AppPermissionInfo,
  DeviceCapabilities,
  RunningProcess,
  RunningServiceInfo,
  StorageVolumeInfo,
  TransportType,
} from '../types';

export function parseAdbDevicesOutput(output: string): AdbDeviceSummary[] {
  const lines = output.split(/\r?\n/);
  const devices: AdbDeviceSummary[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) continue;

    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;

    const serial = parts[0];
    const stateRaw = parts[1];
    const state: AdbDeviceSummary['state'] =
      stateRaw === 'device' ||
      stateRaw === 'offline' ||
      stateRaw === 'unauthorized' ||
      stateRaw === 'recovery' ||
      stateRaw === 'sideload'
        ? stateRaw
        : 'unknown';

    let product: string | undefined;
    let model: string | undefined;
    let deviceCode: string | undefined;
    let transportId: string | undefined;

    for (const token of parts.slice(2)) {
      if (token.startsWith('product:')) product = token.slice(8);
      else if (token.startsWith('model:')) model = token.slice(6).replace(/_/g, ' ');
      else if (token.startsWith('device:')) deviceCode = token.slice(7);
      else if (token.startsWith('transport_id:')) transportId = token.slice(13);
    }

    let transport: TransportType = 'usb';
    let ipAddress: string | undefined;
    if (serial.startsWith('emulator-')) {
      transport = 'emulator';
    } else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(serial) || serial.includes('._adb-tls-connect._tcp')) {
      transport = 'wifi';
      const ipMatch = serial.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
      if (ipMatch) ipAddress = ipMatch[1];
    }

    devices.push({
      serial,
      state,
      transport,
      product,
      model,
      deviceCode,
      transportId,
      ipAddress,
    });
  }

  return devices;
}

export function parseGetpropOutput(output: string): Record<string, string> {
  const props: Record<string, string> = {};
  const regex = /^\[([^\]]+)\]:\s*\[([^\]]*)\]$/;
  for (const line of output.split(/\r?\n/)) {
    const match = line.trim().match(regex);
    if (match) {
      props[match[1]] = match[2];
    }
  }
  return props;
}

export function detectOemSkin(manufacturer: string, brand: string, props: Record<string, string>): DeviceCapabilities['oemSkin'] {
  const m = `${manufacturer} ${brand}`.toLowerCase();
  if (props['ro.miui.ui.version.name'] || m.includes('xiaomi') || m.includes('redmi') || m.includes('poco')) {
    return 'MIUI/HyperOS';
  }
  if (m.includes('samsung')) return 'OneUI';
  if (m.includes('oppo') || m.includes('oneplus') || m.includes('realme')) return 'ColorOS/OxygenOS';
  if (m.includes('google')) return 'Pixel/AOSP';
  if (m.includes('motorola')) return 'Motorola';
  if (m.includes('huawei') || m.includes('honor')) return 'EMUI';
  return 'Other';
}

export function parseBatteryDumpsys(output: string): {
  level: number | null;
  status: string;
  plugged: string;
  temperatureC: number | null;
  voltageMv: number | null;
  health: string;
  technology: string;
  rawMap: Record<string, string>;
} {
  const rawMap: Record<string, string> = {};
  for (const line of output.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      rawMap[k] = v;
    }
  }

  const level = rawMap['level'] !== undefined ? Number(rawMap['level']) : null;
  const scale = rawMap['scale'] !== undefined ? Number(rawMap['scale']) : 100;
  const pct = level !== null && !Number.isNaN(level) && scale > 0 ? Math.round((level / scale) * 100) : null;

  const tempRaw = rawMap['temperature'] !== undefined ? Number(rawMap['temperature']) : null;
  const temperatureC = tempRaw !== null && !Number.isNaN(tempRaw) ? Math.round((tempRaw / 10) * 10) / 10 : null;

  const voltRaw = rawMap['voltage'] !== undefined ? Number(rawMap['voltage']) : null;
  const voltageMv = voltRaw !== null && !Number.isNaN(voltRaw) ? voltRaw : null;

  const statusMap: Record<string, string> = {
    '1': 'Desconhecido',
    '2': 'Carregando',
    '3': 'Descarregando',
    '4': 'Não carregando',
    '5': 'Completa',
  };

  const healthMap: Record<string, string> = {
    '1': 'Desconhecida',
    '2': 'Boa',
    '3': 'Superaquecimento',
    '4': 'Danificada',
    '5': 'Sobretensão',
    '6': 'Falha não especificada',
    '7': 'Fria',
  };

  const pluggedParts: string[] = [];
  if (rawMap['AC powered'] === 'true') pluggedParts.push('AC');
  if (rawMap['USB powered'] === 'true') pluggedParts.push('USB');
  if (rawMap['Wireless powered'] === 'true') pluggedParts.push('Wireless');

  return {
    level: pct,
    status: statusMap[rawMap['status']] || rawMap['status'] || 'Desconhecido',
    plugged: pluggedParts.length > 0 ? pluggedParts.join(' + ') : 'Bateria',
    temperatureC,
    voltageMv,
    health: healthMap[rawMap['health']] || rawMap['health'] || 'Desconhecida',
    technology: rawMap['technology'] || 'Li-ion',
    rawMap,
  };
}

export function parseProcMeminfo(output: string): {
  totalBytes: number | null;
  availableBytes: number | null;
  usedBytes: number | null;
  swapTotalBytes: number | null;
  swapFreeBytes: number | null;
} {
  const kb: Record<string, number> = {};
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z0-9_()]+):\s+(\d+)\s*kB/);
    if (match) {
      kb[match[1]] = Number(match[2]);
    }
  }
  const totalBytes = kb['MemTotal'] !== undefined ? kb['MemTotal'] * 1024 : null;
  const availableKb = kb['MemAvailable'] ?? kb['MemFree'];
  const availableBytes = availableKb !== undefined ? availableKb * 1024 : null;
  const usedBytes = totalBytes !== null && availableBytes !== null ? Math.max(0, totalBytes - availableBytes) : null;
  const swapTotalBytes = kb['SwapTotal'] !== undefined ? kb['SwapTotal'] * 1024 : null;
  const swapFreeBytes = kb['SwapFree'] !== undefined ? kb['SwapFree'] * 1024 : null;

  return { totalBytes, availableBytes, usedBytes, swapTotalBytes, swapFreeBytes };
}

export function parseDfOutput(output: string): {
  totalBytes: number | null;
  usedBytes: number | null;
  freeBytes: number | null;
} {
  let best: { total: number; used: number; free: number } | null = null;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('Filesystem')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 6) continue;
    const totalKb = Number(parts[1]);
    const usedKb = Number(parts[2]);
    const availKb = Number(parts[3]);
    const mount = parts[parts.length - 1];
    if (Number.isNaN(totalKb) || Number.isNaN(usedKb) || Number.isNaN(availKb)) continue;

    if (
      mount === '/data' ||
      mount === '/storage/emulated' ||
      mount === '/storage/emulated/0' ||
      mount === '/sdcard'
    ) {
      best = {
        total: totalKb * 1024,
        used: usedKb * 1024,
        free: availKb * 1024,
      };
      if (mount === '/data') break;
    }
  }
  return {
    totalBytes: best ? best.total : null,
    usedBytes: best ? best.used : null,
    freeBytes: best ? best.free : null,
  };
}

export function decodeUserFlags(flagsHex: string): string[] {
  const cleaned = flagsHex.trim().replace(/^0x/i, '');
  const value = Number.parseInt(cleaned, 16);
  if (Number.isNaN(value)) return [];
  const labels: string[] = [];
  if (value & 0x00000001) labels.push('PRIMARY');
  if (value & 0x00000002) labels.push('ADMIN');
  if (value & 0x00000004) labels.push('GUEST');
  if (value & 0x00000008) labels.push('RESTRICTED');
  if (value & 0x00000010) labels.push('INITIALIZED');
  if (value & 0x00000020) labels.push('MANAGED_PROFILE');
  if (value & 0x00000040) labels.push('DISABLED');
  if (value & 0x00000080) labels.push('QUIET_MODE');
  if (value & 0x00000800) labels.push('MAIN');
  if (value & 0x00001000) labels.push('FULL');
  if (value & 0x00010000) labels.push('PROFILE');
  return labels;
}

export function classifyAndroidUserType(
  id: number,
  name: string,
  flagsHex: string,
  userTypeString?: string,
): AndroidUser['type'] {
  const ut = (userTypeString || '').toLowerCase();
  const flagLabels = decodeUserFlags(flagsHex);
  const lowerName = name.toLowerCase();

  if (id === 0 || flagLabels.includes('PRIMARY') || ut.includes('system.headless')) {
    return 'primary';
  }
  if (ut.includes('profile.private') || lowerName.includes('private space') || lowerName.includes('espaço privado')) {
    return 'private';
  }
  if (ut.includes('profile.managed') || flagLabels.includes('MANAGED_PROFILE')) {
    return 'work';
  }
  if (
    ut.includes('profile.clone') ||
    ut.includes('secondspace') ||
    ut.includes('xspace') ||
    lowerName.includes('clone') ||
    lowerName.includes('dual') ||
    lowerName.includes('xspace') ||
    lowerName.includes('second space') ||
    lowerName.includes('segundo espaço') ||
    lowerName.includes('segundo espaco') ||
    lowerName.includes('segundo') ||
    lowerName.includes('parallel')
  ) {
    return 'clone';
  }
  if (ut.includes('full.guest') || flagLabels.includes('GUEST') || lowerName.includes('guest') || lowerName.includes('convidado')) {
    return 'guest';
  }
  if (ut.includes('full.restricted') || flagLabels.includes('RESTRICTED')) {
    return 'restricted';
  }
  if (lowerName.includes('work') || lowerName.includes('trabalho') || lowerName.includes('managed')) {
    return 'work';
  }
  return 'secondary';
}

export function parseUsersOutput(output: string, currentUserId?: number | null): AndroidUser[] {
  const users: AndroidUser[] = [];
  // Format: UserInfo{0:Owner:4c13} running
  const regex = /UserInfo\{(\d+):([^:]*):([0-9a-fA-Fx]+)\}(?:\s+(running))?/;
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(regex);
    if (!match) continue;
    const id = Number(match[1]);
    const name = match[2] || `Usuário ${id}`;
    const flags = match[3];
    const running = Boolean(match[4]);
    const flagLabels = decodeUserFlags(flags);
    const type = classifyAndroidUserType(id, name, flags);

    users.push({
      id,
      name,
      flags,
      flagLabels,
      running,
      isCurrent: currentUserId !== undefined && currentUserId !== null ? currentUserId === id : undefined,
      type,
    });
  }
  return users;
}

export function enrichUsersWithDumpsysUser(users: AndroidUser[], dumpsysOutput: string, currentUserId?: number | null): AndroidUser[] {
  const typeMap = new Map<number, string>();
  const currentBlockRegex = /UserInfo\{(\d+):[^}]*\}([\s\S]*?)(?=UserInfo\{|\n\s*DevicePolicy|\n\s*SupportsSwitchableUsers|$)/g;
  let match: RegExpExecArray | null;
  while ((match = currentBlockRegex.exec(dumpsysOutput)) !== null) {
    const id = Number(match[1]);
    const body = match[2] || '';
    const typeMatch = body.match(/Type:\s*([^\s,\r\n]+)/i);
    if (typeMatch) {
      typeMap.set(id, typeMatch[1]);
    }
  }

  return users.map((u) => {
    const userTypeString = typeMap.get(u.id);
    return {
      ...u,
      userTypeString,
      isCurrent: currentUserId !== undefined && currentUserId !== null ? currentUserId === u.id : u.isCurrent,
      type: classifyAndroidUserType(u.id, u.name, u.flags, userTypeString),
    };
  });
}

export function parsePackageListLines(output: string): Array<{ packageName: string; apkPath: string }> {
  const results: Array<{ packageName: string; apkPath: string }> = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('package:')) continue;
    const body = line.slice('package:'.length);
    const lastEq = body.lastIndexOf('=');
    if (lastEq > 0) {
      const apkPath = body.slice(0, lastEq);
      const packageName = body.slice(lastEq + 1).trim();
      if (packageName) {
        results.push({ packageName, apkPath });
      }
    }
  }
  return results;
}

export function parsePsOutput(output: string): RunningProcess[] {
  const processes: RunningProcess[] = [];
  const lines = output.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('USER') || line.startsWith('PID')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 5) continue;

    // Supports `ps -A -o USER,PID,VSZ,RSS,S,NAME`
    const user = parts[0];
    const pid = Number(parts[1]);
    const vszKb = Number(parts[2]);
    const rssKb = Number(parts[3]);
    const state = parts[4];
    const packageName = parts.slice(5).join(' ');

    if (Number.isNaN(pid) || !packageName) continue;
    // Skip kernel threads in brackets unless relevant
    if (packageName.startsWith('[') && packageName.endsWith(']')) continue;

    processes.push({
      pid,
      user,
      packageName,
      vszKb: Number.isNaN(vszKb) ? 0 : vszKb,
      rssKb: Number.isNaN(rssKb) ? 0 : rssKb,
      state,
    });
  }
  return processes;
}

export function parseLsOutput(output: string, basePath: string): AndroidFileEntry[] {
  const entries: AndroidFileEntry[] = [];
  const normalizedBase = basePath.endsWith('/') ? basePath.slice(0, -1) : basePath;

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('total ')) continue;

    // Android toybox ls -la format:
    // drwxrwx--x 22 root sdcard_rw 4096 2026-01-20 14:22 Download
    // -rw-rw---- 1 root sdcard_rw 123456 2026-01-20 14:22 file name.apk
    const match = line.match(
      /^([dlcbsp-][rwxstST-]{9})\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(.+)$/,
    );
    if (!match) continue;

    const permissions = match[1];
    const sizeBytes = Number(match[2]);
    const modifiedAt = match[3];
    let name = match[4];

    const typeChar = permissions[0];
    let type: AndroidFileEntry['type'] = 'file';
    if (typeChar === 'd') type = 'dir';
    else if (typeChar === 'l') {
      type = 'link';
      const arrowIdx = name.indexOf(' -> ');
      if (arrowIdx > 0) name = name.slice(0, arrowIdx);
    }

    if (name === '.' || name === '..') continue;

    const fullPath = `${normalizedBase === '' ? '' : normalizedBase}/${name}`;
    entries.push({
      name,
      path: fullPath,
      type,
      sizeBytes: Number.isNaN(sizeBytes) ? 0 : sizeBytes,
      permissions,
      modifiedAt,
    });
  }

  return entries.sort((a, b) => {
    if (a.type === 'dir' && b.type !== 'dir') return -1;
    if (a.type !== 'dir' && b.type === 'dir') return 1;
    return a.name.localeCompare(b.name);
  });
}

export function parseDumpsysPermissions(output: string): AppPermissionInfo[] {
  const perms: AppPermissionInfo[] = [];
  const seen = new Set<string>();
  const lines = output.split(/\r?\n/);

  let inRuntimeSection = false;
  let inInstallSection = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('runtime permissions:')) {
      inRuntimeSection = true;
      inInstallSection = false;
      continue;
    }
    if (trimmed.startsWith('install permissions:')) {
      inInstallSection = true;
      inRuntimeSection = false;
      continue;
    }
    if (trimmed.startsWith('User ') || trimmed.startsWith('Packages:') || trimmed.startsWith('Queries:')) {
      if (!trimmed.startsWith('User ')) {
        inRuntimeSection = false;
        inInstallSection = false;
      }
    }

    if (inRuntimeSection || inInstallSection) {
      // Example: android.permission.CAMERA: granted=true, flags=[ USER_SENSITIVE_WHEN_GRANTED ]
      const m = trimmed.match(/^([a-zA-Z0-9._]+):\s+granted=(true|false)(?:,\s*flags=\[(.*?)\])?/);
      if (m) {
        const name = m[1];
        if (seen.has(name)) continue;
        seen.add(name);
        const granted = m[2] === 'true';
        const flags = m[3]
          ? m[3]
              .split('|')
              .map((f) => f.trim())
              .filter(Boolean)
          : [];
        const shortName = name.includes('.') ? name.split('.').slice(-1)[0] : name;
        perms.push({
          name,
          shortName,
          granted,
          isRuntime: inRuntimeSection,
          flags,
        });
      }
    }
  }

  return perms;
}

export function parseLogcatLine(line: string): {
  timestamp: string;
  pid: string;
  tid: string;
  level: 'V' | 'D' | 'I' | 'W' | 'E' | 'F' | 'S';
  tag: string;
  message: string;
  raw: string;
} {
  // threadtime format: 01-24 14:27:05.123  1234  5678 I ActivityManager: Start proc...
  const m = line.match(
    /^(\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d{3})\s+(\d+)\s+(\d+)\s+([VDIWEFS])\s+([^:]+):\s*(.*)$/,
  );
  if (m) {
    return {
      timestamp: m[1],
      pid: m[2],
      tid: m[3],
      level: m[4] as 'V' | 'D' | 'I' | 'W' | 'E' | 'F' | 'S',
      tag: m[5].trim(),
      message: m[6],
      raw: line,
    };
  }
  return {
    timestamp: '',
    pid: '',
    tid: '',
    level: 'I',
    tag: 'logcat',
    message: line,
    raw: line,
  };
}

export function parseAppOpsOutput(output: string): AppOpInfo[] {
  const ops: AppOpInfo[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('Uid mode:')) continue;
    // Example: COARSE_LOCATION: allow; time=+5d2h10m ago
    // or: CAMERA: ignore
    const m = line.match(/^([A-Z0-9_]+):\s*([a-zA-Z_]+)/);
    if (m) {
      ops.push({
        op: m[1],
        mode: m[2].toLowerCase(),
        rawLine: line,
      });
    }
  }
  return ops;
}

export function parseRunningServicesOutput(output: string): RunningServiceInfo[] {
  const services: RunningServiceInfo[] = [];
  const seen = new Set<string>();
  const blocks = output.split(/\*\s+ServiceRecord\{/);
  for (const block of blocks.slice(1)) {
    const headerMatch = block.match(/^[0-9a-fA-F]+\s+u\d+\s+([^\s\}]+)\}/);
    if (!headerMatch) continue;
    const component = headerMatch[1];
    const [pkg, svc] = component.split('/');
    if (!pkg || !svc || seen.has(component)) continue;
    seen.add(component);

    const processMatch = block.match(/processName=([^\s\r\n]+)/);
    const pidMatch = block.match(/app=ProcessRecord\{[0-9a-fA-F]+\s+(\d+):/);
    const uidMatch = block.match(/\suid=(\d+)/);
    const startMatch = block.match(/startRequested=(true|false)/);

    services.push({
      packageName: pkg,
      serviceName: svc,
      processName: processMatch ? processMatch[1] : pkg,
      pid: pidMatch ? Number(pidMatch[1]) : null,
      uid: uidMatch ? uidMatch[1] : null,
      started: startMatch ? startMatch[1] === 'true' : true,
    });
    if (services.length >= 200) break;
  }
  return services;
}

export function parseStorageVolumesOutput(smOutput: string, dfOutput: string): StorageVolumeInfo[] {
  const volumes: StorageVolumeInfo[] = [
    {
      id: 'emulated-0',
      label: 'Armazenamento Interno (/sdcard)',
      path: '/sdcard',
      type: 'internal',
    },
  ];
  const seenPaths = new Set(['/sdcard', '/storage/emulated/0']);

  for (const rawLine of smOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    // Example: public:179,65 mounted 1A2B-3C4D
    const pub = line.match(/^public:[^\s]+\s+mounted\s+([^\s]+)/i);
    if (pub) {
      const uuid = pub[1];
      const volPath = `/storage/${uuid}`;
      if (!seenPaths.has(volPath)) {
        seenPaths.add(volPath);
        volumes.push({
          id: uuid,
          label: `Cartão SD / OTG (${uuid})`,
          path: volPath,
          type: 'external',
        });
      }
    }
  }

  for (const rawLine of dfOutput.split(/\r?\n/)) {
    const parts = rawLine.trim().split(/\s+/);
    if (parts.length < 6) continue;
    const totalKb = Number(parts[1]);
    const availKb = Number(parts[3]);
    const mount = parts[parts.length - 1];
    if (mount === '/data' || mount === '/storage/emulated' || mount === '/storage/emulated/0') {
      if (!Number.isNaN(totalKb)) volumes[0].totalBytes = totalKb * 1024;
      if (!Number.isNaN(availKb)) volumes[0].freeBytes = availKb * 1024;
    } else if (mount.startsWith('/storage/') && !mount.startsWith('/storage/emulated') && !mount.startsWith('/storage/self')) {
      const existing = volumes.find((v) => v.path === mount);
      if (existing) {
        if (!Number.isNaN(totalKb)) existing.totalBytes = totalKb * 1024;
        if (!Number.isNaN(availKb)) existing.freeBytes = availKb * 1024;
      } else if (!seenPaths.has(mount)) {
        seenPaths.add(mount);
        volumes.push({
          id: mount,
          label: `Volume (${mount.replace('/storage/', '')})`,
          path: mount,
          type: 'external',
          totalBytes: Number.isNaN(totalKb) ? null : totalKb * 1024,
          freeBytes: Number.isNaN(availKb) ? null : availKb * 1024,
        });
      }
    }
  }

  return volumes;
}

export function parseWifiSsidFromOutput(output: string): string | null {
  const patterns = [
    /SSID:\s*"([^"]+)"/,
    /WifiInfo\s+SSID:\s*([^,\r\n]+)/,
    /mWifiInfo\s+SSID:\s*"?([^",\r\n]+)"?/,
  ];
  for (const rx of patterns) {
    const m = output.match(rx);
    if (m && m[1]) {
      const clean = m[1].trim().replace(/^"|"$/g, '');
      if (clean && clean !== '<unknown ssid>' && clean !== 'null') {
        return clean;
      }
    }
  }
  return null;
}

export function parseCpuInfoOutput(output: string): { hardware: string | null; cores: number } {
  let hardware: string | null = null;
  let cores = 0;
  for (const line of output.split(/\r?\n/)) {
    const procMatch = line.match(/^processor\s*:\s*\d+/i);
    if (procMatch) cores++;
    const hwMatch = line.match(/^(?:Hardware|model name)\s*:\s*(.+)$/i);
    if (hwMatch && !hardware) hardware = hwMatch[1].trim();
  }
  return { hardware, cores };
}

export function parseUserIdFromPsUser(psUser: string): number | null {
  const m = psUser.trim().match(/^u(\d+)_/i);
  if (!m) return null;
  const uid = Number(m[1]);
  return Number.isInteger(uid) && uid >= 0 ? uid : null;
}

export function categorizeFileExtension(extRaw: string): string {
  const ext = extRaw.toLowerCase();
  if (['.mp4', '.mkv', '.mov', '.avi', '.webm', '.3gp', '.m4v'].includes(ext)) return 'Vídeos';
  if (['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif', '.dng', '.raw'].includes(ext)) return 'Imagens';
  if (['.mp3', '.flac', '.wav', '.aac', '.ogg', '.m4a', '.opus'].includes(ext)) return 'Áudio';
  if (['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.md', '.csv', '.json', '.xml'].includes(ext)) return 'Documentos';
  if (['.apk', '.apks', '.xapk', '.aab'].includes(ext)) return 'APKs';
  if (['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz'].includes(ext)) return 'Compactados';
  return 'Outros';
}
