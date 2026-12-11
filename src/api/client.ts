import {
  AdbBinaryStatus,
  AdbDeviceSummary,
  AdvancedSettingsSnapshot,
  AndroidFileEntry,
  AndroidUser,
  AppMetadataBatchItem,
  AppOpInfo,
  AppPermissionInfo,
  AppSettings,
  BackupArchiveInfo,
  CleanableCategory,
  DeviceCapabilities,
  DeviceOverview,
  DiagnosticReport,
  ExportedApkEntry,
  InstalledApp,
  OperationJob,
  OperationType,
  RunningProcess,
  RunningServiceInfo,
  ScrcpyCapabilities,
  ScrcpySession,
  StorageAnalysisResult,
  StorageVolumeInfo,
  TerminalFavorite,
  TerminalHistoryEntry,
  UpdaterConfig,
  UpdaterStatus,
} from '../types/adb';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      (data as { error?: string; output?: string }).error ||
        (data as { output?: string }).output ||
        `Erro HTTP ${res.status}`,
    );
  }
  return data as T;
}

export const api = {
  getSystemStatus: () =>
    requestJson<{ binaries: AdbBinaryStatus; devices: AdbDeviceSummary[] }>('/api/system/status'),

  listDevices: () => requestJson<{ devices: AdbDeviceSummary[] }>('/api/devices'),

  connectWifi: (address: string) =>
    requestJson<{ ok: boolean; output: string }>('/api/devices/connect-wifi', {
      method: 'POST',
      body: JSON.stringify({ address }),
    }),

  pairWifi: (address: string, code: string) =>
    requestJson<{ ok: boolean; output: string }>('/api/devices/pair-wifi', {
      method: 'POST',
      body: JSON.stringify({ address, code }),
    }),

  disconnectWifi: (address?: string) =>
    requestJson<{ ok: boolean; output: string }>('/api/devices/disconnect-wifi', {
      method: 'POST',
      body: JSON.stringify({ address }),
    }),

  enableTcpip: (serial: string, port = 5555) =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/tcpip`, {
      method: 'POST',
      body: JSON.stringify({ port }),
    }),

  getDeviceOverview: (serial: string) =>
    requestJson<{ overview: DeviceOverview }>(`/api/devices/${encodeURIComponent(serial)}/overview`),

  getCapabilities: (serial: string) =>
    requestJson<{ capabilities: DeviceCapabilities }>(`/api/devices/${encodeURIComponent(serial)}/capabilities`),

  listApps: (serial: string, userId = 0) =>
    requestJson<{ apps: InstalledApp[] }>(`/api/devices/${encodeURIComponent(serial)}/apps?userId=${userId}`),

  fetchAppsMetadataBatch: (serial: string, packages: string[], userId = 0, signal?: AbortSignal) =>
    requestJson<{ items: AppMetadataBatchItem[] }>(
      `/api/devices/${encodeURIComponent(serial)}/apps/metadata/batch`,
      {
        method: 'POST',
        body: JSON.stringify({ packages, userId }),
        signal,
      },
    ),

  getAppIconUrl: (serial: string, packageName: string, userId = 0, version?: string) =>
    `/api/devices/${encodeURIComponent(serial)}/apps/${encodeURIComponent(packageName)}/icon?userId=${userId}${
      version ? `&v=${encodeURIComponent(version)}` : ''
    }`,

  getAppDetails: (serial: string, packageName: string) =>
    requestJson<{ details: Record<string, string>; permissions: AppPermissionInfo[] }>(
      `/api/devices/${encodeURIComponent(serial)}/apps/${encodeURIComponent(packageName)}/details`,
    ),

  launchApp: (serial: string, packageName: string, userId = 0) =>
    requestJson<{ ok: boolean; output: string }>(
      `/api/devices/${encodeURIComponent(serial)}/apps/${encodeURIComponent(packageName)}/launch`,
      {
        method: 'POST',
        body: JSON.stringify({ userId }),
      },
    ),

  openAppSettings: (serial: string, packageName: string, userId = 0) =>
    requestJson<{ ok: boolean; output: string }>(
      `/api/devices/${encodeURIComponent(serial)}/apps/${encodeURIComponent(packageName)}/open-settings`,
      {
        method: 'POST',
        body: JSON.stringify({ userId }),
      },
    ),

  listExportedApks: () =>
    requestJson<{ exported: ExportedApkEntry[] }>('/api/apps/exported'),

  reinstallExportedApks: (serial: string, packages: string[], userId = 0, downgrade = false) =>
    requestJson<{ job: OperationJob }>(
      `/api/devices/${encodeURIComponent(serial)}/apps/reinstall-exported`,
      {
        method: 'POST',
        body: JSON.stringify({ packages, userId, downgrade }),
      },
    ),

  installApk: async (serial: string, file: File, userId = 0, downgrade = false) => {
    const form = new FormData();
    form.append('apk', file);
    form.append('userId', String(userId));
    form.append('downgrade', String(downgrade));
    const res = await fetch(`/api/devices/${encodeURIComponent(serial)}/apps/install`, {
      method: 'POST',
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.output || `Erro HTTP ${res.status}`);
    return data as { ok: boolean; output: string };
  },

  installApksIndependent: async (serial: string, files: File[], userId = 0, downgrade = false) => {
    const form = new FormData();
    for (const file of files) {
      form.append('apks', file);
    }
    form.append('userId', String(userId));
    form.append('downgrade', String(downgrade));
    const res = await fetch(`/api/devices/${encodeURIComponent(serial)}/apps/install-independent`, {
      method: 'POST',
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.output || `Erro HTTP ${res.status}`);
    return data as { job: OperationJob };
  },

  installApksMultiple: async (serial: string, files: File[], userId = 0, downgrade = false) => {
    const form = new FormData();
    for (const file of files) {
      form.append('apks', file);
    }
    form.append('userId', String(userId));
    form.append('downgrade', String(downgrade));
    const res = await fetch(`/api/devices/${encodeURIComponent(serial)}/apps/install-multiple`, {
      method: 'POST',
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.output || `Erro HTTP ${res.status}`);
    return data as { ok: boolean; baseApk?: string; splitCount?: number; output: string };
  },

  listUsers: (serial: string) =>
    requestJson<{ users: AndroidUser[]; currentUserId?: number | null; maxUsers?: number | null }>(
      `/api/devices/${encodeURIComponent(serial)}/users`,
    ),

  createUser: (serial: string, name: string, type: 'secondary' | 'managed' | 'restricted' | 'private') =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/users`, {
      method: 'POST',
      body: JSON.stringify({ name, type }),
    }),

  switchUser: (serial: string, userId: number) =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/users/${userId}/switch`, {
      method: 'POST',
    }),

  startUser: (serial: string, userId: number) =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/users/${userId}/start`, {
      method: 'POST',
    }),

  stopUser: (serial: string, userId: number) =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/users/${userId}/stop`, {
      method: 'POST',
    }),

  removeUser: (serial: string, userId: number) =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/users/${userId}`, {
      method: 'DELETE',
    }),

  getAppPermissions: (serial: string, packageName: string) =>
    requestJson<{ permissions: AppPermissionInfo[] }>(
      `/api/devices/${encodeURIComponent(serial)}/apps/${encodeURIComponent(packageName)}/permissions`,
    ),

  getAppOps: (serial: string, packageName: string, userId = 0) =>
    requestJson<{ appops: AppOpInfo[] }>(
      `/api/devices/${encodeURIComponent(serial)}/apps/${encodeURIComponent(packageName)}/appops?userId=${userId}`,
    ),

  setAppOp: (
    serial: string,
    packageName: string,
    op: string,
    mode: 'allow' | 'ignore' | 'deny' | 'default' | 'foreground',
    userId = 0,
  ) =>
    requestJson<{ ok: boolean; output: string }>(
      `/api/devices/${encodeURIComponent(serial)}/apps/${encodeURIComponent(packageName)}/appops`,
      {
        method: 'POST',
        body: JSON.stringify({ op, mode, userId }),
      },
    ),

  scanCleaner: (serial: string, userId = 0) =>
    requestJson<{ categories: CleanableCategory[] }>(
      `/api/devices/${encodeURIComponent(serial)}/cleaner/scan?userId=${userId}`,
    ),

  analyzeStorage: (serial: string, dirPath = '/sdcard', minLargeMb = 25, userId = 0, minAgeDays = 90) =>
    requestJson<{ analysis: StorageAnalysisResult }>(
      `/api/devices/${encodeURIComponent(serial)}/storage/analyze?path=${encodeURIComponent(dirPath)}&minLargeMb=${minLargeMb}&userId=${userId}&minAgeDays=${minAgeDays}`,
    ),

  getStorageVolumes: (serial: string) =>
    requestJson<{ volumes: StorageVolumeInfo[] }>(`/api/devices/${encodeURIComponent(serial)}/files/volumes`),

  listFiles: (serial: string, dirPath = '/sdcard', userId = 0) =>
    requestJson<{ path: string; entries: AndroidFileEntry[] }>(
      `/api/devices/${encodeURIComponent(serial)}/files?path=${encodeURIComponent(dirPath)}&userId=${userId}`,
    ),

  existsAndroidPath: (serial: string, remotePath: string, userId = 0) =>
    requestJson<{ path: string; exists: boolean }>(
      `/api/devices/${encodeURIComponent(serial)}/files/exists?path=${encodeURIComponent(remotePath)}&userId=${userId}`,
    ),

  mkdirAndroid: (serial: string, dirPath: string, userId = 0) =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/files/mkdir`, {
      method: 'POST',
      body: JSON.stringify({ dirPath, userId }),
    }),

  renameAndroid: (
    serial: string,
    oldPath: string,
    newPath: string,
    opts?: { overwrite?: boolean; userId?: number },
  ) =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/files/rename`, {
      method: 'POST',
      body: JSON.stringify({ oldPath, newPath, overwrite: opts?.overwrite, userId: opts?.userId ?? 0 }),
    }),

  copyAndroid: (
    serial: string,
    srcPath: string,
    destPath: string,
    opts?: { overwrite?: boolean; userId?: number },
  ) =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/files/copy`, {
      method: 'POST',
      body: JSON.stringify({ srcPath, destPath, overwrite: opts?.overwrite, userId: opts?.userId ?? 0 }),
    }),

  getFileChecksum: (serial: string, remotePath: string, userId = 0) =>
    requestJson<{ path: string; md5: string | null; sha256: string | null }>(
      `/api/devices/${encodeURIComponent(serial)}/files/checksum?path=${encodeURIComponent(remotePath)}&userId=${userId}`,
    ),

  previewTextFile: (serial: string, remotePath: string, userId = 0) =>
    requestJson<{ path: string; content: string; truncated: boolean }>(
      `/api/devices/${encodeURIComponent(serial)}/files/preview?path=${encodeURIComponent(remotePath)}&userId=${userId}`,
    ),

  uploadFileToAndroid: async (serial: string, file: File, destDir: string, overwrite = false, userId = 0) => {
    const form = new FormData();
    form.append('file', file);
    form.append('destDir', destDir);
    form.append('overwrite', String(overwrite));
    form.append('userId', String(userId));
    const res = await fetch(`/api/devices/${encodeURIComponent(serial)}/files/upload`, {
      method: 'POST',
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.output || `Erro HTTP ${res.status}`);
    return data as { ok: boolean; target: string; output: string };
  },

  getDownloadFileUrl: (serial: string, remotePath: string, userId = 0) =>
    `/api/devices/${encodeURIComponent(serial)}/files/download?path=${encodeURIComponent(remotePath)}&userId=${userId}`,

  listProcesses: (serial: string) =>
    requestJson<{ processes: RunningProcess[] }>(`/api/devices/${encodeURIComponent(serial)}/processes`),

  listRunningServices: (serial: string) =>
    requestJson<{ services: RunningServiceInfo[] }>(`/api/devices/${encodeURIComponent(serial)}/processes/services`),

  getTopActivity: (serial: string) =>
    requestJson<{ topActivity: string | null }>(`/api/devices/${encodeURIComponent(serial)}/processes/top-activity`),

  getAdvancedSettings: (serial: string) =>
    requestJson<{ settings: AdvancedSettingsSnapshot }>(`/api/devices/${encodeURIComponent(serial)}/settings`),

  getDiagnostics: (serial: string) =>
    requestJson<{ report: DiagnosticReport }>(`/api/devices/${encodeURIComponent(serial)}/diagnostics`),

  generateBugreportBlob: async (serial: string) => {
    const res = await fetch(`/api/devices/${encodeURIComponent(serial)}/bugreport`, { method: 'POST' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error((err as { error?: string }).error || `Erro HTTP ${res.status}`);
    }
    const disposition = res.headers.get('content-disposition') || '';
    const match = disposition.match(/filename="?([^"]+)"?/i);
    return {
      blob: await res.blob(),
      fileName: match?.[1] || `bugreport-${serial}.zip`,
    };
  },

  sendPowerKeyEvent: (serial: string, action: 'power' | 'wakeup' | 'sleep') =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/power/keyevent`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  getScrcpyCapabilities: () =>
    requestJson<{ capabilities: ScrcpyCapabilities }>('/api/scrcpy/capabilities'),

  getScrcpySessions: () => requestJson<{ sessions: ScrcpySession[] }>('/api/scrcpy/sessions'),

  startScrcpy: (opts: {
    serial: string;
    maxSize?: number;
    videoBitRateMbps?: number;
    maxFps?: number;
    stayAwake?: boolean;
    turnScreenOff?: boolean;
    showTouches?: boolean;
    noAudio?: boolean;
    borderless?: boolean;
    fullscreen?: boolean;
    noControl?: boolean;
    alwaysOnTop?: boolean;
    lockOrientation?: string;
    noClipboardAutosync?: boolean;
    recordFile?: string;
  }) =>
    requestJson<{ session: ScrcpySession }>('/api/scrcpy/start', {
      method: 'POST',
      body: JSON.stringify(opts),
    }),

  stopScrcpy: (serial: string) =>
    requestJson<{ stopped: boolean }>('/api/scrcpy/stop', {
      method: 'POST',
      body: JSON.stringify({ serial }),
    }),

  clearLogcat: (serial: string) =>
    requestJson<{ ok: boolean }>(`/api/devices/${encodeURIComponent(serial)}/logcat/clear`, {
      method: 'POST',
    }),

  getTerminalData: () =>
    requestJson<{ history: TerminalHistoryEntry[]; favorites: TerminalFavorite[] }>('/api/terminal/data'),

  executeTerminal: (command: string, serial: string | null) =>
    requestJson<{ entry: TerminalHistoryEntry }>('/api/terminal/execute', {
      method: 'POST',
      body: JSON.stringify({ command, serial }),
    }),

  clearTerminalHistory: () =>
    requestJson<{ ok: boolean }>('/api/terminal/history', { method: 'DELETE' }),

  addTerminalFavorite: (fav: { name: string; command: string; category: string; description?: string }) =>
    requestJson<{ favorites: TerminalFavorite[] }>('/api/terminal/favorites', {
      method: 'POST',
      body: JSON.stringify(fav),
    }),

  removeTerminalFavorite: (id: string) =>
    requestJson<{ favorites: TerminalFavorite[] }>(`/api/terminal/favorites/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getOperations: () =>
    requestJson<{ active: OperationJob[]; history: OperationJob[]; queueState?: { paused: boolean; activeCount: number } }>(
      '/api/operations',
    ),

  pauseOperations: () =>
    requestJson<{ paused: boolean }>('/api/operations/pause', { method: 'POST' }),

  resumeOperations: () =>
    requestJson<{ paused: boolean }>('/api/operations/resume', { method: 'POST' }),

  enqueueOperation: (payload: {
    title: string;
    type: OperationType;
    deviceSerial: string;
    userId?: number;
    destructive?: boolean;
    items: Array<{ target: string; params?: Record<string, unknown> }>;
  }) =>
    requestJson<{ job: OperationJob }>('/api/operations/enqueue', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  cancelOperation: (id: string) =>
    requestJson<{ cancelled: boolean; status: string }>(`/api/operations/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    }),

  retryOperation: (
    id: string,
    opts: boolean | { onlyFailed?: boolean; itemIds?: string[]; includeUnknownResult?: boolean } = true,
  ) => {
    const payload = typeof opts === 'boolean' ? { onlyFailed: opts } : opts;
    return requestJson<{ job: OperationJob }>(`/api/operations/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  revertOperation: (id: string) =>
    requestJson<{ job: OperationJob }>(`/api/operations/${encodeURIComponent(id)}/revert`, {
      method: 'POST',
    }),

  // Backups & Restore
  listBackups: () => requestJson<{ backups: BackupArchiveInfo[] }>('/api/backups'),

  deleteBackup: (id: string) =>
    requestJson<{ deleted: boolean }>(`/api/backups/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getBackupDownloadUrl: (id: string) => `/api/backups/${encodeURIComponent(id)}/download`,

  createAdbBackup: (
    serial: string,
    opts: { includeApk?: boolean; sharedStorage?: boolean; allApps?: boolean; packages?: string[]; label?: string },
  ) =>
    requestJson<{ ok: boolean; filePath: string; sizeBytes: number; output: string }>(
      `/api/devices/${encodeURIComponent(serial)}/backup/adb`,
      {
        method: 'POST',
        body: JSON.stringify(opts),
      },
    ),

  restoreAdbBackupById: (serial: string, id: string) =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/backup/restore-ab`, {
      method: 'POST',
      body: JSON.stringify({ id }),
    }),

  restoreAdbBackupUpload: async (serial: string, file: File) => {
    const form = new FormData();
    form.append('backup', file);
    const res = await fetch(`/api/devices/${encodeURIComponent(serial)}/backup/restore-ab`, {
      method: 'POST',
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.output || `Erro HTTP ${res.status}`);
    return data as { ok: boolean; output: string };
  },

  createMediaSnapshot: (serial: string, dirs: string[]) =>
    requestJson<{ ok: boolean; destDir: string; pulled: string[]; failed: string[] }>(
      `/api/devices/${encodeURIComponent(serial)}/backup/snapshot`,
      {
        method: 'POST',
        body: JSON.stringify({ dirs }),
      },
    ),

  createApkBundle: (serial: string, packages?: string[], userId = 0) =>
    requestJson<{ job: OperationJob }>(`/api/devices/${encodeURIComponent(serial)}/backup/apk-bundle`, {
      method: 'POST',
      body: JSON.stringify({ packages, userId }),
    }),

  exportSettingsBackup: (serial: string) =>
    requestJson<{ ok: boolean; fileName: string; filePath: string; sha256?: string }>(
      `/api/devices/${encodeURIComponent(serial)}/backup/settings-export`,
      { method: 'POST' },
    ),

  getSettingsBackupContent: (id: string) =>
    requestJson<{
      id: string;
      generatedAt?: string;
      serial?: string;
      settings?: Record<string, Record<string, string>>;
    }>(`/api/backups/${encodeURIComponent(id)}/settings-content`),

  restoreSettingsBackup: (serial: string, id: string) =>
    requestJson<{ ok: boolean; applied: number; failed: number }>(
      `/api/devices/${encodeURIComponent(serial)}/backup/settings-restore`,
      {
        method: 'POST',
        body: JSON.stringify({ id }),
      },
    ),

  getSettings: () => requestJson<{ settings: AppSettings }>('/api/settings'),

  updateSettings: (settings: Partial<AppSettings>) =>
    requestJson<{ settings: AppSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  getUpdaterStatus: () => requestJson<{ status: UpdaterStatus }>('/api/updater/status'),

  updateUpdaterConfig: (config: Partial<UpdaterConfig>) =>
    requestJson<{ config: UpdaterConfig; status: UpdaterStatus }>('/api/updater/config', {
      method: 'PUT',
      body: JSON.stringify(config),
    }),

  checkUpdates: () =>
    requestJson<{ status: UpdaterStatus }>('/api/updater/check', { method: 'POST' }),

  applyUpdate: () =>
    requestJson<{ status: UpdaterStatus }>('/api/updater/apply', { method: 'POST' }),
};
