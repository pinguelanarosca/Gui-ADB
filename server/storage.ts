import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  AppSettings,
  FailedCommitRecord,
  GitCommitInfo,
  OperationJob,
  TerminalFavorite,
  TerminalHistoryEntry,
  UpdaterHistoryEntry,
} from './types';

export interface PendingVerificationState {
  fromCommit: string;
  toCommit: string;
  startedAt: string;
  changelog: GitCommitInfo[];
  backupDir: string;
}

export interface PersistedDatabase {
  settings: AppSettings;
  operationHistory: OperationJob[];
  terminalHistory: TerminalHistoryEntry[];
  terminalFavorites: TerminalFavorite[];
  updaterHistory: UpdaterHistoryEntry[];
  updaterState: {
    lastCheckedAt: string | null;
    lastGoodBackupPath: string | null;
    failedCommits: FailedCommitRecord[];
    pendingVerification: PendingVerificationState | null;
  };
}

export function getDataDir(): string {
  if (process.env.ADB_CC_DATA_DIR) {
    return path.resolve(process.env.ADB_CC_DATA_DIR);
  }
  return path.resolve(process.cwd(), 'data');
}

export function getDefaultExportDir(): string {
  const home = os.homedir();
  return path.join(home, 'Downloads', 'ADB-Control-Center-Exports');
}

export const DEFAULT_FAVORITES: TerminalFavorite[] = [
  {
    id: 'fav-devices',
    name: 'Listar dispositivos conectados',
    command: 'adb devices -l',
    category: 'Dispositivo',
    description: 'Lista seriais, estado, modelo e transporte USB/Wi-Fi',
  },
  {
    id: 'fav-battery',
    name: 'Status completo da bateria',
    command: 'adb shell dumpsys battery',
    category: 'Diagnóstico',
    description: 'Exibe nível, tensão, temperatura, saúde e fonte de energia',
  },
  {
    id: 'fav-users',
    name: 'Listar usuários e perfis',
    command: 'adb shell pm list users',
    category: 'Usuários',
    description: 'Mostra usuário principal, perfil de trabalho e segundo espaço',
  },
  {
    id: 'fav-top-apps',
    name: 'Atividade em primeiro plano',
    command: 'adb shell dumpsys activity top',
    category: 'Processos',
    description: 'Inspeciona a Activity atualmente visível na tela',
  },
  {
    id: 'fav-trim-cache',
    name: 'Liberar caches do sistema',
    command: 'adb shell pm trim-caches 4G',
    category: 'Limpeza',
    description: 'Solicita ao Android a limpeza de caches temporários de apps',
  },
  {
    id: 'fav-net-ip',
    name: 'Endereços IP do dispositivo',
    command: 'adb shell ip addr show wlan0',
    category: 'Rede',
    description: 'Mostra IP atual da interface Wi-Fi para conexão sem fio',
  },
];

export const DEFAULT_UPDATER_REPO_URL = 'https://github.com/pinguelanarosca/Gui-ADB.git';
export const DEFAULT_UPDATER_BRANCH = 'main';

export function createDefaultDb(): PersistedDatabase {
  return {
    settings: {
      defaultExportDir: getDefaultExportDir(),
      refreshIntervalSeconds: 10,
      confirmDestructiveBatches: true,
      protectEssentialPackages: true,
      updater: {
        autoUpdateEnabled: true,
        checkIntervalMinutes: 30,
        remoteName: 'origin',
        repoUrl: DEFAULT_UPDATER_REPO_URL,
        branch: DEFAULT_UPDATER_BRANCH,
      },
    },
    operationHistory: [],
    terminalHistory: [],
    terminalFavorites: [...DEFAULT_FAVORITES],
    updaterHistory: [],
    updaterState: {
      lastCheckedAt: null,
      lastGoodBackupPath: null,
      failedCommits: [],
      pendingVerification: null,
    },
  };
}

export class LocalStore {
  private dataDir: string;
  private dbPath: string;
  private data: PersistedDatabase;

