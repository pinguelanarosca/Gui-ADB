import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyPackage,
  isEssentialPackage,
  isSafeCleanPath,
  isValidPackageName,
  parseSafeAdbCommand,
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

test('parseSafeAdbCommand tokenizes cleanly and blocks shell injection operators', () => {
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
});
