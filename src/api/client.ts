import {
  AdbBinaryStatus,
  AdbDeviceSummary,
  AdvancedSettingsSnapshot,
  AndroidFileEntry,
  AndroidUser,
  AppPermissionInfo,
  AppSettings,
  CleanableCategory,
  DeviceOverview,
  DiagnosticReport,
  InstalledApp,
  OperationJob,
  OperationType,
  RunningProcess,
  ScrcpySession,
  StorageAnalysisResult,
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
    throw new Error((data as { error?: string; output?: string }).error || (data as { output?: string }).output || `Erro HTTP ${res.status}`);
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

  listApps: (serial: string, userId = 0) =>
    requestJson<{ apps: InstalledApp[] }>(`/api/devices/${encodeURIComponent(serial)}/apps?userId=${userId}`),

  getAppDetails: (serial: string, packageName: string) =>
    requestJson<{ details: Record<string, string>; permissions: AppPermissionInfo[] }>(
      `/api/devices/${encodeURIComponent(serial)}/apps/${encodeURIComponent(packageName)}/details`,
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

  listUsers: (serial: string) =>
    requestJson<{ users: AndroidUser[] }>(`/api/devices/${encodeURIComponent(serial)}/users`),

  createUser: (serial: string, name: string, type: 'secondary' | 'managed') =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/users`, {
      method: 'POST',
      body: JSON.stringify({ name, type }),
    }),

  removeUser: (serial: string, userId: number) =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/users/${userId}`, {
      method: 'DELETE',
    }),

  getAppPermissions: (serial: string, packageName: string) =>
    requestJson<{ permissions: AppPermissionInfo[] }>(
      `/api/devices/${encodeURIComponent(serial)}/apps/${encodeURIComponent(packageName)}/permissions`,
    ),

  scanCleaner: (serial: string) =>
    requestJson<{ categories: CleanableCategory[] }>(`/api/devices/${encodeURIComponent(serial)}/cleaner/scan`),

  analyzeStorage: (serial: string, dirPath = '/sdcard', minLargeMb = 25) =>
    requestJson<{ analysis: StorageAnalysisResult }>(
      `/api/devices/${encodeURIComponent(serial)}/storage/analyze?path=${encodeURIComponent(dirPath)}&minLargeMb=${minLargeMb}`,
    ),

  listFiles: (serial: string, dirPath = '/sdcard') =>
    requestJson<{ path: string; entries: AndroidFileEntry[] }>(
      `/api/devices/${encodeURIComponent(serial)}/files?path=${encodeURIComponent(dirPath)}`,
    ),

  mkdirAndroid: (serial: string, dirPath: string) =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/files/mkdir`, {
      method: 'POST',
      body: JSON.stringify({ dirPath }),
    }),

  renameAndroid: (serial: string, oldPath: string, newPath: string) =>
    requestJson<{ ok: boolean; output: string }>(`/api/devices/${encodeURIComponent(serial)}/files/rename`, {
      method: 'POST',
      body: JSON.stringify({ oldPath, newPath }),
    }),

  uploadFileToAndroid: async (serial: string, file: File, destDir: string) => {
    const form = new FormData();
    form.append('file', file);
    form.append('destDir', destDir);
    const res = await fetch(`/api/devices/${encodeURIComponent(serial)}/files/upload`, {
      method: 'POST',
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.output || `Erro HTTP ${res.status}`);
    return data as { ok: boolean; target: string; output: string };
  },

  getDownloadFileUrl: (serial: string, remotePath: string) =>
    `/api/devices/${encodeURIComponent(serial)}/files/download?path=${encodeURIComponent(remotePath)}`,

  listProcesses: (serial: string) =>
    requestJson<{ processes: RunningProcess[] }>(`/api/devices/${encodeURIComponent(serial)}/processes`),

  getAdvancedSettings: (serial: string) =>
    requestJson<{ settings: AdvancedSettingsSnapshot }>(`/api/devices/${encodeURIComponent(serial)}/settings`),

  getDiagnostics: (serial: string) =>
    requestJson<{ report: DiagnosticReport }>(`/api/devices/${encodeURIComponent(serial)}/diagnostics`),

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
    requestJson<{ active: OperationJob[]; history: OperationJob[] }>('/api/operations'),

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

  revertOperation: (id: string) =>
    requestJson<{ job: OperationJob }>(`/api/operations/${encodeURIComponent(id)}/revert`, {
      method: 'POST',
    }),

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
