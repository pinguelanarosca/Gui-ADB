export interface SplitApkAnalysis {
  valid: boolean;
  baseApk: string | null;
  splitApks: string[];
  reason?: string;
}

const SPLIT_NAME_PATTERN =
  /^(?:split_.*|config\..*|base[-_.](?:arm|x86|armeabi|mdpi|hdpi|xhdpi|xxhdpi|xxxhdpi|tvdpi|nodpi|anydpi|[a-z]{2}(?:_[A-Z]{2})?).*|.*[-_.](?:arm64[-_]?v8a|armeabi[-_]?v7a|x86_64|x86|mdpi|hdpi|xhdpi|xxhdpi|xxxhdpi|tvdpi|nodpi|anydpi))\.apk$/i;

export function isSplitApkFilename(fileName: string): boolean {
  const lower = fileName.trim().toLowerCase();
  if (!lower.endsWith('.apk')) return false;
  if (lower === 'base.apk') return false;
  return SPLIT_NAME_PATTERN.test(fileName.trim());
}

export function analyzeSplitApkSelection(fileNames: string[]): SplitApkAnalysis {
  if (fileNames.length === 0) {
    return { valid: false, baseApk: null, splitApks: [], reason: 'Nenhum arquivo APK selecionado.' };
  }

  for (const name of fileNames) {
    if (!name.toLowerCase().endsWith('.apk')) {
      return {
        valid: false,
        baseApk: null,
        splitApks: [],
        reason: `Arquivo inválido para install-multiple (${name}). Envie apenas arquivos .apk.`,
      };
    }
  }

  if (fileNames.length === 1) {
    return {
      valid: true,
      baseApk: fileNames[0],
      splitApks: [],
    };
  }

  const explicitBase = fileNames.filter((n) => n.trim().toLowerCase() === 'base.apk');
  const splits = fileNames.filter((n) => isSplitApkFilename(n));
  const nonSplits = fileNames.filter((n) => !isSplitApkFilename(n));

  if (explicitBase.length > 1) {
    return {
      valid: false,
      baseApk: null,
      splitApks: [],
      reason: 'Múltiplos arquivos base.apk detectados. Use o modo "APKs Independentes" para instalar apps distintos.',
    };
  }

  if (nonSplits.length > 1) {
    return {
      valid: false,
      baseApk: null,
      splitApks: [],
      reason:
        `Foram detectados ${nonSplits.length} APKs principais distintos (${nonSplits.slice(0, 3).join(', ')}). ` +
        'Para instalar vários aplicativos separados, utilize o modo "APKs Independentes".',
    };
  }

  if (splits.length === 0 && fileNames.length > 1) {
    return {
      valid: false,
      baseApk: null,
      splitApks: [],
      reason:
        'Nenhum componente split (split_*.apk / config.*.apk / ABI / DPI) identificado. Não é permitido agrupar APKs arbitrários como Split APKs.',
    };
  }

  const baseApk = explicitBase[0] || nonSplits[0] || null;
  if (!baseApk) {
    return {
      valid: false,
      baseApk: null,
      splitApks: splits,
      reason: 'APK base não identificado na seleção (inclua base.apk ou o APK principal junto aos splits).',
    };
  }

  return {
    valid: true,
    baseApk,
    splitApks: fileNames.filter((n) => n !== baseApk),
  };
}

export function formatApkInstallError(rawOutput: string): string {
  const out = rawOutput || '';
  if (out.includes('INSTALL_FAILED_MISSING_SPLIT')) {
    return 'Incompatibilidade de Split APKs (INSTALL_FAILED_MISSING_SPLIT): faltam splits obrigatórios de ABI, idioma ou densidade para este dispositivo.';
  }
  if (out.includes('INSTALL_FAILED_INVALID_APK')) {
    return 'APK inválido ou incompatível (INSTALL_FAILED_INVALID_APK): os splits selecionados não pertencem ao mesmo pacote ou estão corrompidos.';
  }
  if (out.includes('INSTALL_FAILED_UPDATE_INCOMPATIBLE') || out.includes('INSTALL_FAILED_SHARED_USER_INCOMPATIBLE')) {
    return 'Assinatura incompatível com a versão já instalada no dispositivo (INSTALL_FAILED_UPDATE_INCOMPATIBLE).';
  }
  if (out.includes('INSTALL_FAILED_VERSION_DOWNGRADE')) {
    return 'Versão mais antiga que a instalada (INSTALL_FAILED_VERSION_DOWNGRADE). Ative a opção de downgrade se desejar tentar.';
  }
  if (out.includes('INSTALL_FAILED_NO_MATCHING_ABIS')) {
    return 'Arquitetura de CPU incompatível (INSTALL_FAILED_NO_MATCHING_ABIS): faltam bibliotecas nativas para a ABI do aparelho.';
  }
  return out || 'Falha ao instalar APK(s) via ADB.';
}
