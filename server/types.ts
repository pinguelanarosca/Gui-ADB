export type TransportType = 'usb' | 'wifi' | 'emulator' | 'unknown';

export interface AdbBinaryStatus {
  adbAvailable: boolean;
  adbVersion: string | null;
  adbPath: string | null;
  scrcpyAvailable: boolean;
  scrcpyVersion: string | null;
  scrcpyPath: string | null;
  gitAvailable: boolean;
  gitVersion: string | null;
}

export interface AdbDeviceSummary {
  serial: string;
  state: 'device' | 'offline' | 'unauthorized' | 'recovery' | 'sideload' | 'unknown';
  transport: TransportType;
  product?: string;
  model?: string;
  deviceCode?: string;
  transportId?: string;
  ipAddress?: string;
}

export interface DeviceCapabilities {
  sdkLevel: number;
  androidVersion: string;
  manufacturer: string;
  brand: string;
  model: string;
  device: string;
  oemSkin: 'MIUI/HyperOS' | 'OneUI' | 'ColorOS/OxygenOS' | 'Pixel/AOSP' | 'Motorola' | 'EMUI' | 'Other';
  supportsMultiUser: boolean;
  supportsSecondaryUsers: boolean;
  supportsManagedProfile: boolean;
  supportsPrivateSpace: boolean;
  maxUsers: number | null;
  supportsCmdPackage: boolean;
  supportsTrimCaches: boolean;
  supportsAppOps: boolean;
  supportsPrivateDns: boolean;
  supportsWirelessDebugging: boolean;
  supportsAdbBackup: boolean;
  supportsBugreport: boolean;
  hasToybox: boolean;
  hasStat: boolean;
  hasMd5sum: boolean;
  hasSha256sum: boolean;
  scopedStorageRestricted: boolean;
  isRooted: boolean;
}

export interface DeviceOverview {
  serial: string;
  transport: TransportType;
  model: string;
  manufacturer: string;
  brand: string;
  codename: string;
  androidVersion: string;
  sdkLevel: number;
  securityPatch: string;
  buildId: string;
  abi: string;
  uptimeSeconds: number | null;
  capabilities: DeviceCapabilities;
  battery: {
    level: number | null;
    status: string;
    plugged: string;
    temperatureC: number | null;
    voltageMv: number | null;
    health: string;
    technology: string;
  };
  memory: {
    totalBytes: number | null;
    availableBytes: number | null;
    usedBytes: number | null;
    swapTotalBytes: number | null;
    swapFreeBytes: number | null;
  };
  storage: {
    totalBytes: number | null;
    usedBytes: number | null;
    freeBytes: number | null;
    appsBytes: number | null;
    mediaBytes: number | null;
    otherBytes: number | null;
  };
  counts: {
    runningProcesses: number | null;
    totalPackages: number | null;
    systemPackages: number | null;
    userPackages: number | null;
    usersCount: number | null;
    usersSummary: string | null;
  };
  network: {
    wifiSsid: string | null;
    ipAddress: string | null;
    privateDnsMode: string | null;
    privateDnsSpecifier: string | null;
  };
}

export type AppCategory = 'user' | 'system' | 'essential';

export interface InstalledApp {
  packageName: string;
  apkPath: string;
  category: AppCategory;
  isSystem: boolean;
  isUpdatedSystem: boolean;
  isEssential: boolean;
  essentialReason?: string;
  enabled: boolean;
  installedForUser: boolean;
  versionName?: string;
  versionCode?: string;
  installer?: string;
  uid?: string;
  targetSdk?: number;
  userId: number;
  appName?: string | null;
  hasIcon?: boolean;
  metadataStatus?: 'pending' | 'ready' | 'unavailable';
  metadataVersion?: string;
}

export interface AppMetadataBatchItem {
  packageName: string;
  userId: number;
  appName: string | null;
  hasIcon: boolean;
  metadataStatus: 'ready' | 'unavailable';
  metadataVersion?: string;
}

export interface AndroidUser {
  id: number;
  name: string;
  flags: string;
  flagLabels?: string[];
  userTypeString?: string;
  running: boolean;
  isCurrent?: boolean;
  type: 'primary' | 'work' | 'clone' | 'private' | 'guest' | 'restricted' | 'secondary';
}

