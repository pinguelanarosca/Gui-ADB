import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api/client';
import { ConfirmBatchModal } from './components/ConfirmBatchModal';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { WifiConnectModal } from './components/WifiConnectModal';
import {
  AdbBinaryStatus,
  AdbDeviceSummary,
  AndroidUser,
  AppSettings,
  DeviceOverview,
  NavSectionId,
  OperationJob,
  ScrcpySession,
  UpdaterStatus,
} from './types/adb';
import { AdvancedSettingsView } from './views/AdvancedSettingsView';
import { AppsView } from './views/AppsView';
import { BackupView } from './views/BackupView';
import { BatchOpsView } from './views/BatchOpsView';
import { CleanerView } from './views/CleanerView';
import { DashboardView } from './views/DashboardView';
import { DiagnosticsView } from './views/DiagnosticsView';
import { FilesView } from './views/FilesView';
import { HistoryView } from './views/HistoryView';
import { LogsView } from './views/LogsView';
import { PermissionsView } from './views/PermissionsView';
import { ProcessesView } from './views/ProcessesView';
import { ScrcpyView } from './views/ScrcpyView';
import { SettingsView } from './views/SettingsView';
import { StorageView } from './views/StorageView';
import { TerminalView } from './views/TerminalView';
import { UsersView } from './views/UsersView';

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSectionId>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [wifiModalOpen, setWifiModalOpen] = useState(false);

  const [binaries, setBinaries] = useState<AdbBinaryStatus | null>(null);
  const [devices, setDevices] = useState<AdbDeviceSummary[]>([]);
  const [selectedSerial, setSelectedSerial] = useState<string | null>(null);
  const [users, setUsers] = useState<AndroidUser[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<number>(0);

  const [overview, setOverview] = useState<DeviceOverview | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [activeJobs, setActiveJobs] = useState<OperationJob[]>([]);
  const [operationHistory, setOperationHistory] = useState<OperationJob[]>([]);
  const [queuePaused, setQueuePaused] = useState(false);
  const [lastCompletedJob, setLastCompletedJob] = useState<OperationJob | null>(null);

  const [scrcpySessions, setScrcpySessions] = useState<ScrcpySession[]>([]);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatus | null>(null);

  const [quickRebootConfirm, setQuickRebootConfirm] = useState(false);
  const lastLoadedOverviewSerial = useRef<string | null>(null);

  const loadOperations = useCallback(async () => {
    try {
      const res = await api.getOperations();
      setActiveJobs(res.active);
      setOperationHistory(res.history);
      if (res.queueState) {
        setQueuePaused(res.queueState.paused);
      }
    } catch {
      // ignore transient error
    }
  }, []);

  const loadUpdater = useCallback(async () => {
    try {
      const res = await api.getUpdaterStatus();
      setUpdaterStatus(res.status);
    } catch {
      // ignore transient error
    }
  }, []);

  const refreshSystem = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const [sysRes, scrcpyRes, settingsRes] = await Promise.all([
        api.getSystemStatus(),
        api.getScrcpySessions(),
        api.getSettings(),
      ]);
      setBinaries(sysRes.binaries);
      setDevices(sysRes.devices);
      setScrcpySessions(scrcpyRes.sessions);
      setAppSettings(settingsRes.settings);

      setSelectedSerial((prev) => {
        if (prev && sysRes.devices.some((d) => d.serial === prev)) return prev;
        const firstReady = sysRes.devices.find((d) => d.state === 'device');
        return firstReady?.serial || sysRes.devices[0]?.serial || null;
      });
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  const refreshDeviceTelemetry = useCallback(async (serial: string | null) => {
    if (!serial) {
      lastLoadedOverviewSerial.current = null;
      setOverview(null);
      setUsers([]);
      return;
    }
    setLoadingOverview(true);
    try {
      const [ovRes, usrRes] = await Promise.all([
        api.getDeviceOverview(serial),
        api.listUsers(serial),
      ]);
      lastLoadedOverviewSerial.current = serial;
      setOverview(ovRes.overview);
      setUsers(usrRes.users);
    } catch {
      setOverview(null);
    } finally {
      setLoadingOverview(false);
    }
  }, []);

  // Initial load + SSE subscription
  useEffect(() => {
    void refreshSystem();
    void loadOperations();
    void loadUpdater();

    const es = new EventSource('/api/events');
    es.addEventListener('job:update', (ev) => {
      try {
        const job = JSON.parse((ev as MessageEvent).data) as OperationJob;
        setActiveJobs((prev) => {
          const isActive = job.status === 'pending' || job.status === 'running';
          const without = prev.filter((j) => j.id !== job.id);
          return isActive ? [job, ...without] : without;
        });
        setOperationHistory((prev) => [job, ...prev.filter((j) => j.id !== job.id)].slice(0, 250));
        if (
          job.status === 'completed' ||
          job.status === 'partial' ||
          job.status === 'failed' ||
          job.status === 'cancelled'
        ) {
          setLastCompletedJob(job);
        }
      } catch {
        // ignore
      }
    });
    es.addEventListener('queue:state', (ev) => {
      try {
        const st = JSON.parse((ev as MessageEvent).data) as { paused?: boolean };
        if (typeof st.paused === 'boolean') {
          setQueuePaused(st.paused);
        }
      } catch {
        // ignore
      }
    });
    es.addEventListener('updater:status', () => {
      void loadUpdater();
    });

    return () => es.close();
  }, [refreshSystem, loadOperations, loadUpdater]);

  const activeReadySerial = useMemo(() => {
    if (!selectedSerial) return null;
    const ready = devices.some((d) => d.serial === selectedSerial && d.state === 'device');
    return ready ? selectedSerial : null;
  }, [selectedSerial, devices]);

  // Refresh device overview ONLY when activeReadySerial transitions (no polling storm on device array re-allocations)
  useEffect(() => {
    if (activeReadySerial) {
      if (lastLoadedOverviewSerial.current !== activeReadySerial) {
        void refreshDeviceTelemetry(activeReadySerial);
      }
    } else {
      lastLoadedOverviewSerial.current = null;
      setOverview(null);
      setUsers([]);
    }
  }, [activeReadySerial, refreshDeviceTelemetry]);

  // Periodic device hot-plug polling
  useEffect(() => {
    const intervalSec = appSettings?.refreshIntervalSeconds ?? 10;
    const id = setInterval(() => {
      void refreshSystem();
    }, Math.max(4, intervalSec) * 1000);
    return () => clearInterval(id);
  }, [appSettings?.refreshIntervalSeconds, refreshSystem]);

  const handleQuickClean = async () => {
    if (!activeReadySerial) return;
    await api.enqueueOperation({
      title: 'Limpeza rápida de caches (pm trim-caches)',
      type: 'clean_trim_caches',
      deviceSerial: activeReadySerial,
      userId: selectedUserId,
      destructive: false,
      items: [{ target: 'Caches globais do sistema' }],
    });
    void loadOperations();
  };

  const handleQuickReboot = async () => {
    if (!activeReadySerial) return;
    await api.enqueueOperation({
      title: 'Reiniciar dispositivo (Sistema)',
      type: 'device_reboot',
      deviceSerial: activeReadySerial,
      userId: selectedUserId,
      destructive: true,
      items: [{ target: 'system', params: { mode: 'system' } }],
    });
    setQuickRebootConfirm(false);
    void loadOperations();
  };

  const handleCancelJob = async (id: string) => {
    await api.cancelOperation(id);
    void loadOperations();
  };

  const handleRetryJob = async (
    id: string,
    opts: boolean | { onlyFailed?: boolean; itemIds?: string[]; includeUnknownResult?: boolean } = true,
  ) => {
    await api.retryOperation(id, opts);
    void loadOperations();
  };

  const handleToggleQueuePause = async () => {
    if (queuePaused) {
      const res = await api.resumeOperations();
      setQueuePaused(res.paused);
    } else {
      const res = await api.pauseOperations();
      setQueuePaused(res.paused);
    }
  };

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[#090A10] text-slate-100">
      <Sidebar
        activeSection={activeSection}
        onSelect={setActiveSection}
        activeOpsCount={activeJobs.length}
        hasUpdateAvailable={Boolean(updaterStatus?.hasUpdate)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
        <TopBar
          activeSection={activeSection}
          devices={devices}
          selectedSerial={selectedSerial}
          onSelectSerial={(s) => {
            setSelectedSerial(s);
            setSelectedUserId(0);
          }}
          users={users}
          selectedUserId={selectedUserId}
          onSelectUserId={setSelectedUserId}
          onRefresh={() => {
            void refreshSystem();
            if (activeReadySerial) void refreshDeviceTelemetry(activeReadySerial);
          }}
          isRefreshing={isRefreshing}
          onOpenWifiModal={() => setWifiModalOpen(true)}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
        />

        <main className="flex-1 overflow-y-auto p-5 lg:p-6">
          {activeSection === 'dashboard' && (
            <DashboardView
              binaries={binaries}
              devices={devices}
              selectedSerial={selectedSerial}
              overview={overview}
              loadingOverview={loadingOverview}
              activeJobs={activeJobs}
              recentJobs={operationHistory}
              scrcpySessions={scrcpySessions}
              onNavigate={setActiveSection}
              onRefresh={() => {
                void refreshSystem();
                if (activeReadySerial) void refreshDeviceTelemetry(activeReadySerial);
              }}
              onOpenWifiModal={() => setWifiModalOpen(true)}
              onQuickClean={() => void handleQuickClean()}
              onQuickReboot={() => setQuickRebootConfirm(true)}
              onCancelJob={(id) => void handleCancelJob(id)}
            />
          )}

          {activeSection === 'apps' && (
            <AppsView
              serial={activeReadySerial}
              userId={selectedUserId}
              protectEssential={appSettings?.protectEssentialPackages ?? true}
              activeJobs={activeJobs}
              recentJobs={operationHistory}
              lastCompletedJob={lastCompletedJob}
              onCancelJob={(id) => void handleCancelJob(id)}
              onRetryJob={(id, opts) => handleRetryJob(id, opts)}
              onJobEnqueued={() => void loadOperations()}
            />
          )}

          {activeSection === 'cleaner' && (
            <CleanerView
              serial={activeReadySerial}
              userId={selectedUserId}
              lastCompletedJob={lastCompletedJob}
              onJobEnqueued={() => void loadOperations()}
            />
          )}

          {activeSection === 'storage' && (
            <StorageView
              serial={activeReadySerial}
              userId={selectedUserId}
              lastCompletedJob={lastCompletedJob}
              onJobEnqueued={() => void loadOperations()}
            />
          )}

          {activeSection === 'files' && (
            <FilesView
              serial={activeReadySerial}
              userId={selectedUserId}
              lastCompletedJob={lastCompletedJob}
              onJobEnqueued={() => void loadOperations()}
            />
          )}

          {activeSection === 'users' && (
            <UsersView
              serial={activeReadySerial}
              selectedUserId={selectedUserId}
              capabilities={overview?.capabilities || null}
              onSelectUserId={setSelectedUserId}
              onUsersChanged={() => {
                if (activeReadySerial) void refreshDeviceTelemetry(activeReadySerial);
              }}
            />
          )}

          {activeSection === 'permissions' && (
            <PermissionsView
              serial={activeReadySerial}
              userId={selectedUserId}
              lastCompletedJob={lastCompletedJob}
              onJobEnqueued={() => void loadOperations()}
            />
          )}

          {activeSection === 'processes' && (
            <ProcessesView
              serial={activeReadySerial}
              userId={selectedUserId}
              lastCompletedJob={lastCompletedJob}
              onJobEnqueued={() => void loadOperations()}
            />
          )}

          {activeSection === 'advanced-settings' && (
            <AdvancedSettingsView
              serial={activeReadySerial}
              userId={selectedUserId}
              lastCompletedJob={lastCompletedJob}
              onJobEnqueued={() => void loadOperations()}
            />
          )}

          {activeSection === 'scrcpy' && (
            <ScrcpyView
              serial={activeReadySerial}
              binaries={binaries}
              sessions={scrcpySessions}
              onRefresh={() => void refreshSystem()}
            />
          )}

          {activeSection === 'diagnostics' && (
            <DiagnosticsView serial={activeReadySerial} binaries={binaries} />
          )}

          {activeSection === 'logs' && <LogsView serial={activeReadySerial} />}

          {activeSection === 'terminal' && <TerminalView serial={activeReadySerial} />}

          {activeSection === 'backup' && (
            <BackupView
              serial={activeReadySerial}
              userId={selectedUserId}
              capabilities={overview?.capabilities || null}
              lastCompletedJob={lastCompletedJob}
              onJobEnqueued={() => void loadOperations()}
            />
          )}

          {activeSection === 'batch-ops' && (
            <BatchOpsView
              serial={activeReadySerial}
              userId={selectedUserId}
              activeJobs={activeJobs}
              recentJobs={operationHistory}
              queuePaused={queuePaused}
              onPauseResume={() => void handleToggleQueuePause()}
              onRetryJob={(id, opts) => handleRetryJob(id, opts)}
              onCancelJob={(id) => void handleCancelJob(id)}
              onJobEnqueued={() => void loadOperations()}
            />
          )}

          {activeSection === 'history' && (
            <HistoryView
              history={operationHistory}
              onRetryJob={(id, opts) => handleRetryJob(id, opts)}
              onReverted={() => void loadOperations()}
            />
          )}

          {activeSection === 'settings' && (
            <SettingsView
              updaterStatus={updaterStatus}
              onRefreshUpdater={() => void loadUpdater()}
            />
          )}
        </main>

        {/* Bottom Status Bar */}
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] bg-[#0D0F18] px-5 py-2 text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              ADB:{' '}
              <strong className={binaries?.adbAvailable ? 'text-emerald-400' : 'text-rose-400'}>
                {binaries?.adbAvailable ? `Disponível (v${binaries.adbVersion})` : 'Não detectado'}
              </strong>
            </span>
            <span className="text-slate-600">|</span>
            <span>
              scrcpy:{' '}
              <strong className={binaries?.scrcpyAvailable ? 'text-emerald-400' : 'text-amber-400'}>
                {binaries?.scrcpyAvailable ? `Disponível (v${binaries.scrcpyVersion})` : 'Indisponível'}
              </strong>
            </span>
          </div>

          <div className="font-mono truncate">
            {overview
              ? `Dispositivo: ${overview.manufacturer} ${overview.model} | Android ${overview.androidVersion} | ${overview.transport.toUpperCase()}`
              : 'Nenhum dispositivo selecionado'}
          </div>
        </footer>
      </div>

      <WifiConnectModal
        open={wifiModalOpen}
        selectedSerial={activeReadySerial}
        onClose={() => setWifiModalOpen(false)}
        onConnected={() => void refreshSystem()}
      />

      {activeReadySerial && (
        <ConfirmBatchModal
          open={quickRebootConfirm}
          title="Reiniciar dispositivo Android"
          description="O smartphone será reiniciado normalmente e voltará a aparecer automaticamente após o boot."
          deviceSerial={activeReadySerial}
          userId={selectedUserId}
          targets={[`adb -s ${activeReadySerial} reboot`]}
          destructive
          confirmLabel="Reiniciar Agora"
          onCancel={() => setQuickRebootConfirm(false)}
          onConfirm={() => void handleQuickReboot()}
        />
      )}
    </div>
  );
}
