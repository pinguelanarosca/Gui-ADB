import { Activity, Layers, OctagonX, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { OperationJob, RunningProcess, RunningServiceInfo } from '../types/adb';
import { formatBytes } from '../utils/formatters';

interface ProcessesViewProps {
  serial: string | null;
  userId: number;
  lastCompletedJob?: OperationJob | null;
  onJobEnqueued: () => void;
}

interface ProcessSamplePoint {
  at: string;
  count: number;
  totalRssBytes: number;
}

export const ProcessesView: React.FC<ProcessesViewProps> = ({
  serial,
  userId,
  lastCompletedJob,
  onJobEnqueued,
}) => {
  const [processes, setProcesses] = useState<RunningProcess[]>([]);
  const [services, setServices] = useState<RunningServiceInfo[]>([]);
  const [topActivity, setTopActivity] = useState<string | null>(null);
  const [tab, setTab] = useState<'processes' | 'services'>('processes');
  const [sortBy, setSortBy] = useState<'rss' | 'cpu' | 'name'>('rss');
  const [autoRefreshSec, setAutoRefreshSec] = useState<number>(0);
  const [sampleHistory, setSampleHistory] = useState<ProcessSamplePoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedPkgs, setSelectedPkgs] = useState<Set<string>>(new Set());
  const lastReloadJobRef = useRef<string | null>(null);

  const loadData = useCallback(async () => {
    if (!serial) return;
    setLoading(true);
    try {
      const [procRes, svcRes, topRes] = await Promise.all([
        api.listProcesses(serial),
        api.listRunningServices(serial).catch(() => ({ services: [] as RunningServiceInfo[] })),
        api.getTopActivity(serial).catch(() => ({ topActivity: null })),
      ]);
      setProcesses(procRes.processes);
      setServices(svcRes.services);
      setTopActivity(topRes.topActivity);
      const totalRssBytes = procRes.processes.reduce((sum, p) => sum + p.rssKb * 1024, 0);
      setSampleHistory((prev) => [
        ...prev.slice(-9),
        {
          at: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          count: procRes.processes.length,
          totalRssBytes,
        },
      ]);
    } finally {
      setLoading(false);
    }
  }, [serial]);

  useEffect(() => {
    setSampleHistory([]);
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!serial || autoRefreshSec <= 0) return;
    const id = setInterval(() => {
      void loadData();
    }, autoRefreshSec * 1000);
    return () => clearInterval(id);
  }, [serial, autoRefreshSec, loadData]);

  useEffect(() => {
    if (!serial || !lastCompletedJob || lastCompletedJob.deviceSerial !== serial) return;
    if (lastCompletedJob.id === lastReloadJobRef.current) return;
    if (lastCompletedJob.type === 'process_force_stop') {
      lastReloadJobRef.current = lastCompletedJob.id;
      void loadData();
    }
  }, [lastCompletedJob, serial, loadData]);

  const filteredProcesses = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = processes.filter(
      (p) => !q || p.packageName.toLowerCase().includes(q) || String(p.pid).includes(q),
    );
    return [...list].sort((a, b) => {
      if (sortBy === 'cpu') return (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1);
      if (sortBy === 'name') return a.packageName.localeCompare(b.packageName);
      return b.rssKb - a.rssKb;
    });
  }, [processes, search, sortBy]);

  const filteredServices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return services.filter(
      (s) =>
        !q ||
        s.packageName.toLowerCase().includes(q) ||
        s.serviceName.toLowerCase().includes(q) ||
        s.processName.toLowerCase().includes(q),
    );
  }, [services, search]);

  const handleForceStop = async (targets: string[]) => {
    if (!serial || targets.length === 0) return;
    await api.enqueueOperation({
      title: `Force-stop (${targets.length} processo(s))`,
      type: 'process_force_stop',
      deviceSerial: serial,
      userId,
      destructive: false,
      items: targets.map((t) => ({ target: t })),
    });
    setSelectedPkgs(new Set());
    onJobEnqueued();
  };

  if (!serial) {
    return (
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-8 text-center text-sm text-slate-400">
        Conecte um dispositivo Android para monitorar e encerrar processos em execução.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {topActivity && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sky-500/25 bg-sky-500/10 px-4 py-2.5 text-xs">
          <span className="flex items-center gap-2 text-sky-300 font-medium">
            <Activity className="h-4 w-4 shrink-0" />
            Atividade em primeiro plano (Top Activity):
          </span>
          <span className="font-mono text-white truncate max-w-full">{topActivity}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#121420] p-4">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="flex rounded-xl bg-[#0B0C14] p-1 border border-white/[0.06]">
            <button
              type="button"
              onClick={() => setTab('processes')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                tab === 'processes' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Processos ({processes.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('services')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
                tab === 'services' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              Serviços ({services.length})
            </button>
          </div>

          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              placeholder={tab === 'processes' ? 'Filtrar processo ou PID...' : 'Filtrar serviço ou pacote...'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0C14] pl-9 pr-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
            />
          </div>

          {tab === 'processes' && (
            <select
              aria-label="Ordenar processos"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'rss' | 'cpu' | 'name')}
              className="rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
            >
              <option value="rss">Ordenar: RAM (RSS)</option>
              <option value="cpu">Ordenar: CPU %</option>
              <option value="name">Ordenar: Nome</option>
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Intervalo de atualização automática"
            value={autoRefreshSec}
            onChange={(e) => setAutoRefreshSec(Number(e.target.value))}
            className="rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 text-xs text-slate-200 focus:border-violet-500 focus:outline-none"
          >
            <option value={0}>Auto-refresh: Desligado</option>
            <option value={3}>Auto-refresh: 3s</option>
            <option value={5}>Auto-refresh: 5s</option>
            <option value={10}>Auto-refresh: 10s</option>
          </select>
          {selectedPkgs.size > 0 && (
            <button
              type="button"
              onClick={() => void handleForceStop(Array.from(selectedPkgs))}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-500"
            >
              <OctagonX className="h-3.5 w-3.5" />
              Forçar Parada ({selectedPkgs.size})
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </button>
        </div>
      </div>

      {sampleHistory.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-white/[0.07] bg-[#121420] px-4 py-2.5 text-[11px]">
          <span className="font-semibold text-slate-300">Histórico em memória ({sampleHistory.length} amostra(s)):</span>
          <div className="flex flex-wrap items-center gap-2 font-mono">
            {sampleHistory.map((pt, idx) => (
              <span key={`${pt.at}-${idx}`} className="rounded-lg bg-[#0B0C14] border border-white/[0.06] px-2 py-1 text-slate-300">
                {pt.at} · <strong className="text-violet-300">{formatBytes(pt.totalRssBytes)}</strong> ({pt.count} proc)
              </span>
            ))}
          </div>
        </div>
      )}

      {tab === 'processes' ? (
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] overflow-hidden">
          <div className="overflow-x-auto max-h-[580px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#161929] text-slate-400 border-b border-white/[0.06]">
                <tr>
                  <th className="w-10 px-4 py-3" />
                  <th className="px-3 py-3 font-semibold">PID</th>
                  <th className="px-3 py-3 font-semibold">Processo / Pacote</th>
                  <th className="px-3 py-3 font-semibold">Usuário</th>
                  <th className="px-3 py-3 font-semibold">Estado</th>
                  <th className="px-3 py-3 font-semibold text-right">CPU</th>
                  <th className="px-3 py-3 font-semibold text-right">RAM (RSS)</th>
                  <th className="px-4 py-3 font-semibold text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {filteredProcesses.map((proc) => {
                  const pkgBase = proc.packageName.split(':')[0];
                  const canForceStop = pkgBase.includes('.') && !proc.isEssential;
                  return (
                    <tr key={`${proc.pid}-${proc.packageName}`} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-2.5">
                        {canForceStop && (
                          <input
                            type="checkbox"
                            checked={selectedPkgs.has(pkgBase)}
                            onChange={() => {
                              setSelectedPkgs((prev) => {
                                const next = new Set(prev);
                                if (next.has(pkgBase)) next.delete(pkgBase);
                                else next.add(pkgBase);
                                return next;
                              });
                            }}
                            aria-label={`Selecionar ${proc.packageName}`}
                            className="rounded border-white/20 bg-[#0B0C14] accent-violet-600"
                          />
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-slate-400">{proc.pid}</td>
                      <td className="px-3 py-2.5 font-mono text-white max-w-md">
                        <div className="flex items-center gap-2">
                          <span className="truncate">{proc.packageName}</span>
                          {proc.isEssential && (
                            <span
                              title={proc.essentialReason || 'Componente essencial do sistema'}
                              className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-sans text-amber-300 shrink-0"
                            >
                              <ShieldAlert className="h-3 w-3" />
                              Essencial
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-slate-400">
                        {proc.user}
                        {proc.userId !== null && proc.userId !== undefined ? ` (ID ${proc.userId})` : ''}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-slate-400">{proc.state}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-sky-300">
                        {typeof proc.cpuPercent === 'number' ? `${proc.cpuPercent.toFixed(1)}%` : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-violet-300">
                        {formatBytes(proc.rssKb * 1024)}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {canForceStop ? (
                          <button
                            type="button"
                            onClick={() => void handleForceStop([pkgBase])}
                            className="rounded-lg border border-white/10 bg-[#181B2A] px-2.5 py-1 text-[11px] text-amber-300 hover:bg-[#22263A]"
                          >
                            Forçar Parada
                          </button>
                        ) : proc.isEssential ? (
                          <span className="text-[11px] text-slate-500">Protegido</span>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] overflow-hidden">
          <div className="overflow-x-auto max-h-[580px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#161929] text-slate-400 border-b border-white/[0.06]">
                <tr>
                  <th className="px-4 py-3 font-semibold">Pacote</th>
                  <th className="px-3 py-3 font-semibold">Serviço</th>
                  <th className="px-3 py-3 font-semibold">Processo</th>
                  <th className="px-3 py-3 font-semibold">PID</th>
                  <th className="px-4 py-3 font-semibold text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {filteredServices.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                      {loading ? 'Consultando dumpsys activity services...' : 'Nenhum serviço encontrado.'}
                    </td>
                  </tr>
                ) : (
                  filteredServices.map((svc, idx) => (
                    <tr key={`${svc.packageName}-${svc.serviceName}-${idx}`} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-2.5 font-mono text-white">{svc.packageName}</td>
                      <td className="px-3 py-2.5 font-mono text-slate-300 truncate max-w-sm">{svc.serviceName}</td>
                      <td className="px-3 py-2.5 font-mono text-slate-400">{svc.processName}</td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-slate-400">{svc.pid ?? '—'}</td>
                      <td className="px-4 py-2.5 text-right">
                        {svc.packageName.includes('.') && (
                          <button
                            type="button"
                            onClick={() => void handleForceStop([svc.packageName])}
                            className="rounded-lg border border-white/10 bg-[#181B2A] px-2.5 py-1 text-[11px] text-amber-300 hover:bg-[#22263A]"
                          >
                            Forçar Parada
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