export interface AppPermissionInfo {
  name: string;
  shortName: string;
  granted: boolean;
  isRuntime: boolean;
  flags: string[];
}

export interface AppOpInfo {
  op: string;
  mode: 'allow' | 'ignore' | 'deny' | 'default' | 'foreground' | string;
  rawLine: string;
}

export interface RunningProcess {
  pid: number;
  user: string;
  userId?: number | null;
  packageName: string;
  rssKb: number;
  vszKb: number;
  cpuPercent?: number;
  state: string;
  isEssential?: boolean;
  essentialReason?: string;
}

export interface RunningServiceInfo {
  packageName: string;
  serviceName: string;
  processName: string;
  pid: number | null;
  uid: string | null;
  started: boolean;
}

export interface AndroidFileEntry {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'link';
  sizeBytes: number;
  permissions: string;
  modifiedAt: string;
}

export interface LargeFileItem {
  path: string;
  name: string;
  sizeBytes: number;
  modifiedAt: string;
  extension: string;
}

export interface StorageCategorySummary {
  category: string;
  count: number;
  totalBytes: number;
}

export interface DuplicateGroup {
  signature: string;
  sizeBytes: number;
  totalWastedBytes: number;
  files: Array<{
    path: string;
    name: string;
    modifiedAt: string;
  }>;
}

export interface StorageAnalysisResult {
  scannedPath: string;
  totalScannedFiles: number;
  directories: Array<{ path: string; name: string; sizeBytes: number }>;
  largeFiles: LargeFileItem[];
  oldFiles?: LargeFileItem[];
  categoryBreakdown?: StorageCategorySummary[];
  duplicateGroups: DuplicateGroup[];
  duplicatesHashedWith?: 'sha256' | 'md5' | 'size_name';
  duplicatesTruncated?: boolean;
  limitations: string[];
}

export interface CleanableCategory {
  id: string;
  label: string;
  description: string;
  pathOrScope: string;
  estimatedBytes: number;
  itemCount: number;
  type: 'cache' | 'temp' | 'thumbnails' | 'empty_dirs' | 'apk' | 'app_data_warning';
  requiresRootOrBlocked?: boolean;
  note?: string;
  samplePaths: string[];
  allPaths?: string[];
  truncated?: boolean;
}

export interface StorageVolumeInfo {
  id: string;
  label: string;
  path: string;
  type: 'internal' | 'external' | 'otg' | 'other';
  totalBytes?: number | null;
  freeBytes?: number | null;
}

export interface BackupArchiveInfo {
  id: string;
  name: string;
  kind: 'adb_ab' | 'media_snapshot' | 'apk_bundle' | 'settings_json';
  path: string;
  sizeBytes: number;
  isDirectory?: boolean;
  createdAt: string;
  deviceSerial?: string;
  deviceModel?: string;
  userId?: number;
  sha256?: string;
  packages?: string[];
  notes?: string;
}

export interface ExportedApkEntry {
  packageName: string;
  files: string[];
  totalBytes: number;
  updatedAt: string;
}

export interface ScrcpyCapabilities {
  available: boolean;
  version: string | null;
  supportsFullscreen: boolean;
  supportsNoAudio: boolean;
  supportsNoControl: boolean;
  supportsNoClipboardAutosync: boolean;
  orientationFlag: 'lock-video-orientation' | 'orientation';
}

export interface AdvancedSettingsSnapshot {
  windowAnimationScale: string | null;
  transitionAnimationScale: string | null;
  animatorDurationScale: string | null;
  screenOffTimeoutMs: string | null;
  screenBrightness?: string | null;
  screenBrightnessMode?: string | null;
  accelerometerRotation?: string | null;
  stayOnWhilePluggedIn: string | null;
  showTouches: string | null;
  pointerLocation: string | null;
  fontScale: string | null;
  nightMode: string | null;
  privateDnsMode: string | null;
  privateDnsSpecifier: string | null;
  wmDensityPhysical: string | null;
  wmDensityOverride: string | null;
  wmSizePhysical: string | null;
  wmSizeOverride: string | null;
  usbConfiguration: string | null;
  adbWifiEnabled: string | null;
}

