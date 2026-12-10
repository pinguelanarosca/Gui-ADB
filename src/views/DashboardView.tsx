import {
  Activity,
  BatteryCharging,
  Camera,
  ChevronRight,
  FolderOpen,
  HardDrive,
  LayoutGrid,
  MonitorSmartphone,
  Power,
  RefreshCw,
  Settings,
  Sliders,
  Sparkles,
  Thermometer,
  Trash2,
  Users,
  X,
  Zap,
} from 'lucide-react';
import React, { useState } from 'react';
import { api } from '../api/client';
import { DeviceConnectionCard } from '../components/DeviceConnectionCard';
import {
  AdbBinaryStatus,
  AdbDeviceSummary,
  DeviceOverview,
  NavSectionId,
  OperationJob,
  ScrcpySession,
} from '../types/adb';
import { formatBytes, formatPercent, translateOperationStatus } from '../utils/formatters';

interface DashboardViewProps {
  binaries: AdbBinaryStatus | null;
  devices: AdbDeviceSummary[];
  selectedSerial: string | null;
  overview: DeviceOverview | null;
  loadingOverview: boolean;
  activeJobs: OperationJob[];
  recentJobs: OperationJob[];
  scrcpySessions: ScrcpySession[];
  onNavigate: (section: NavSectionId) => void;
  onRefresh: () => void;
  onOpenWifiModal: () => void;
  onQuickClean: () => void;
  onQuickReboot: () => void;
  onCancelJob: (id: string) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  binaries,
  devices,
  selectedSerial,
  overview,
  loadingOverview,
  activeJobs,
  recentJobs,
  scrcpySessions,
  onNavigate,
  onRefresh,
  onOpenWifiModal,
  onQuickClean,
  onQuickReboot,
  onCancelJob,
}) => {
  const [screenshotUrl, setScreenshotUrl] = useState<string | null>(null);
  const [capturingScreen, setCapturingScreen] = useState(false);
  const [scrcpyBusy, setScrcpyBusy] = useState(false);
  const [scrcpyMessage, setScrcpyMessage] = useState<string | null>(null);

  const activeDevice = devices.find((d) => d.serial === selectedSerial && d.state === 'device');
  const activeScrcpy = scrcpySessions.find((s) => s.serial === selectedSerial);

  const handleCapturePreview = async () => {
    if (!selectedSerial) return;
    setCapturingScreen(true);
    try {
      const res = await fetch(`/api/devices/${encodeURIComponent(selectedSerial)}/screenshot?t=${Date.now()}`);
      if (res.ok) {
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        setScreenshotUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });
      }
    } finally {
      setCapturingScreen(false);
    }
  };

  const handleToggleScrcpy = async () => {
    if (!selectedSerial) return;
    setScrcpyBusy(true);
    setScrcpyMessage(null);
    try {
      if (activeScrcpy) {
        await api.stopScrcpy(selectedSerial);
        setScrcpyMessage('Espelhamento scrcpy encerrado.');
      } else {
        await api.startScrcpy({ serial: selectedSerial, maxSize: 1280, videoBitRateMbps: 8 });
        setScrcpyMessage('Janela scrcpy iniciada no desktop.');
      }
      onRefresh();
    } catch (err) {
      setScrcpyMessage(err instanceof Error ? err.message : 'Erro ao iniciar scrcpy.');
    } finally {
      setScrcpyBusy(false);
    }
  };

  const displayJobs = activeJobs.length > 0 ? activeJobs : recentJobs.slice(0, 3);
  const storagePct = formatPercent(overview?.storage.usedBytes, overview?.storage.totalBytes);
  const ramPct = formatPercent(overview?.memory.usedBytes, overview?.memory.totalBytes);

  const quickTiles: Array<{
    id: NavSectionId;
    title: string;
    desc: string;
    icon: React.ComponentType<{ className?: string }>;
    color: string;
  }> = [
    {
      id: 'apps',
      title: 'Aplicativos',
      desc: 'Instalar, desinstalar, desativar e gerenciar',
      icon: LayoutGrid,
      color: 'text-violet-400',
    },
    {
      id: 'cleaner',
      title: 'Limpeza',
      desc: 'Limpar cache, dados e arquivos temporários',
      icon: Sparkles,
      color: 'text-purple-400',
    },
    {
      id: 'storage',
      title: 'Armazenamento',
      desc: 'Analisar uso, arquivos grandes e duplicados',
      icon: HardDrive,
      color: 'text-indigo-400',
    },
    {
      id: 'files',
      title: 'Arquivos',
      desc: 'Explorar e transferir arquivos (PC ↔ Android)',
      icon: FolderOpen,
      color: 'text-sky-400',
    },
    {
      id: 'users',
      title: 'Usuários',
      desc: 'Gerenciar usuários, perfis e segundo espaço',
      icon: Users,
      color: 'text-violet-300',
    },
    {
      id: 'advanced-settings',
      title: 'Configurações',
      desc: 'Ajustes avançados, tela, animações e mais',
      icon: Sliders,
      color: 'text-fuchsia-400',
    },
  ];

  return (
    <div className="space-y-5">
      {!activeDevice && (
        <DeviceConnectionCard
          binaries={binaries}
          devices={devices}
          onRefresh={onRefresh}
          onOpenWifiModal={onOpenWifiModal}
          onOpenTerminal={() => onNavigate('terminal')}
        />
      )}

      {/* Main Dashboard Grid matching reference: left/center 9 cols + right scrcpy panel 3 cols */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-9 space-y-5">
          {/* Top Row: Device Overview Card + Quick Actions */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Device Summary */}
            <div className="lg:col-span-7 rounded-2xl border border-white/[0.07] bg-[#121420] p-5">
              {loadingOverview && !overview ? (
                <div className="h-32 flex items-center justify-center text-xs text-slate-400">
                  Consultando telemetria real do dispositivo via ADB...
                </div>
              ) : overview ? (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
                  <div className="flex items-center gap-4 min-w-0">
                    {/* Crisp SVG device silhouette */}
                    <div className="flex h-24 w-14 shrink-0 flex-col items-center justify-between rounded-xl border border-white/15 bg-gradient-to-b from-violet-950/70 via-[#17192B] to-[#0B0C14] p-2">
                      <div className="h-1 w-5 rounded-full bg-white/20" />
                      <div className="text-[10px] font-mono text-violet-300 tabular-nums">
                        API {overview.sdkLevel}
                      </div>
                      <div className="h-0.5 w-4 rounded-full bg-white/20" />
                    </div>

                    <div className="min-w-0">
                      <h2 className="text-lg font-bold text-white truncate">
                        {overview.manufacturer} {overview.model}
                      </h2>
                      <div className="text-xs text-slate-400 font-mono truncate mt-0.5">
                        {overview.brand} · {overview.serial}
                      </div>
                      <div className="mt-2.5 flex flex-wrap items-center gap-3 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-medium text-emerald-400">
                          Conectado ({overview.transport.toUpperCase()})
                        </span>
                        <span className="text-slate-600">·</span>
                        <span className="text-slate-300">
                          Android {overview.androidVersion} (API {overview.sdkLevel})
                        </span>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500">
                        Interface: {overview.capabilities.oemSkin} ·{' '}
                        {overview.capabilities.isRooted ? 'Root detectado' : 'Sem root (ADB padrão)'}
                        {overview.network.wifiSsid ? ` · Wi-Fi: ${overview.network.wifiSsid}` : ''}
                      </div>
                    </div>
                  </div>

                  {/* Right telemetry list */}
                  <div className="grid grid-cols-2 sm:grid-cols-1 gap-x-6 gap-y-2 border-t sm:border-t-0 sm:border-l border-white/[0.06] pt-3 sm:pt-0 sm:pl-5 text-xs shrink-0">
                    <div className="flex items-center justify-between gap-4">
                      <span className="flex items-center gap-1.5 text-slate-400">
                        <BatteryCharging className="h-3.5 w-3.5 text-emerald-400" />
                        Bateria
                      </span>
                      <span className="font-mono tabular-nums font-medium text-white">
                        {overview.battery.level !== null ? `${overview.battery.level}% (${overview.battery.status})` : 'N/D'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <span className="flex items-center gap-1.5 text-slate-400">
                        <Thermometer className="h-3.5 w-3.5 text-amber-400" />
                        Temperatura
                      </span>
                      <span className="font-mono tabular-nums font-medium text-white">
                        {overview.battery.temperatureC !== null ? `${overview.battery.temperatureC} °C` : 'N/D'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <span className="flex items-center gap-1.5 text-slate-400">
                        <Activity className="h-3.5 w-3.5 text-sky-400" />
                        RAM
                      </span>
                      <span className="font-mono tabular-nums font-medium text-white">
                        {overview.memory.usedBytes !== null
                          ? `${formatBytes(overview.memory.usedBytes)} / ${formatBytes(overview.memory.totalBytes)} (${ramPct}%)`
                          : 'N/D'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <span className="flex items-center gap-1.5 text-slate-400">
                        <HardDrive className="h-3.5 w-3.5 text-violet-400" />
                        Armazenamento
                      </span>
                      <span className="font-mono tabular-nums font-medium text-white">
                        {overview.storage.usedBytes !== null
                          ? `${formatBytes(overview.storage.usedBytes)} / ${formatBytes(overview.storage.totalBytes)} (${storagePct}%)`
                          : 'N/D'}
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-4 py-4">
                  <div>
                    <h2 className="text-base font-semibold text-white">Aguardando dispositivo</h2>
                    <p className="text-xs text-slate-400 mt-1">
                      Os indicadores de bateria, temperatura, RAM e armazenamento serão preenchidos automaticamente assim que um aparelho autorizado for conectado.
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Quick Actions 2x2 */}
            <div className="lg:col-span-5 rounded-2xl border border-white/[0.07] bg-[#121420] p-5">
              <div className="flex items-center gap-2 text-sm font-semibold text-white mb-3.5">
                <Zap className="h-4 w-4 text-violet-400" />
                Ações rápidas
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={!activeDevice || scrcpyBusy}
                  onClick={handleToggleScrcpy}
                  className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#181B2A] px-3 py-2.5 text-xs font-medium text-slate-100 hover:bg-[#202438] disabled:opacity-40 transition-colors"
                >
                  <MonitorSmartphone className="h-4 w-4 text-violet-400 shrink-0" />
                  <span className="truncate">{activeScrcpy ? 'Parar Tela' : 'Espelhar Tela'}</span>
                </button>
                <button
                  type="button"
                  disabled={!activeDevice}
                  onClick={onQuickClean}
                  className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#181B2A] px-3 py-2.5 text-xs font-medium text-slate-100 hover:bg-[#202438] disabled:opacity-40 transition-colors"
                >
                  <Trash2 className="h-4 w-4 text-purple-400 shrink-0" />
                  <span className="truncate">Limpeza Rápida</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('apps')}
                  className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#181B2A] px-3 py-2.5 text-xs font-medium text-slate-100 hover:bg-[#202438] transition-colors"
                >
                  <LayoutGrid className="h-4 w-4 text-sky-400 shrink-0" />
                  <span className="truncate">Gerenciar Apps</span>
                </button>
                <button
                  type="button"
                  disabled={!activeDevice}
                  onClick={onQuickReboot}
                  className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#181B2A] px-3 py-2.5 text-xs font-medium text-slate-100 hover:bg-[#202438] disabled:opacity-40 transition-colors"
                >
                  <Power className="h-4 w-4 text-amber-400 shrink-0" />
                  <span className="truncate">Reiniciar</span>
                </button>
              </div>
              {scrcpyMessage && (
                <div className="mt-2.5 text-[11px] text-slate-300 truncate">{scrcpyMessage}</div>
              )}
            </div>
          </div>

          {/* 6 Quick Module Tiles */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {quickTiles.map((tile) => {
              const Icon = tile.icon;
              return (
                <button
                  key={tile.id}
                  type="button"
                  onClick={() => onNavigate(tile.id)}
                  className="flex flex-col items-center text-center rounded-2xl border border-white/[0.07] bg-[#121420] p-4 hover:border-violet-500/35 hover:bg-[#171A2B] transition-colors"
                >
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#181B2A] mb-2.5">
                    <Icon className={`h-5 w-5 ${tile.color}`} />
                  </div>
                  <div className="text-xs font-semibold text-white">{tile.title}</div>
                  <div className="text-[11px] text-slate-400 mt-1 line-clamp-2 leading-snug">
                    {tile.desc}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Storage & System Status Row */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Storage Breakdown */}
            <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <HardDrive className="h-4 w-4 text-violet-400" />
                  Armazenamento do dispositivo
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('storage')}
                  className="text-xs text-violet-400 hover:text-violet-300 inline-flex items-center gap-0.5"
                >
                  Analisar <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>

              {overview && overview.storage.totalBytes ? (
                <>
                  <div className="flex items-center justify-between text-xs mb-2">
                    <span className="text-slate-300 tabular-nums">
                      {formatBytes(overview.storage.usedBytes)} usados de {formatBytes(overview.storage.totalBytes)}
                    </span>
                    <span className="font-mono tabular-nums font-semibold text-white">{storagePct}%</span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#1B1F33]">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-violet-600 via-purple-500 to-sky-400 transition-all"
                      style={{ width: `${storagePct}%` }}
                    />
                  </div>
                  <div className="mt-4 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">Espaço utilizado (partição /data)</span>
                      <span className="font-mono tabular-nums text-slate-200">
                        {formatBytes(overview.storage.usedBytes)} ({storagePct}%)
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">Espaço livre disponível</span>
                      <span className="font-mono tabular-nums text-emerald-400">
                        {formatBytes(overview.storage.freeBytes)} ({100 - storagePct}%)
                      </span>
                    </div>
                    {overview.storage.appsBytes !== null && overview.storage.appsBytes !== undefined && (
                      <div className="flex items-center justify-between">
                        <span className="text-slate-400">Apps / Mídia (diskstats)</span>
                        <span className="font-mono tabular-nums text-slate-300">
                          {formatBytes(overview.storage.appsBytes)} · {formatBytes(overview.storage.mediaBytes)}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">Patch de Segurança Android</span>
                      <span className="font-mono tabular-nums text-slate-300">
                        {overview.securityPatch}
                      </span>
                    </div>
                  </div>
                </>
              ) : (
                <div className="py-6 text-xs text-slate-500">
                  Conecte um dispositivo para visualizar a leitura real das partições via <span className="font-mono">df -k</span>.
                </div>
              )}
            </div>

            {/* System Status */}
            <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Activity className="h-4 w-4 text-sky-400" />
                  Status do sistema
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('processes')}
                  className="text-xs text-violet-400 hover:text-violet-300 inline-flex items-center gap-0.5"
                >
                  Diagnóstico <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="divide-y divide-white/[0.05] text-xs">
                <button
                  type="button"
                  onClick={() => onNavigate('processes')}
                  className="flex w-full items-center justify-between py-2.5 text-left hover:text-white transition-colors"
                >
                  <span className="text-slate-400">Processos em execução</span>
                  <span className="font-mono tabular-nums text-slate-100 inline-flex items-center gap-1.5">
                    {overview?.counts.runningProcesses ?? '—'}
                    <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('apps')}
                  className="flex w-full items-center justify-between py-2.5 text-left hover:text-white transition-colors"
                >
                  <span className="text-slate-400">Apps instalados (total)</span>
                  <span className="font-mono tabular-nums text-slate-100 inline-flex items-center gap-1.5">
                    {overview?.counts.totalPackages ?? '—'}
                    <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('apps')}
                  className="flex w-full items-center justify-between py-2.5 text-left hover:text-white transition-colors"
                >
                  <span className="text-slate-400">Apps de sistema</span>
                  <span className="font-mono tabular-nums text-slate-100 inline-flex items-center gap-1.5">
                    {overview?.counts.systemPackages ?? '—'}
                    <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('apps')}
                  className="flex w-full items-center justify-between py-2.5 text-left hover:text-white transition-colors"
                >
                  <span className="text-slate-400">Apps do usuário</span>
                  <span className="font-mono tabular-nums text-slate-100 inline-flex items-center gap-1.5">
                    {overview?.counts.userPackages ?? '—'}
                    <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('users')}
                  className="flex w-full items-center justify-between py-2.5 text-left hover:text-white transition-colors"
                >
                  <span className="text-slate-400">Usuários / Perfis</span>
                  <span className="font-mono tabular-nums text-slate-100 inline-flex items-center gap-1.5">
                    {overview?.counts.usersSummary ?? '—'}
                    <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                  </span>
                </button>
              </div>
            </div>
          </div>

          {/* Operation Queue Card */}
          <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Settings className="h-4 w-4 text-violet-400" />
                Fila de operações{' '}
                <span className="text-xs font-normal text-slate-400 tabular-nums">
                  ({activeJobs.length} em andamento)
                </span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('history')}
                className="text-xs text-violet-400 hover:text-violet-300 inline-flex items-center gap-0.5"
              >
                Ver histórico <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {displayJobs.length === 0 ? (
              <div className="py-4 text-xs text-slate-500">
                Nenhuma operação em execução ou recente. Ações em lote aparecem aqui com progresso em tempo real.
              </div>
            ) : (
              <div className="space-y-2.5">
                {displayJobs.map((job) => (
                  <div
                    key={job.id}
                    className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/[0.05] bg-[#0B0C14] px-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-white truncate">{job.title}</div>
                      <div className="text-[11px] text-slate-400 font-mono truncate mt-0.5">
                        {job.completedItems} de {job.totalItems}
                        {job.currentTarget ? ` — ${job.currentTarget}` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-3 w-full sm:w-auto">
                      <div className="h-2 w-32 overflow-hidden rounded-full bg-[#1C2035]">
                        <div
                          className={`h-full transition-all ${
                            job.status === 'failed'
                              ? 'bg-rose-500'
                              : job.status === 'completed'
                                ? 'bg-emerald-500'
                                : 'bg-violet-500'
                          }`}
                          style={{ width: `${job.progress}%` }}
                        />
                      </div>
                      <span className="w-20 text-right font-mono tabular-nums text-xs text-slate-300">
                        {job.status === 'running' || job.status === 'pending'
                          ? `${job.progress}%`
                          : translateOperationStatus(job.status)}
                      </span>
                      {(job.status === 'running' || job.status === 'pending') && (
                        <button
                          type="button"
                          onClick={() => onCancelJob(job.id)}
                          aria-label={`Cancelar operação ${job.title}`}
                          className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-rose-400 hover:border-rose-500/40"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Scrcpy / Live Screen Preview Panel */}
        <div className="xl:col-span-3 rounded-2xl border border-white/[0.07] bg-[#121420] p-4 flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <MonitorSmartphone className="h-4 w-4 text-violet-400" />
              Espelhamento (scrcpy)
            </div>
            <span
              className={`text-[11px] font-medium ${
                activeScrcpy
                  ? 'text-emerald-400'
                  : binaries?.scrcpyAvailable
                    ? 'text-slate-400'
                    : 'text-amber-400'
              }`}
            >
              {activeScrcpy ? 'Ativo' : binaries?.scrcpyAvailable ? 'Pronto' : 'Indisponível'}
            </span>
          </div>

          <div className="relative mx-auto w-full max-w-[240px] aspect-[9/18] rounded-[26px] border-2 border-white/15 bg-[#090A10] overflow-hidden flex flex-col items-center justify-center p-3 text-center">
            {screenshotUrl ? (
              <img
                src={screenshotUrl}
                alt="Captura de tela atual do dispositivo Android"
                className="h-full w-full object-contain rounded-2xl"
              />
            ) : (
              <div className="space-y-2.5 px-3">
                <MonitorSmartphone className="h-8 w-8 text-slate-600 mx-auto" />
                <div className="text-xs font-medium text-slate-300">
                  {activeDevice ? 'Prévia da Tela via ADB' : 'Sem dispositivo ativo'}
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  {activeDevice
                    ? 'Inicie o espelhamento em baixa latência com scrcpy ou capture um frame atual da tela.'
                    : 'Conecte um dispositivo para espelhar ou capturar a tela.'}
                </p>
              </div>
            )}
          </div>

          <div className="mt-3 grid grid-cols-3 gap-2">
            <button
              type="button"
              disabled={!activeDevice || capturingScreen}
              onClick={handleCapturePreview}
              aria-label="Capturar tela atual"
              className="flex flex-col items-center justify-center gap-1 rounded-xl border border-white/[0.08] bg-[#181B2A] py-2 text-[11px] text-slate-200 hover:bg-[#22263A] disabled:opacity-40"
            >
              {capturingScreen ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5 text-sky-400" />}
              Captura
            </button>
            <button
              type="button"
              disabled={!activeDevice || scrcpyBusy || !binaries?.scrcpyAvailable}
              onClick={handleToggleScrcpy}
              aria-label="Iniciar ou parar scrcpy"
              className="flex flex-col items-center justify-center gap-1 rounded-xl border border-white/[0.08] bg-[#181B2A] py-2 text-[11px] text-slate-200 hover:bg-[#22263A] disabled:opacity-40"
            >
              <MonitorSmartphone className="h-3.5 w-3.5 text-violet-400" />
              {activeScrcpy ? 'Parar' : 'Espelhar'}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('scrcpy')}
              className="flex flex-col items-center justify-center gap-1 rounded-xl border border-white/[0.08] bg-[#181B2A] py-2 text-[11px] text-slate-200 hover:bg-[#22263A]"
            >
              <Sliders className="h-3.5 w-3.5 text-purple-400" />
              Opções
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
