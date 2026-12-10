import { AppCategory, OperationType } from '../types';

export const ESSENTIAL_PACKAGES: Record<string, string> = {
  'android': 'Kernel / Framework principal do Android',
  'com.android.systemui': 'Interface do sistema (barra de status, notificações e bloqueio)',
  'com.android.settings': 'Configurações do sistema Android',
  'com.android.phone': 'Serviços de telefonia e rede celular',
  'com.android.providers.settings': 'Provedor de configurações globais e seguras',
  'com.android.providers.media': 'Provedor de mídia e armazenamento',
  'com.android.providers.media.module': 'Módulo de mídia do sistema',
  'com.android.providers.contacts': 'Provedor de contatos do sistema',
  'com.android.providers.telephony': 'Provedor de SMS/telefonia',
  'com.android.shell': 'Shell ADB e permissões de depuração',
  'com.android.keychain': 'Armazenamento de credenciais do sistema',
  'com.android.packageinstaller': 'Instalador de pacotes do sistema',
  'com.google.android.packageinstaller': 'Instalador de pacotes Google',
  'com.android.permissioncontroller': 'Controlador de permissões Android',
  'com.google.android.permissioncontroller': 'Controlador de permissões Google',
  'com.android.webview': 'Motor WebView do sistema',
  'com.google.android.webview': 'Android System WebView',
  'com.google.android.gms': 'Google Play Services (essencial para push e autenticação)',
  'com.google.android.gsf': 'Google Services Framework',
  'com.android.vending': 'Google Play Store',
  'com.android.launcher3': 'Launcher padrão do sistema',
  'com.miui.home': 'Launcher principal MIUI/HyperOS',
  'com.sec.android.app.launcher': 'Launcher principal Samsung OneUI',
  'com.miui.securitycenter': 'Central de segurança MIUI (remoção pode causar bootloop)',
  'com.xiaomi.xmsf': 'Xiaomi Service Framework',
  'com.android.networkstack': 'Pilha de rede do sistema',
  'com.android.wifi': 'Serviço de Wi-Fi do sistema',
  'com.android.bluetooth': 'Serviço Bluetooth do sistema',
  'com.android.inputmethod.latin': 'Teclado padrão do sistema',
};

const CRITICAL_PREFIXES = [
  'android.ext.',
  'com.android.internal.',
  'com.android.server.',
  'com.qualcomm.qti.telephony',
];

export function isEssentialPackage(packageName: string): { essential: boolean; reason?: string } {
  const exact = ESSENTIAL_PACKAGES[packageName];
  if (exact) {
    return { essential: true, reason: exact };
  }
  for (const prefix of CRITICAL_PREFIXES) {
    if (packageName.startsWith(prefix)) {
      return { essential: true, reason: 'Componente interno crítico do sistema Android' };
    }
  }
  return { essential: false };
}

export function classifyPackage(
  packageName: string,
  apkPath: string,
  isUpdatedSystem: boolean,
): { category: AppCategory; isSystem: boolean; isEssential: boolean; essentialReason?: string } {
  const essentialCheck = isEssentialPackage(packageName);
  const systemPath =
    apkPath.startsWith('/system/') ||
    apkPath.startsWith('/vendor/') ||
    apkPath.startsWith('/product/') ||
    apkPath.startsWith('/system_ext/') ||
    apkPath.startsWith('/apex/') ||
    apkPath.startsWith('/oem/');

  const isSystem = systemPath || isUpdatedSystem;

  if (essentialCheck.essential) {
    return {
      category: 'essential',
      isSystem: true,
      isEssential: true,
      essentialReason: essentialCheck.reason,
    };
  }

  return {
    category: isSystem ? 'system' : 'user',
    isSystem,
    isEssential: false,
  };
}

export function isDestructiveOperation(type: OperationType): boolean {
  return (
    type === 'app_uninstall' ||
    type === 'app_disable' ||
    type === 'app_clear_data' ||
    type === 'clean_paths' ||
    type === 'file_delete' ||
    type === 'device_reboot'
  );
}

