import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeSplitApkSelection, formatApkInstallError, isSplitApkFilename } from './apkSplit';

test('isSplitApkFilename identifica splits oficiais e ignora APKs principais', () => {
  assert.equal(isSplitApkFilename('split_config.arm64_v8a.apk'), true);
  assert.equal(isSplitApkFilename('config.xxhdpi.apk'), true);
  assert.equal(isSplitApkFilename('split_config.pt_BR.apk'), true);
  assert.equal(isSplitApkFilename('base.arm64-v8a.apk'), true);

  assert.equal(isSplitApkFilename('base.apk'), false);
  assert.equal(isSplitApkFilename('whatsapp.apk'), false);
  assert.equal(isSplitApkFilename('notes.txt'), false);
});

test('analyzeSplitApkSelection valida bundle Base + Splits e rejeita APKs independentes agrupados', () => {
  const validBundle = analyzeSplitApkSelection([
    'split_config.arm64_v8a.apk',
    'base.apk',
    'split_config.pt.apk',
  ]);
  assert.equal(validBundle.valid, true);
  assert.equal(validBundle.baseApk, 'base.apk');
  assert.deepEqual(validBundle.splitApks, ['split_config.arm64_v8a.apk', 'split_config.pt.apk']);

  const namedBaseBundle = analyzeSplitApkSelection([
    'meuapp.apk',
    'config.armeabi_v7a.apk',
    'config.xhdpi.apk',
  ]);
  assert.equal(namedBaseBundle.valid, true);
  assert.equal(namedBaseBundle.baseApk, 'meuapp.apk');

  const multiIndependent = analyzeSplitApkSelection(['app1.apk', 'app2.apk']);
  assert.equal(multiIndependent.valid, false);
  assert.match(multiIndependent.reason || '', /APKs Independentes/);

  const multiBase = analyzeSplitApkSelection(['base.apk', 'base.apk', 'split_config.arm64_v8a.apk']);
  assert.equal(multiBase.valid, false);
  assert.match(multiBase.reason || '', /Múltiplos arquivos base\.apk/);

  const splitsOnly = analyzeSplitApkSelection(['split_config.arm64_v8a.apk', 'split_config.xxhdpi.apk']);
  assert.equal(splitsOnly.valid, false);
  assert.match(splitsOnly.reason || '', /APK base não identificado/);

  const badExt = analyzeSplitApkSelection(['base.apk', 'payload.zip']);
  assert.equal(badExt.valid, false);
});

test('formatApkInstallError traduz códigos comuns do adb install / install-multiple', () => {
  assert.match(formatApkInstallError('Failure [INSTALL_FAILED_MISSING_SPLIT]'), /Faltam splits|faltam splits/i);
  assert.match(formatApkInstallError('Failure [INSTALL_FAILED_INVALID_APK]'), /mesmo pacote|corrompidos/i);
  assert.match(formatApkInstallError('Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE]'), /Assinatura incompatível/);
  assert.match(formatApkInstallError('Failure [INSTALL_FAILED_VERSION_DOWNGRADE]'), /downgrade/i);
  assert.match(formatApkInstallError('Failure [INSTALL_FAILED_NO_MATCHING_ABIS]'), /Arquitetura de CPU/);
});
