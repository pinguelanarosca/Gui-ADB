export type {
  AdbBinaryStatus,
  AdbDeviceSummary,
  AdvancedSettingsSnapshot,
  AndroidFileEntry,
  AndroidUser,
  AppCategory,
  AppOpInfo,
  AppPermissionInfo,
  AppSettings,
  BackupArchiveInfo,
  CleanableCategory,
  DeviceCapabilities,
  DeviceOverview,
  DiagnosticReport,
  DuplicateGroup,
  GitCommitInfo,
  InstalledApp,
  LargeFileItem,
  OperationItemResult,
  OperationJob,
  OperationStatus,
  OperationType,
  RunningProcess,
  RunningServiceInfo,
  StorageAnalysisResult,
  StorageVolumeInfo,
  TerminalFavorite,
  TerminalHistoryEntry,
  TransportType,
  UpdaterConfig,
  UpdaterHistoryEntry,
  UpdaterPhase,
  UpdaterStatus,
} from '../../server/types';

export type NavSectionId =
  | 'dashboard'
  | 'apps'
  | 'cleaner'
  | 'storage'
  | 'files'
  | 'users'
  | 'permissions'
  | 'processes'
  | 'advanced-settings'
  | 'scrcpy'
  | 'diagnostics'
  | 'logs'
  | 'terminal'
  | 'backup'
  | 'batch-ops'
  | 'history'
  | 'settings';

export interface LogcatEntry {
  timestamp: string;
  pid: string;
  tid: string;
  level: 'V' | 'D' | 'I' | 'W' | 'E' | 'F' | 'S';
  tag: string;
  message: string;
  raw: string;
}

export interface ScrcpySession {
  id: string;
  serial: string;
  pid?: number;
  startedAt: string;
  recordingPath?: string;
  logs: string[];
}