const VALID_PACKAGE_REGEX = /^[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+)+$/;
export function isValidPackageName(pkg: string): boolean {
  return VALID_PACKAGE_REGEX.test(pkg) && pkg.length <= 220;
}

const VALID_SERIAL_REGEX = /^[a-zA-Z0-9._:\-]+$/;
export function isValidDeviceSerial(serial: string): boolean {
  return VALID_SERIAL_REGEX.test(serial) && serial.length > 0 && serial.length <= 128;
}

const VALID_PERMISSION_REGEX = /^[a-zA-Z0-9._]+$/;
export function isValidPermissionName(perm: string): boolean {
  return VALID_PERMISSION_REGEX.test(perm) && perm.length > 3 && perm.length <= 200;
}

export function quotePosixShellArg(arg: string): string {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}

export interface PathValidationResult {
  ok: boolean;
  path: string;
  canonicalPath?: string;
  reason?: string;
}

const PROTECTED_SYSTEM_PREFIXES = [
  '/system',
  '/vendor',
  '/product',
  '/system_ext',
  '/apex',
  '/oem',
  '/odm',
  '/data',
  '/dev',
  '/proc',
  '/sys',
  '/etc',
  '/bin',
  '/sbin',
  '/lib',
  '/lib64',
  '/usr',
  '/var',
  '/cache',
  '/metadata',
  '/config',
  '/acct',
  '/d',
  '/linkerconfig',
  '/debug_ramdisk',
  '/postinstall',
  '/bootstrap-apex',
  '/mnt/expand',
  '/mnt/asec',
  '/mnt/obb',
  '/mnt/runtime',
  '/mnt/vendor',
  '/mnt/product',
];

export function normalizeAndroidPath(rawPath: string): PathValidationResult {
  if (typeof rawPath !== 'string' || !rawPath || rawPath.length > 4096) {
    return { ok: false, path: '', reason: 'Caminho Android vazio ou excede o tamanho máximo.' };
  }
  if (/[\x00-\x1f\x7f]/.test(rawPath)) {
    return { ok: false, path: '', reason: 'Caminho contém caracteres de controle inválidos.' };
  }
  if (rawPath.includes('\\')) {
    return { ok: false, path: '', reason: 'Barras invertidas não são permitidas em caminhos Android.' };
  }
  if (!rawPath.startsWith('/')) {
    return { ok: false, path: '', reason: 'Caminho Android deve ser absoluto (iniciar com /).' };
  }

  const rawSegments = rawPath.split('/');
  if (rawSegments.some((seg) => seg === '..')) {
    return { ok: false, path: '', reason: 'Segmentos relativos de travessia (..) não são permitidos.' };
  }

  const cleanSegments: string[] = [];
  for (const seg of rawSegments) {
    if (!seg || seg === '.') continue;
    cleanSegments.push(seg);
  }

  const normalized = cleanSegments.length === 0 ? '/' : `/${cleanSegments.join('/')}`;
  return { ok: true, path: normalized };
}

export function getUserStorageBase(userId = 0): string {
  const uid = Number.isInteger(userId) && userId >= 0 ? userId : 0;
  return uid === 0 ? '/sdcard' : `/storage/emulated/${uid}`;
}

