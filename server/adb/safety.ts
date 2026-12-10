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

export function isSafeAndroidPath(androidPath: string): boolean {
  if (!androidPath || !androidPath.startsWith('/')) return false;
  if (/[\x00-\x1f\x7f]/.test(androidPath)) return false;
  const segments = androidPath.split('/');
  if (segments.some((seg) => seg === '..')) return false;
  return true;
}

export function isSafeUserName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 40) return false;
  return /^[a-zA-Z0-9À-ÿ _.-]+$/.test(trimmed);
}

export function isSafeCleanPath(androidPath: string): boolean {
  if (!isSafeAndroidPath(androidPath)) return false;
  // Never allow deleting system roots or user entire /sdcard directly
  const forbiddenExact = new Set([
    '/',
    '/sdcard',
    '/sdcard/',
    '/storage',
    '/storage/emulated',
    '/storage/emulated/0',
    '/storage/emulated/0/',
    '/data',
    '/system',
  ]);
  if (forbiddenExact.has(androidPath.replace(/\/+$/, '') || '/')) return false;
  return (
    androidPath.startsWith('/sdcard/') ||
    androidPath.startsWith('/storage/emulated/0/')
  );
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