  constructor(dataDir = getDataDir()) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, 'adb-control-center.json');
    this.data = this.load();
  }

  getDataDirectory(): string {
    return this.dataDir;
  }

  getRuntimePort(fallbackPort: number): number {
    try {
      const portFile = path.join(this.dataDir, 'runtime-port');
      if (fs.existsSync(portFile)) {
        const parsed = Number(fs.readFileSync(portFile, 'utf-8').trim());
        if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535) {
          return parsed;
        }
      }
    } catch {
      // ignore
    }
    return fallbackPort;
  }

  setRuntimePort(port: number): void {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return;
    fs.writeFileSync(path.join(this.dataDir, 'runtime-port'), String(port), 'utf-8');
  }

  private load(): PersistedDatabase {
    const defaults = createDefaultDb();
    if (!fs.existsSync(this.dbPath)) {
      this.writeAtomic(defaults);
      return defaults;
    }
    try {
      const raw = fs.readFileSync(this.dbPath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedDatabase>;
      const mergedUpdater = {
        ...defaults.settings.updater,
        ...(parsed.settings?.updater || {}),
      };
      if (!mergedUpdater.repoUrl) {
        mergedUpdater.repoUrl = DEFAULT_UPDATER_REPO_URL;
      }
      if (!mergedUpdater.branch) {
        mergedUpdater.branch = DEFAULT_UPDATER_BRANCH;
      }
      const rawUpdaterState: Partial<PersistedDatabase['updaterState']> = parsed.updaterState || {};
      return {
        settings: {
          ...defaults.settings,
          ...(parsed.settings || {}),
          updater: mergedUpdater,
        },
        operationHistory: Array.isArray(parsed.operationHistory) ? parsed.operationHistory : [],
        terminalHistory: Array.isArray(parsed.terminalHistory) ? parsed.terminalHistory : [],
        terminalFavorites:
          Array.isArray(parsed.terminalFavorites) && parsed.terminalFavorites.length > 0
            ? parsed.terminalFavorites
            : defaults.terminalFavorites,
        updaterHistory: Array.isArray(parsed.updaterHistory) ? parsed.updaterHistory : [],
        updaterState: {
          ...defaults.updaterState,
          ...rawUpdaterState,
          failedCommits: Array.isArray(rawUpdaterState.failedCommits) ? rawUpdaterState.failedCommits : [],
          pendingVerification: rawUpdaterState.pendingVerification ?? null,
        },
      };
    } catch {
      return defaults;
    }
  }

  private writeAtomic(payload: PersistedDatabase): void {
    const tmp = `${this.dbPath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmp, this.dbPath);
  }

  private save(): void {
    this.writeAtomic(this.data);
  }

  getDb(): PersistedDatabase {
    return this.data;
  }

  getSettings(): AppSettings {
    return this.data.settings;
  }

  updateSettings(partial: Partial<AppSettings>): AppSettings {
    this.data.settings = {
      ...this.data.settings,
      ...partial,
      updater: {
        ...this.data.settings.updater,
        ...(partial.updater || {}),
      },
    };
    this.save();
    return this.data.settings;
  }

  addOperationJob(job: OperationJob): void {
    this.data.operationHistory = [job, ...this.data.operationHistory.filter((j) => j.id !== job.id)].slice(0, 250);
    this.save();
  }

  updateOperationJob(job: OperationJob): void {
    const idx = this.data.operationHistory.findIndex((j) => j.id === job.id);
    if (idx >= 0) {
      this.data.operationHistory[idx] = job;
    } else {
      this.data.operationHistory.unshift(job);
    }
    this.data.operationHistory = this.data.operationHistory.slice(0, 250);
    this.save();
  }

  getOperationHistory(): OperationJob[] {
    return this.data.operationHistory;
  }

  getOperationJob(id: string): OperationJob | undefined {
    return this.data.operationHistory.find((j) => j.id === id);
  }

  addTerminalHistory(entry: TerminalHistoryEntry): void {
    this.data.terminalHistory = [entry, ...this.data.terminalHistory].slice(0, 200);
    this.save();
  }

  getTerminalHistory(): TerminalHistoryEntry[] {
    return this.data.terminalHistory;
  }

  clearTerminalHistory(): void {
    this.data.terminalHistory = [];
    this.save();
  }

  getTerminalFavorites(): TerminalFavorite[] {
    return this.data.terminalFavorites;
  }

  addTerminalFavorite(fav: TerminalFavorite): TerminalFavorite[] {
    this.data.terminalFavorites = [fav, ...this.data.terminalFavorites.filter((f) => f.id !== fav.id)];
    this.save();
    return this.data.terminalFavorites;
  }

  removeTerminalFavorite(id: string): TerminalFavorite[] {
    this.data.terminalFavorites = this.data.terminalFavorites.filter((f) => f.id !== id);
    this.save();
    return this.data.terminalFavorites;
  }

  addUpdaterHistory(entry: UpdaterHistoryEntry): void {
    this.data.updaterHistory = [entry, ...this.data.updaterHistory].slice(0, 50);
    this.save();
  }

  getUpdaterHistory(): UpdaterHistoryEntry[] {
    return this.data.updaterHistory;
  }

  updateUpdaterState(state: Partial<PersistedDatabase['updaterState']>): void {
    this.data.updaterState = { ...this.data.updaterState, ...state };
    this.save();
  }

  recordFailedCommit(commit: string, reason: string): void {
    if (!commit) return;
    const existing = this.data.updaterState.failedCommits.find((f) => f.commit === commit);
    if (existing) {
      existing.failedAt = new Date().toISOString();
      existing.reason = reason;
      existing.attempts += 1;
    } else {
      this.data.updaterState.failedCommits = [
        {
          commit,
          failedAt: new Date().toISOString(),
          reason,
          attempts: 1,
        },
        ...this.data.updaterState.failedCommits,
      ].slice(0, 30);
    }
    this.save();
  }

  getFailedCommit(commit: string): FailedCommitRecord | undefined {
    return this.data.updaterState.failedCommits.find((f) => f.commit === commit);
  }

  clearFailedCommit(commit: string): void {
    this.data.updaterState.failedCommits = this.data.updaterState.failedCommits.filter((f) => f.commit !== commit);
    this.save();
  }
}