export function canonicalizeAndroidStorageAlias(normalizedPath: string, userId = 0): string {
  const uid = Number.isInteger(userId) && userId >= 0 ? userId : 0;
  if (normalizedPath === '/sdcard' || normalizedPath === '/mnt/sdcard' || normalizedPath === '/storage/self/primary') {
    return `/storage/emulated/${uid}`;
  }
  if (normalizedPath.startsWith('/sdcard/')) {
    return `/storage/emulated/${uid}/${normalizedPath.slice('/sdcard/'.length)}`;
  }
  if (normalizedPath.startsWith('/mnt/sdcard/')) {
    return `/storage/emulated/${uid}/${normalizedPath.slice('/mnt/sdcard/'.length)}`;
  }
  if (normalizedPath.startsWith('/storage/self/primary/')) {
    return `/storage/emulated/${uid}/${normalizedPath.slice('/storage/self/primary/'.length)}`;
  }

  const mntUserPrimary = normalizedPath.match(/^\/mnt\/user\/(\d+)\/primary(?:\/(.*))?$/);
  if (mntUserPrimary) {
    const aliasUid = mntUserPrimary[1];
    const rest = mntUserPrimary[2];
    return rest ? `/storage/emulated/${aliasUid}/${rest}` : `/storage/emulated/${aliasUid}`;
  }

  const mntEmulatedAlias = normalizedPath.match(
    /^\/mnt\/(?:user|pass_through|androidwritable|installer)\/(\d+)\/emulated\/(\d+)(?:\/(.*))?$/,
  );
  if (mntEmulatedAlias) {
    const emulatedUid = mntEmulatedAlias[2];
    const rest = mntEmulatedAlias[3];
    return rest ? `/storage/emulated/${emulatedUid}/${rest}` : `/storage/emulated/${emulatedUid}`;
  }

  return normalizedPath;
}

export function validateSafeAndroidPath(rawPath: string, userId = 0): PathValidationResult {
  const norm = normalizeAndroidPath(rawPath);
  if (!norm.ok) return norm;
  return {
    ok: true,
    path: norm.path,
    canonicalPath: canonicalizeAndroidStorageAlias(norm.path, userId),
  };
}

export function isSafeAndroidPath(androidPath: string, userId = 0): boolean {
  return validateSafeAndroidPath(androidPath, userId).ok;
}

export function isSafeUserName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 40) return false;
  return /^[a-zA-Z0-9À-ÿ _.-]+$/.test(trimmed);
}

