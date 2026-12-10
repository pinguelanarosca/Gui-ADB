import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectOemSkin,
  parseAdbDevicesOutput,
  parseBatteryDumpsys,
  parseDfOutput,
  parseDumpsysPermissions,
  parseGetpropOutput,
  parseLogcatLine,
  parseLsOutput,
  parsePackageListLines,
  parseProcMeminfo,
  parsePsOutput,
  parseUsersOutput,
} from './parsers';

test('parseAdbDevicesOutput parses USB, Wi-Fi and unauthorized devices', () => {
  const sample = `List of devices attached
1234567890abcdef       device usb:1-2 product:sweet model:Redmi_Note_12 device:tapas transport_id:1
192.168.1.45:5555      device product:starqlte model:SM_G960U transport_id:2
ABCD1234               unauthorized usb:1-3 transport_id:3
`;
  const devices = parseAdbDevicesOutput(sample);
  assert.equal(devices.length, 3);
  assert.equal(devices[0].transport, 'usb');
  assert.equal(devices[0].model, 'Redmi Note 12');
  assert.equal(devices[1].transport, 'wifi');
  assert.equal(devices[1].ipAddress, '192.168.1.45');
  assert.equal(devices[2].state, 'unauthorized');
});

test('parseGetpropOutput and detectOemSkin identify MIUI/HyperOS and SDK', () => {
  const raw = `[ro.build.version.sdk]: [34]
[ro.build.version.release]: [14]
[ro.product.manufacturer]: [Xiaomi]
[ro.product.brand]: [Redmi]
[ro.miui.ui.version.name]: [V140]`;
  const props = parseGetpropOutput(raw);
  assert.equal(props['ro.build.version.sdk'], '34');
  assert.equal(detectOemSkin('Xiaomi', 'Redmi', props), 'MIUI/HyperOS');
});

test('parseBatteryDumpsys parses percentage, temperature, and status', () => {
  const raw = `Current Battery Service state:
  AC powered: false
  USB powered: true
  status: 2
  health: 2
  level: 78
  scale: 100
  voltage: 4120
  temperature: 330
  technology: Li-poly`;
  const bat = parseBatteryDumpsys(raw);
  assert.equal(bat.level, 78);
  assert.equal(bat.status, 'Carregando');
  assert.equal(bat.plugged, 'USB');
  assert.equal(bat.temperatureC, 33);
  assert.equal(bat.voltageMv, 4120);
  assert.equal(bat.health, 'Boa');
});

test('parseProcMeminfo and parseDfOutput compute exact byte metrics', () => {
  const memRaw = `MemTotal:        8000000 kB
MemFree:         1000000 kB
MemAvailable:    3800000 kB
SwapTotal:       2000000 kB
SwapFree:        1500000 kB`;
  const mem = parseProcMeminfo(memRaw);
  assert.equal(mem.totalBytes, 8000000 * 1024);
  assert.equal(mem.availableBytes, 3800000 * 1024);
  assert.equal(mem.usedBytes, 4200000 * 1024);

  const dfRaw = `Filesystem     1K-blocks     Used Available Use% Mounted on
/dev/block/dm-5 110000000 80000000  30000000  73% /data`;
  const df = parseDfOutput(dfRaw);
  assert.equal(df.totalBytes, 110000000 * 1024);
  assert.equal(df.usedBytes, 80000000 * 1024);
  assert.equal(df.freeBytes, 30000000 * 1024);
});

test('parseUsersOutput parses primary, work profile and clone users', () => {
  const raw = `Users:
  UserInfo{0:Owner:4c13} running
  UserInfo{10:Work profile:1030} running
  UserInfo{999:XSpace:1010}`;
  const users = parseUsersOutput(raw);
  assert.equal(users.length, 3);
  assert.equal(users[0].type, 'primary');
  assert.equal(users[1].type, 'work');
  assert.equal(users[2].type, 'clone');
});

test('parsePackageListLines handles apk paths with equals signs cleanly', () => {
  const raw = `package:/data/app/~~abc==/com.example.app-xyz==/base.apk=com.example.app
package:/system/priv-app/SystemUI/SystemUI.apk=com.android.systemui`;
  const pkgs = parsePackageListLines(raw);
  assert.equal(pkgs.length, 2);
  assert.equal(pkgs[0].packageName, 'com.example.app');
  assert.equal(pkgs[0].apkPath, '/data/app/~~abc==/com.example.app-xyz==/base.apk');
});

test('parsePsOutput, parseLsOutput, parseDumpsysPermissions and parseLogcatLine', () => {
  const psRaw = `USER           PID     VSZ     RSS S NAME
u0_a210      12450 1500000  180000 S com.whatsapp
root            22       0       0 S [kworker]`;
  const procs = parsePsOutput(psRaw);
  assert.equal(procs.length, 1);
  assert.equal(procs[0].pid, 12450);

  const lsRaw = `total 12
drwxrwx--x 4 root sdcard_rw 4096 2026-01-24 14:20 Download
-rw-rw---- 1 root sdcard_rw 2048 2026-01-24 14:22 foto viagem.jpg`;
  const entries = parseLsOutput(lsRaw, '/sdcard');
  assert.equal(entries.length, 2);
  assert.equal(entries[0].type, 'dir');
  assert.equal(entries[1].name, 'foto viagem.jpg');

  const permRaw = `    install permissions:
      android.permission.INTERNET: granted=true
    runtime permissions:
      android.permission.CAMERA: granted=false, flags=[ USER_SET ]`;
  const perms = parseDumpsysPermissions(permRaw);
  assert.equal(perms.length, 2);
  assert.equal(perms[1].isRuntime, true);
  assert.equal(perms[1].granted, false);

  const logEntry = parseLogcatLine('01-24 14:27:05.123  1234  5678 E ActivityManager: Crash detected');
  assert.equal(logEntry.level, 'E');
  assert.equal(logEntry.tag, 'ActivityManager');
});
