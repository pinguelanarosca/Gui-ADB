import { OctagonX, RefreshCw, Search } from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { RunningProcess } from '../types/adb';
import { formatBytes } from '../utils/formatters';

interface ProcessesViewProps {
  serial: string | null;
  userId: number;
  onJobEnqueued: () => void;
}

export const ProcessesView: React.FC<ProcessesViewProps> = ({ serial, userId, onJobEnqueued }) => {
  const [processes, setProcesses] = useState<RunningProcess[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedPkgs, setSelectedPkgs] = useState<Set<string>>(new Set());

  const loadProcesses = async () => {
    if (!serial) return;
    setLoading(true);
    try {
      const res = await api.listProcesses(serial);
      setProcesses(res.processes);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProcesses();
  }, [serial]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return processes.filter((p) => !q || p.packageName.toLowerCase().includes(q) || String(p.pid).includes(q));
  }, [processes, search]);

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
    setTimeout(() => void loadProcesses(), 1000);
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
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#121420] p-4">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
          <input
            type="text"
            placeholder="Filtrar processo ou PID..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-xl border border-white/10 bg-[#0B0C14] pl-9 pr-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-2">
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
            onClick={() => void loadProcesses()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar ({processes.length})
          </button>
        </div>
      </div>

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
                <th className="px-3 py-3 font-semibold text-right">RAM (RSS)</th>
                <th className="px-4 py-3 font-semibold text-right">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {filtered.map((proc) => {
                const pkgBase = proc.packageName.split(':')[0];
                const canForceStop = pkgBase.includes('.');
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
                    <td className="px-3 py-2.5 font-mono text-white truncate max-w-md">{proc.packageName}</td>
                    <td className="px-3 py-2.5 font-mono text-slate-400">{proc.user}</td>
                    <td className="px-3 py-2.5 font-mono text-slate-400">{proc.state}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-violet-300">
                      {formatBytes(proc.rssKb * 1024)}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {canForceStop && (
                        <button
                          type="button"
                          onClick={() => void handleForceStop([pkgBase])}
                          className="rounded-lg border border-white/10 bg-[#181B2A] px-2.5 py-1 text-[11px] text-amber-300 hover:bg-[#22263A]"
                        >
                          Forçar Parada
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
