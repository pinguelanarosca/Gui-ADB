import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyPackage,
  isEssentialPackage,
  isSafeAndroidPath,
  isSafeCleanPath,
  isSafeUserName,
  isValidPackageName,
  parseSafeAdbCommand,
  quotePosixShellArg,
} from './safety';

test('classifyPackage differentiates user, system, and essential critical packages', () => {
  const sysUi = classifyPackage('com.android.systemui', '/system/priv-app/SystemUI/SystemUI.apk', true);
  assert.equal(sysUi.category, 'essential');
  assert.equal(sysUi.isEssential, true);

  const bloat = classifyPackage('com.miui.analytics', '/product/app/Analytics/Analytics.apk', true);
  assert.equal(bloat.category, 'system');
  assert.equal(bloat.isEssential, false);

  const userApp = classifyPackage('org.mozilla.firefox', '/data/app/firefox/base.apk', false);
  assert.equal(userApp.category, 'user');
  assert.equal(userApp.isSystem, false);
});

test('isEssentialPackage detects critical prefixes and core packages', () => {
  assert.equal(isEssentialPackage('android').essential, true);
  assert.equal(isEssentialPackage('com.google.android.gms').essential, true);
  assert.equal(isEssentialPackage('com.spotify.music').essential, false);
});

test('isValidPackageName and isSafeCleanPath block traversal and protected roots', () => {
  assert.equal(isValidPackageName('com.example.app_1'), true);
  assert.equal(isValidPackageName('com.example;rm -rf /'), false);

  assert.equal(isSafeCleanPath('/sdcard/DCIM/.thumbnails/cache.0'), true);
  assert.equal(isSafeCleanPath('/sdcard'), false);
  assert.equal(isSafeCleanPath('/system/bin/sh'), false);
  assert.equal(isSafeCleanPath('/sdcard/../data'), false);
});

test('isSafeAndroidPath rejects relative paths, .. segments, and control characters', () => {
  assert.equal(isSafeAndroidPath('/sdcard/Minha Pasta/foto (1).jpg'), true);
  assert.equal(isSafeAndroidPath('/sdcard/file;touch /tmp/x'), true); // Safe only when POSIX-quoted downstream
  assert.equal(isSafeAndroidPath('sdcard/Download'), false);
  assert.equal(isSafeAndroidPath('/sdcard/foo/../bar'), false);
  assert.equal(isSafeAndroidPath('/sdcard/foo\nrm -rf /'), false);
  assert.equal(isSafeAndroidPath('/sdcard/foo\x00bar'), false);
});

test('quotePosixShellArg safely wraps spaces, single quotes, and metacharacters', () => {
  assert.equal(quotePosixShellArg('/sdcard/Download/test.txt'), "'/sdcard/Download/test.txt'");
  assert.equal(quotePosixShellArg("/sdcard/a'b$(id).txt"), "'/sdcard/a'\\''b$(id).txt'");
  assert.equal(quotePosixShellArg('/sdcard/a; rm -rf /'), "'/sdcard/a; rm -rf /'");
});

test('isSafeUserName restricts to valid friendly names', () => {
  assert.equal(isSafeUserName('Trabalho 2'), true);
  assert.equal(isSafeUserName('Usuário_Teste-1'), true);
  assert.equal(isSafeUserName(''), false);
  assert.equal(isSafeUserName('Admin; id'), false);
  assert.equal(isSafeUserName('x'.repeat(41)), false);
});

test('parseSafeAdbCommand tokenizes cleanly and blocks shell injection operators including parentheses', () => {
  const okRes = parseSafeAdbCommand('adb shell "getprop ro.product.model"');
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.deepEqual(okRes.args, ['shell', 'getprop ro.product.model']);
  }

  const bad1 = parseSafeAdbCommand('devices; rm -rf /');
  assert.equal(bad1.ok, false);

  const bad2 = parseSafeAdbCommand('shell ls | grep foo');
  assert.equal(bad2.ok, false);

  const bad3 = parseSafeAdbCommand('shell $(whoami)');
  assert.equal(bad3.ok, false);

  const bad4 = parseSafeAdbCommand('shell echo (subshell)');
  assert.equal(bad4.ok, false);
});
