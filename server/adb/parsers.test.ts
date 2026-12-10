import assert from 'node:assert/strict';
import test from 'node:test';
import {
  categorizeFileExtension,
  classifyAndroidUserType,
  detectOemSkin,
  enrichUsersWithDumpsysUser,
  parseAdbDevicesOutput,
  parseAppOpsOutput,
  parseBatteryDumpsys,
  parseCpuInfoOutput,
  parseDfOutput,
  parseDumpsysPermissions,
  parseGetpropOutput,
  parseLogcatLine,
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

test('parseUsersOutput and enrichUsersWithDumpsysUser detect Private Space, Work, Clone, and flags', () => {
  const raw = `Users:
  UserInfo{0:Owner:4c13} running
  UserInfo{10:Work profile:1030} running
  UserInfo{11:Private:1030} running
  UserInfo{999:XSpace:1010}`;
  const dumpsys = `Users:
  UserInfo{0:Owner:4c13}
    Type: android.os.usertype.full.SYSTEM
  UserInfo{10:Work profile:1030}
    Type: android.os.usertype.profile.MANAGED
  UserInfo{11:Private:1030}
    Type: android.os.usertype.profile.PRIVATE
  UserInfo{999:XSpace:1010}
    Type: android.os.usertype.profile.CLONE`;

  const base = parseUsersOutput(raw, 0);
  const users = enrichUsersWithDumpsysUser(base, dumpsys, 0);
  assert.equal(users.length, 4);
  assert.equal(users[0].type, 'primary');
  assert.equal(users[0].isCurrent, true);
  assert.ok(users[0].flagLabels?.includes('PRIMARY'));
  assert.equal(users[1].type, 'work');
  assert.equal(users[2].type, 'private');
  assert.equal(users[3].type, 'clone');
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

test('parseAppOpsOutput, parseRunningServicesOutput, parseStorageVolumesOutput, Wi-Fi SSID, and CPU info', () => {
  const appOps = parseAppOpsOutput(`Uid mode: COARSE_LOCATION: foreground
COARSE_LOCATION: allow; time=+2h ago
RUN_IN_BACKGROUND: ignore`);
  assert.equal(appOps.length, 2);
  assert.equal(appOps[0].op, 'COARSE_LOCATION');
  assert.equal(appOps[0].mode, 'allow');
  assert.equal(appOps[1].mode, 'ignore');

  const services = parseRunningServicesOutput(`
  * ServiceRecord{a1b2c3 u0 com.whatsapp/.messaging.MessageService}
    processName=com.whatsapp
    uid=10210
    startRequested=true
    app=ProcessRecord{f4e5d6 14200:com.whatsapp/u0a210}
  * ServiceRecord{dead00 u0 com.example.app/.SyncService}
    processName=com.example.app:sync
    uid=10300
    startRequested=false
`);
  assert.equal(services.length, 2);
  assert.equal(services[0].packageName, 'com.whatsapp');
  assert.equal(services[0].pid, 14200);
  assert.equal(services[0].started, true);
  assert.equal(services[1].started, false);

  const volumes = parseStorageVolumesOutput(
    `emulated;0 mounted null\npublic:179,65 mounted 1A2B-3C4D\n`,
    `Filesystem 1K-blocks Used Available Use% Mounted on
/dev/fuse 110000000 50000000 60000000 45% /storage/emulated
/dev/block/vold/public:179,65 62000000 10000000 52000000 17% /storage/1A2B-3C4D`,
  );
  assert.equal(volumes.length, 2);
  assert.equal(volumes[0].path, '/sdcard');
  assert.equal(volumes[0].totalBytes, 110000000 * 1024);
  assert.equal(volumes[1].path, '/storage/1A2B-3C4D');
  assert.equal(volumes[1].type, 'external');
  assert.equal(volumes[1].freeBytes, 52000000 * 1024);

  assert.equal(parseWifiSsidFromOutput('Wifi is enabled\nWifiInfo SSID: "MeuWiFi_5G", BSSID: aa:bb'), 'MeuWiFi_5G');
  assert.equal(parseWifiSsidFromOutput('mWifiInfo SSID: <unknown ssid>'), null);

  const cpu = parseCpuInfoOutput(`processor : 0
processor : 1
processor : 2
Hardware : Qualcomm Technologies, Inc SM8450`);
  assert.equal(cpu.cores, 3);
  assert.equal(cpu.hardware, 'Qualcomm Technologies, Inc SM8450');
});

test('classifyAndroidUserType detecta MIUI Second Space/XSpace, parseUserIdFromPsUser e categorizeFileExtension', () => {
  assert.equal(classifyAndroidUserType(10, 'Segundo Espaço', '1010'), 'clone');
  assert.equal(classifyAndroidUserType(12, 'Second Space', '1010'), 'clone');
  assert.equal(classifyAndroidUserType(999, 'Apps Duplos', '1010', 'miui.os.usertype.XSPACE'), 'clone');

  assert.equal(parseUserIdFromPsUser('u0_a210'), 0);
  assert.equal(parseUserIdFromPsUser('u10_a45'), 10);
  assert.equal(parseUserIdFromPsUser('u999_a12'), 999);
  assert.equal(parseUserIdFromPsUser('system'), null);
  assert.equal(parseUserIdFromPsUser('root'), null);

  assert.equal(categorizeFileExtension('.MP4'), 'Vídeos');
  assert.equal(categorizeFileExtension('.heic'), 'Imagens');
  assert.equal(categorizeFileExtension('.flac'), 'Áudio');
  assert.equal(categorizeFileExtension('.pdf'), 'Documentos');
  assert.equal(categorizeFileExtension('.apks'), 'APKs');
  assert.equal(categorizeFileExtension('.7z'), 'Compactados');
  assert.equal(categorizeFileExtension('.bin'), 'Outros');
});
