import { CheckCircle2, ChevronDown, ChevronRight, History, RotateCcw, XCircle } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { api } from '../api/client';
import { OperationJob } from '../types/adb';
import { formatTimestamp, translateOperationStatus } from '../utils/formatters';

interface HistoryViewProps {
  history: OperationJob[];
  onReverted: () => void;
}

export const HistoryView: React.FC<HistoryViewProps> = ({ history, onReverted }) => {
  const [statusFilter, setStatusFilter] = useState<'all' | 'completed' | 'failed' | 'reversible'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const filtered = useMemo(() => {
    return history.filter((job) => {
      if (statusFilter === 'completed') return job.status === 'completed';
      if (statusFilter === 'failed') return job.status === 'failed' || job.status === 'partial';
      if (statusFilter === 'reversible') return job.reversibleCount > 0 && !job.revertedAt;
      return true;
    });
  }, [history, statusFilter]);

  const handleRevert = async (jobId: string) => {
    setRevertingId(jobId);
    setFeedback(null);
    try {
      const res = await api.revertOperation(jobId);
      setFeedback(`Reversão executada: ${res.job.title} (${translateOperationStatus(res.job.status)}).`);
      onReverted();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Falha ao reverter operação.');
    } finally {
      setRevertingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#121420] p-4">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <History className="h-4 w-4 text-violet-400" />
          Registro de Operações ({history.length})
        </div>
        <div className="flex items-center gap-1 rounded-xl bg-[#0B0C14] p-1 border border-white/[0.06]">
          {(
            [
              ['all', 'Todas'],
              ['completed', 'Concluídas'],
              ['failed', 'Com Erros'],
              ['reversible', 'Reversíveis'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setStatusFilter(k)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                statusFilter === k ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {feedback && (
        <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 px-4 py-2.5 text-xs text-violet-200">
          {feedback}
        </div>
      )}

      <div className="space-y-2.5">
        {filtered.length === 0 ? (
          <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-8 text-center text-xs text-slate-400">
            Nenhuma operação registrada para este filtro.
          </div>
        ) : (
          filtered.map((job) => {
            const expanded = expandedId === job.id;
            const canRevert = job.reversibleCount > 0 && !job.revertedAt;
            return (
              <div
                key={job.id}
                className="rounded-2xl border border-white/[0.07] bg-[#121420] overflow-hidden"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : job.id)}
                    className="flex items-center gap-3 text-left min-w-0 flex-1"
                  >
                    {expanded ? (
                      <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white truncate">{job.title}</div>
                      <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                        Dispositivo: {job.deviceSerial} · Perfil ID: {job.userId} · {formatTimestamp(job.createdAt)}
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-3 shrink-0">
                    <span
                      className={`text-xs font-medium ${
                        job.status === 'completed'
                          ? 'text-emerald-400'
                          : job.status === 'failed'
                            ? 'text-rose-400'
                            : 'text-amber-400'
                      }`}
                    >
                      {translateOperationStatus(job.status)} ({job.completedItems}/{job.totalItems})
                    </span>

                    {canRevert && (
                      <button
                        type="button"
                        disabled={revertingId === job.id}
                        onClick={() => void handleRevert(job.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        {revertingId === job.id ? 'Revertendo...' : 'Reverter'}
                      </button>
                    )}

                    {job.revertedAt && (
                      <span className="text-[11px] text-slate-500">Revertida</span>
                    )}
                  </div>
                </div>

                {expanded && (
                  <div className="border-t border-white/[0.06] bg-[#0B0C14] px-5 py-3 space-y-1.5 text-[11px] font-mono">
                    {job.results.map((r, i) => (
                      <div key={`${r.target}-${i}`} className="flex items-start justify-between gap-3 py-0.5">
                        <span className="flex items-center gap-1.5 text-slate-200">
                          {r.success ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                          )}
                          {r.target}
                        </span>
                        <span className="text-slate-400 text-right">{r.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