export function validateDestructiveAndroidPath(rawPath: string, userId = 0): PathValidationResult {
  const checked = validateSafeAndroidPath(rawPath, userId);
  if (!checked.ok) return checked;

  const normalized = checked.path;
  const canonical = checked.canonicalPath || canonicalizeAndroidStorageAlias(normalized, userId);

  for (const sysPrefix of PROTECTED_SYSTEM_PREFIXES) {
    if (
      normalized === sysPrefix ||
      normalized.startsWith(`${sysPrefix}/`) ||
      canonical === sysPrefix ||
      canonical.startsWith(`${sysPrefix}/`)
    ) {
      return {
        ok: false,
        path: normalized,
        canonicalPath: canonical,
        reason: `Diretório essencial de sistema protegido contra alteração destrutiva (${sysPrefix}).`,
      };
    }
  }

  const protectedExactRoots = new Set([
    '/',
    '/mnt',
    '/storage',
    '/storage/self',
    '/storage/emulated',
    '/storage/enc_emulated',
    '/mnt/user',
    '/mnt/media_rw',
    '/mnt/pass_through',
    '/mnt/androidwritable',
    '/mnt/installer',
  ]);
  if (protectedExactRoots.has(normalized) || protectedExactRoots.has(canonical)) {
    return {
      ok: false,
      path: normalized,
      canonicalPath: canonical,
      reason: 'Raiz de sistema ou de armazenamento protegida contra exclusão.',
    };
  }

  if (
    canonical.startsWith('/mnt/user/') ||
    canonical.startsWith('/mnt/pass_through/') ||
    canonical.startsWith('/mnt/androidwritable/') ||
    canonical.startsWith('/mnt/installer/')
  ) {
    return {
      ok: false,
      path: normalized,
      canonicalPath: canonical,
      reason: 'Raiz de montagem multiusuário protegida contra alteração destrutiva.',
    };
  }

  // Block whole user storage root (/storage/emulated/<uid>) and essential Android sub-roots
  const emulatedMatch = canonical.match(/^\/storage\/emulated\/(\d+)(?:\/(.*))?$/);
  if (emulatedMatch) {
    const rest = emulatedMatch[2] || '';
    if (!rest) {
      return {
        ok: false,
        path: normalized,
        canonicalPath: canonical,
        reason: 'Raiz completa do armazenamento compartilhado protegida contra exclusão.',
      };
    }
    const lowerRest = rest.toLowerCase();
    if (
      lowerRest === 'android' ||
      lowerRest === 'android/data' ||
      lowerRest === 'android/obb' ||
      lowerRest === 'android/media'
    ) {
      return {
        ok: false,
        path: normalized,
        canonicalPath: canonical,
        reason: `Diretório essencial do Android protegido contra exclusão (${rest}).`,
      };
    }
    return { ok: true, path: normalized, canonicalPath: canonical };
  }

  // Allow subpaths inside external / removable storage volumes (/storage/<volId>/<subpath> or /mnt/media_rw/<volId>/<subpath>)
  // while blocking deletion of the volume root itself (/storage/<volId> or /mnt/media_rw/<volId>).
  const storageVolMatch = canonical.match(/^\/storage\/([^/]+)(?:\/(.*))?$/);
  if (storageVolMatch) {
    const volId = storageVolMatch[1];
    const rest = storageVolMatch[2] || '';
    if (volId === 'self' || volId === 'emulated' || volId === 'enc_emulated' || !rest) {
      return {
        ok: false,
        path: normalized,
        canonicalPath: canonical,
        reason: 'Raiz de volume de armazenamento protegida contra exclusão.',
      };
    }
    return { ok: true, path: normalized, canonicalPath: canonical };
  }

  const mediaRwMatch = canonical.match(/^\/mnt\/media_rw\/([^/]+)(?:\/(.*))?$/);
  if (mediaRwMatch) {
    const rest = mediaRwMatch[2] || '';
    if (!rest) {
      return {
        ok: false,
        path: normalized,
        canonicalPath: canonical,
        reason: 'Raiz de volume externo protegida contra exclusão.',
      };
    }
    return { ok: true, path: normalized, canonicalPath: canonical };
  }

  return {
    ok: false,
    path: normalized,
    canonicalPath: canonical,
    reason: 'Caminho fora do escopo seguro de armazenamento do usuário.',
  };
}

export function isSafeCleanPath(androidPath: string, userId = 0): boolean {
  return validateDestructiveAndroidPath(androidPath, userId).ok;
}

/**
 * Validates and tokenizes an ADB command for the integrated terminal without spawning a shell.
 * Rejects shell operators (; | & $ ` > < ( ) \n \) and ensures only `adb` invocations are run.
 */
export function parseSafeAdbCommand(rawInput: string): { ok: true; args: string[] } | { ok: false; error: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: 'Comando vazio.' };
  }
  if (/[;|&$`><()\r\n\\]/.test(trimmed)) {
    return {
      ok: false,
      error: 'Operadores de shell (;, |, &, $, `, >, <, (, )) são bloqueados por segurança no Terminal ADB.',
    };
  }

  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (quote) {
    return { ok: false, error: 'Aspas não fechadas no comando.' };
  }
  if (current.length > 0) {
    tokens.push(current);
  }

  if (tokens.length === 0) {
    return { ok: false, error: 'Comando inválido.' };
  }

  // Strip leading `adb` if user typed `adb devices`
  if (tokens[0] === 'adb') {
    tokens.shift();
  }

  if (tokens.length === 0) {
    return { ok: false, error: 'Informe um subcomando ADB válido (ex: devices -l, shell getprop).' };
  }

  // Block dangerous host-side server manipulation commands unless explicitly allowed
  const subcommand = tokens[0];
  const blockedSubcommands = new Set(['ppp', 'jdwp']);
  if (blockedSubcommands.has(subcommand)) {
    return { ok: false, error: `Subcomando '${subcommand}' não permitido neste terminal.` };
  }

  return { ok: true, args: tokens };
}
