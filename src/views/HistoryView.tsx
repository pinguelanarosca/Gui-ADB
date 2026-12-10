import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Clock, History, RotateCcw, RotateCw, XCircle } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { api } from '../api/client';
import { OperationItemResult, OperationJob, OperationResultStatus } from '../types/adb';
import { formatTimestamp, translateOperationStatus } from '../utils/formatters';

interface RetryOpts {
  onlyFailed?: boolean;
  itemIds?: string[];
  includeUnknownResult?: boolean;
}

interface HistoryViewProps {
  history: OperationJob[];
  onRetryJob?: (id: string, opts?: RetryOpts) => Promise<void> | void;
  onReverted: () => void;
}

function getEffectiveStatus(r: OperationItemResult): OperationResultStatus {
  if (r.resultStatus) return r.resultStatus;
  return r.success ? 'success' : 'confirmed_failure';
}

function statusBadge(status: OperationResultStatus) {
  if (status === 'success') {
    return <span className="rounded px-1.5 py-0.5 text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">Sucesso</span>;
  }
  if (status === 'unknown_result') {
    return <span className="rounded px-1.5 py-0.5 text-[10px] bg-amber-500/15 text-amber-300 border border-amber-500/30">Resultado desconhecido</span>;
  }
  if (status === 'unexecuted') {
    return <span className="rounded px-1.5 py-0.5 text-[10px] bg-slate-500/15 text-slate-300 border border-slate-500/30">Não executado</span>;
  }
  return <span className="rounded px-1.5 py-0.5 text-[10px] bg-rose-500/15 text-rose-300 border border-rose-500/25">Falha confirmada</span>;
}

export const HistoryView: React.FC<HistoryViewProps> = ({ history, onRetryJob, onReverted }) => {
  const [statusFilter, setStatusFilter] = useState<'all' | 'completed' | 'failed' | 'reversible'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [selectedByJob, setSelectedByJob] = useState<Record<string, string[]>>({});
  const [unknownConfirm, setUnknownConfirm] = useState<{ job: OperationJob; itemIds?: string[] } | null>(null);

  const filtered = useMemo(() => {
    return history.filter((job) => {
      if (statusFilter === 'completed') return job.status === 'completed';
      if (statusFilter === 'failed') return job.status === 'failed' || job.status === 'partial' || job.status === 'cancelled';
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

  const toggleItem = (jobId: string, itemId: string) => {
    setSelectedByJob((prev) => {
      const set = new Set(prev[jobId] || []);
      if (set.has(itemId)) set.delete(itemId);
      else set.add(itemId);
      return { ...prev, [jobId]: Array.from(set) };
    });
  };

  const handleRetry = async (job: OperationJob, opts: RetryOpts) => {
    if (!onRetryJob) return;
    setFeedback(null);

    if (job.destructive && !opts.includeUnknownResult) {
      const chosen = opts.itemIds && opts.itemIds.length > 0 ? new Set(opts.itemIds) : null;
      const hasUnknown = job.results.some((r, idx) => {
        const key = r.itemId || job.queuedItems?.[idx]?.itemId || `${job.id}-legacy-${idx}`;
        if (getEffectiveStatus(r) !== 'unknown_result') return false;
        return chosen ? chosen.has(key) : true;
      });
      const hasSafe = job.results.some((r) => {
        const st = getEffectiveStatus(r);
        return st === 'confirmed_failure' || st === 'unexecuted';
      });
      if (hasUnknown && (chosen !== null || !hasSafe)) {
        setUnknownConfirm({ job, itemIds: opts.itemIds });
        return;
      }
    }

    try {
      await onRetryJob(job.id, opts);
      setSelectedByJob((prev) => ({ ...prev, [job.id]: [] }));
      setFeedback(`Nova operação de reexecução enfileirada a partir de "${job.title}".`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Não foi possível reexecutar.');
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
            const selectedIds = selectedByJob[job.id] || [];
            const canRetry =
              Boolean(onRetryJob) &&
              (job.status === 'failed' || job.status === 'partial' || job.status === 'cancelled') &&
              Boolean(job.queuedItems?.length) &&
              job.results.some((r) => getEffectiveStatus(r) !== 'success');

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

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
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

                    {canRetry && selectedIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleRetry(job, { itemIds: selectedIds, onlyFailed: false })}
                        className="inline-flex items-center gap-1 rounded-lg border border-violet-500/35 bg-violet-500/15 px-2.5 py-1 text-xs font-medium text-violet-200 hover:bg-violet-500/25"
                      >
                        <RotateCw className="h-3 w-3" />
                        Reexecutar selecionados ({selectedIds.length})
                      </button>
                    )}

                    {canRetry && (
                      <button
                        type="button"
                        onClick={() => void handleRetry(job, { onlyFailed: true })}
                        className="inline-flex items-center gap-1 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-xs font-medium text-sky-300 hover:bg-sky-500/20"
                      >
                        <RotateCw className="h-3 w-3" />
                        Reexecutar falhos
                      </button>
                    )}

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
                    {job.results.map((r, i) => {
                      const itemId = r.itemId || job.queuedItems?.[i]?.itemId || `${job.id}-legacy-${i}`;
                      const st = getEffectiveStatus(r);
                      const selectable = canRetry && st !== 'success';
                      return (
                        <div key={itemId} className="flex items-start justify-between gap-3 py-0.5">
                          <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                            {selectable && (
                              <input
                                type="checkbox"
                                checked={selectedIds.includes(itemId)}
                                onChange={() => toggleItem(job.id, itemId)}
                                className="rounded border-white/20 bg-[#121420] accent-violet-600"
                              />
                            )}
                            {st === 'success' ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                            ) : st === 'unknown_result' ? (
                              <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                            ) : st === 'unexecuted' ? (
                              <Clock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                            )}
                            <span>
                              #{i + 1} {r.target}
                            </span>
                          </label>
                          <div className="flex items-center gap-2 shrink-0">
                            {statusBadge(st)}
                            <span className="text-slate-400 text-right max-w-[260px] truncate" title={r.message}>
                              {r.message}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {unknownConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-amber-500/35 bg-[#121420] p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-white">Confirmar Reexecução com Resultado Desconhecido</h3>
                <p className="text-xs text-slate-300">
                  A operação destrutiva "{unknownConfirm.job.title}" contém itens com resultado desconhecido. Confirme explicitamente para reexecutá-los.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setUnknownConfirm(null)}
                className="rounded-xl border border-white/10 bg-[#181B2A] px-3 py-1.5 text-xs text-slate-300 hover:bg-[#22263A]"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = unknownConfirm;
                  setUnknownConfirm(null);
                  void handleRetry(target.job, {
                    itemIds: target.itemIds,
                    onlyFailed: target.itemIds ? false : true,
                    includeUnknownResult: true,
                  });
                }}
                className="rounded-xl bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
              >
                Confirmar Reexecução
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