export interface DiagnosticReport {
  generatedAt: string;
  overview: DeviceOverview;
  sensors: string[];
  networkInterfaces: Array<{ name: string; addresses: string[]; state: string }>;
  thermalZones: Array<{ type: string; tempC: number }>;
  batteryDetails: Record<string, string>;
  displayInfo: string;
  cpuInfo?: {
    hardware: string | null;
    cores: number;
    frequenciesMhz: number[];
  };
  connectivity?: {
    wifiEnabled: boolean | null;
    wifiSsid: string | null;
    bluetoothEnabled: boolean | null;
    bluetoothName: string | null;
  };
}

export type OperationType =
  | 'app_install'
  | 'app_uninstall'
  | 'app_disable'
  | 'app_enable'
  | 'app_restore'
  | 'app_export_apk'
  | 'app_clear_cache'
  | 'app_clear_data'
  | 'clean_trim_caches'
  | 'clean_paths'
  | 'permission_grant'
  | 'permission_revoke'
  | 'process_force_stop'
  | 'setting_update'
  | 'file_delete'
  | 'file_push'
  | 'file_pull'
  | 'device_reboot'
  | 'batch_custom';

export type OperationStatus = 'pending' | 'running' | 'completed' | 'partial' | 'failed' | 'cancelled';

export type OperationResultStatus = 'success' | 'confirmed_failure' | 'unexecuted' | 'unknown_result';

export interface OperationQueuedItem {
  itemId: string;
  target: string;
  params?: Record<string, unknown>;
}

export interface OperationItemResult {
  itemId?: string;
  target: string;
  success: boolean;
  resultStatus?: OperationResultStatus;
  message: string;
  stdout?: string;
  stderr?: string;
  reversible?: boolean;
  revertPayload?: {
    action: string;
    params: Record<string, unknown>;
  };
}

export interface OperationJob {
  id: string;
  title: string;
  type: OperationType;
  deviceSerial: string;
  userId: number;
  destructive: boolean;
  status: OperationStatus;
  progress: number;
  totalItems: number;
  completedItems: number;
  currentTarget?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  results: OperationItemResult[];
  error?: string;
  reversibleCount: number;
  revertedAt?: string;
  retriedFromJobId?: string;
  averageItemMs?: number;
  estimatedRemainingMs?: number;
  queuedItems?: Array<{
    itemId?: string;
    target: string;
    params?: Record<string, unknown>;
  }>;
}

export interface TerminalFavorite {
  id: string;
  name: string;
  command: string;
  category: string;
  description?: string;
}

export interface TerminalHistoryEntry {
  id: string;
  command: string;
  deviceSerial: string | null;
  executedAt: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export type UpdaterPhase =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'waiting_adb'
  | 'downloading'
  | 'installing_deps'
  | 'building'
  | 'validating'
  | 'installing'
  | 'restarting'
  | 'rolled_back'
  | 'error';

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
}

export interface UpdaterConfig {
  autoUpdateEnabled: boolean;
  checkIntervalMinutes: number;
  remoteName: string;
  repoUrl: string;
  branch: string;
}

export interface UpdaterHistoryEntry {
  id: string;
  timestamp: string;
  fromCommit: string;
  toCommit: string;
  status: 'success' | 'rolled_back' | 'failed' | 'no_changes';
  message: string;
  changelog: GitCommitInfo[];
  durationMs: number;
}

export interface FailedCommitRecord {
  commit: string;
  failedAt: string;
  reason: string;
  attempts: number;
}

export interface UpdaterStatus {
  installedVersion: string;
  currentCommit: string;
  currentShortCommit: string;
  remoteCommit: string | null;
  remoteShortCommit: string | null;
  hasUpdate: boolean;
  phase: UpdaterPhase;
  progress: number;
  statusMessage: string;
  lastCheckedAt: string | null;
  isDirtyWorkingTree: boolean;
  dirtyFiles: string[];
  changelog: GitCommitInfo[];
  config: UpdaterConfig;
  history: UpdaterHistoryEntry[];
  lastGoodBackupPath: string | null;
  lastError: string | null;
  activeAdbOperations: number;
  blockedCommits?: FailedCommitRecord[];
}

export interface AppSettings {
  defaultExportDir: string;
  refreshIntervalSeconds: number;
  confirmDestructiveBatches: boolean;
  protectEssentialPackages: boolean;
  updater: UpdaterConfig;
}
