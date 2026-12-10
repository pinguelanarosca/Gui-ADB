import { AlertTriangle, ArrowLeftRight, CheckCircle2, Clock, Layers, Pause, Play, RotateCw, X, XCircle } from 'lucide-react';
import React, { useState } from 'react';
import { api } from '../api/client';
import { ConfirmBatchModal } from '../components/ConfirmBatchModal';
import { OperationItemResult, OperationJob, OperationResultStatus, OperationType } from '../types/adb';
import { formatDuration, translateOperationStatus } from '../utils/formatters';

interface RetryOpts {
  onlyFailed?: boolean;
  itemIds?: string[];
  includeUnknownResult?: boolean;
}

interface BatchOpsViewProps {
  serial: string | null;
  userId: number;
  activeJobs: OperationJob[];
  recentJobs: OperationJob[];
  queuePaused?: boolean;
  onPauseResume?: () => void;
  onRetryJob?: (id: string, opts?: RetryOpts) => Promise<void> | void;
  onCancelJob: (id: string) => void;
  onJobEnqueued: () => void;
}

function getEffectiveStatus(r: OperationItemResult): OperationResultStatus {
  if (r.resultStatus) return r.resultStatus;
  return r.success ? 'success' : 'confirmed_failure';
}

function statusBadge(status: OperationResultStatus) {
  if (status === 'success') {
    return (
      <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
        Sucesso
      </span>
    );
  }
  if (status === 'unknown_result') {
    return (
      <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] bg-amber-500/15 text-amber-300 border border-amber-500/30">
        Resultado desconhecido
      </span>
    );
  }
  if (status === 'unexecuted') {
    return (
      <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] bg-slate-500/15 text-slate-300 border border-slate-500/30">
        Não executado
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] bg-rose-500/15 text-rose-300 border border-rose-500/25">
      Falha confirmada
    </span>
  );
}

export const BatchOpsView: React.FC<BatchOpsViewProps> = ({
  serial,
  userId,
  activeJobs,
  recentJobs,
  queuePaused = false,
  onPauseResume,
  onRetryJob,
  onCancelJob,
  onJobEnqueued,
}) => {
  const [title, setTitle] = useState('Operação em Lote Personalizada');
  const [opType, setOpType] = useState<OperationType>('app_disable');
  const [targetsText, setTargetsText] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [selectedItemsByJob, setSelectedItemsByJob] = useState<Record<string, string[]>>({});
  const [retryFeedback, setRetryFeedback] = useState<string | null>(null);
  const [unknownConfirmJob, setUnknownConfirmJob] = useState<{
    job: OperationJob;
    itemIds?: string[];
  } | null>(null);

  const parsedTargets = targetsText
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const isDestructive =
    opType === 'app_uninstall' ||
    opType === 'app_disable' ||
    opType === 'app_clear_data' ||
    opType === 'file_delete';

  const handleLaunchBatch = async () => {
    if (!serial || parsedTargets.length === 0) return;
    await api.enqueueOperation({
      title: title.trim() || 'Lote personalizado',
      type: opType,
      deviceSerial: serial,
      userId,
      destructive: isDestructive,
      items: parsedTargets.map((t) => ({ target: t })),
    });
    setConfirmOpen(false);
    setTargetsText('');
    onJobEnqueued();
  };

  const toggleItemSelection = (jobId: string, itemId: string) => {
    setSelectedItemsByJob((prev) => {
      const current = new Set(prev[jobId] || []);
      if (current.has(itemId)) current.delete(itemId);
      else current.add(itemId);
      return { ...prev, [jobId]: Array.from(current) };
    });
  };

  const triggerRetry = async (job: OperationJob, opts: RetryOpts) => {
    if (!onRetryJob) return;
    setRetryFeedback(null);

    if (job.destructive && !opts.includeUnknownResult) {
      const chosenIds = opts.itemIds && opts.itemIds.length > 0 ? new Set(opts.itemIds) : null;
      const hasUnknownTarget = job.results.some((r, idx) => {
        const key = r.itemId || job.queuedItems?.[idx]?.itemId || `${job.id}-legacy-${idx}`;
        const st = getEffectiveStatus(r);
        if (st !== 'unknown_result') return false;
        return chosenIds ? chosenIds.has(key) : true;
      });
      const hasSafeNonSuccess = job.results.some((r) => {
        const st = getEffectiveStatus(r);
        return st === 'confirmed_failure' || st === 'unexecuted';
      });
      if (hasUnknownTarget && (chosenIds !== null || !hasSafeNonSuccess)) {
        setUnknownConfirmJob({ job, itemIds: opts.itemIds });
        return;
      }
    }

    try {
      await onRetryJob(job.id, opts);
      setSelectedItemsByJob((prev) => ({ ...prev, [job.id]: [] }));
    } catch (err) {
      setRetryFeedback(err instanceof Error ? err.message : 'Não foi possível reexecutar os itens.');
    }
  };

  const allQueue = [...activeJobs, ...recentJobs.filter((r) => !activeJobs.some((a) => a.id === r.id)).slice(0, 10)];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* Batch Builder */}
      <div className="lg:col-span-5 rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <Layers className="h-4 w-4 text-violet-400" />
          Montar Fila de Operação em Massa
        </div>

        <div className="space-y-3 text-xs">
          <div>
            <label htmlFor="batch-title" className="block text-slate-400 mb-1">
              Nome da operação
            </label>
            <input
              id="batch-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 text-white focus:border-violet-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="batch-type" className="block text-slate-400 mb-1">
              Ação em lote
            </label>
            <select
              id="batch-type"
              value={opType}
              onChange={(e) => setOpType(e.target.value as OperationType)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 text-white focus:border-violet-500 focus:outline-none"
            >
              <option value="app_disable">Desativar pacotes (pm disable-user)</option>
              <option value="app_enable">Reativar pacotes (pm enable)</option>
              <option value="app_uninstall">Desinstalar pacotes (pm uninstall --user)</option>
              <option value="app_restore">Restaurar pacotes removidos (install-existing)</option>
              <option value="app_export_apk">Exportar APKs em lote</option>
              <option value="app_clear_cache">Limpar cache externo de pacotes</option>
              <option value="app_clear_data">Limpar dados integrais de pacotes (DESTRUTIVO)</option>
              <option value="process_force_stop">Forçar parada de processos (am force-stop)</option>
              <option value="file_delete">Excluir caminhos em /sdcard/ (DESTRUTIVO)</option>
            </select>
          </div>

          <div>
            <label htmlFor="batch-targets" className="block text-slate-400 mb-1">
              Lista de alvos (1 por linha — pacote ou caminho)
            </label>
            <textarea
              id="batch-targets"
              rows={7}
              placeholder={'com.example.bloatware1\ncom.example.bloatware2'}
              value={targetsText}
              onChange={(e) => setTargetsText(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0C14] p-3 font-mono text-xs text-white placeholder-slate-600 focus:border-violet-500 focus:outline-none"
            />
          </div>

          <button
            type="button"
            disabled={!serial || parsedTargets.length === 0}
            onClick={() => (isDestructive ? setConfirmOpen(true) : void handleLaunchBatch())}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-violet-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
          >
            <Play className="h-3.5 w-3.5" />
            Enfileirar Lote ({parsedTargets.length} item(ns))
          </button>
        </div>
      </div>

      {/* Live Queue & Detailed Item Results */}
      <div className="lg:col-span-7 rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <ArrowLeftRight className="h-4 w-4 text-sky-400" />
            Monitor da Fila de Execução
          </div>
          <div className="flex items-center gap-2.5">
            <span className="text-xs text-slate-400 tabular-nums">
              {activeJobs.length} ativa(s){queuePaused ? ' · Pausada' : ''}
            </span>
            {onPauseResume && (
              <button
                type="button"
                onClick={onPauseResume}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                  queuePaused
                    ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                    : 'border-amber-500/30 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                }`}
              >
                {queuePaused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                {queuePaused ? 'Retomar Fila' : 'Pausar Fila'}
              </button>
            )}
          </div>
        </div>

        {retryFeedback && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            {retryFeedback}
          </div>
        )}

        <div className="space-y-3 max-h-[600px] overflow-y-auto">
          {allQueue.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              A fila está vazia. Enfileire operações aqui ou a partir dos módulos de Aplicativos, Limpeza e Permissões.
            </div>
          ) : (
            allQueue.map((job) => {
              const selectedIds = selectedItemsByJob[job.id] || [];
              const hasRetryable =
                (job.status === 'failed' || job.status === 'partial' || job.status === 'cancelled') &&
                Boolean(job.queuedItems?.length) &&
                job.results.some((r) => getEffectiveStatus(r) !== 'success');

              return (
                <div key={job.id} className="rounded-xl border border-white/[0.06] bg-[#0B0C14] p-4 space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="text-xs font-bold text-white">{job.title}</div>
                      <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                        Dispositivo: {job.deviceSerial} · Usuário {job.userId} · {job.completedItems}/{job.totalItems}
                        {job.status === 'running' && typeof job.estimatedRemainingMs === 'number' && job.estimatedRemainingMs > 0
                          ? ` · ETA ~${formatDuration(Math.max(1, Math.round(job.estimatedRemainingMs / 1000)))}`
                          : ''}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-violet-300">
                        {translateOperationStatus(job.status)}
                      </span>
                      {(job.status === 'pending' || job.status === 'running') && (
                        <button
                          type="button"
                          onClick={() => onCancelJob(job.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
                        >
                          <X className="h-3 w-3" />
                          Cancelar
                        </button>
                      )}
                      {onRetryJob && hasRetryable && selectedIds.length > 0 && (
                        <button
                          type="button"
                          onClick={() => void triggerRetry(job, { itemIds: selectedIds, onlyFailed: false })}
                          className="inline-flex items-center gap-1 rounded-lg border border-violet-500/35 bg-violet-500/15 px-2 py-1 text-[11px] text-violet-200 hover:bg-violet-500/25"
                        >
                          <RotateCw className="h-3 w-3" />
                          Reexecutar selecionados ({selectedIds.length})
                        </button>
                      )}
                      {onRetryJob && hasRetryable && (
                        <button
                          type="button"
                          onClick={() => void triggerRetry(job, { onlyFailed: true })}
                          className="inline-flex items-center gap-1 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2 py-1 text-[11px] text-sky-300 hover:bg-sky-500/20"
                        >
                          <RotateCw className="h-3 w-3" />
                          Reexecutar falhos
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="h-1.5 w-full rounded-full bg-[#191C2D] overflow-hidden">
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

                  {job.results.length > 0 && (
                    <div className="max-h-44 overflow-y-auto space-y-1.5 pt-1 text-[11px] font-mono">
                      {job.results.map((r, i) => {
                        const itemId = r.itemId || job.queuedItems?.[i]?.itemId || `${job.id}-legacy-${i}`;
                        const status = getEffectiveStatus(r);
                        const canSelect =
                          (job.status === 'failed' || job.status === 'partial' || job.status === 'cancelled') &&
                          status !== 'success';

                        return (
                          <div key={itemId} className="flex items-start justify-between gap-2">
                            <label className="flex items-center gap-1.5 text-slate-200 truncate cursor-pointer">
                              {canSelect && (
                                <input
                                  type="checkbox"
                                  checked={selectedIds.includes(itemId)}
                                  onChange={() => toggleItemSelection(job.id, itemId)}
                                  className="rounded border-white/20 bg-[#121420] accent-violet-600"
                                />
                              )}
                              {status === 'success' ? (
                                <CheckCircle2 className="h-3 w-3 text-emerald-400 shrink-0" />
                              ) : status === 'unknown_result' ? (
                                <AlertTriangle className="h-3 w-3 text-amber-400 shrink-0" />
                              ) : status === 'unexecuted' ? (
                                <Clock className="h-3 w-3 text-slate-400 shrink-0" />
                              ) : (
                                <XCircle className="h-3 w-3 text-rose-400 shrink-0" />
                              )}
                              <span className="truncate">
                                #{i + 1} {r.target}
                              </span>
                            </label>
                            <div className="flex items-center gap-2 shrink-0">
                              {statusBadge(status)}
                              <span className="text-slate-400 truncate max-w-[180px]" title={r.message}>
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
      </div>

      {serial && (
        <ConfirmBatchModal
          open={confirmOpen}
          title={`Confirmar: ${title}`}
          description="Você está prestes a executar uma operação em lote marcada como potencialmente destrutiva."
          deviceSerial={serial}
          userId={userId}
          targets={parsedTargets}
          destructive
          onCancel={() => setConfirmOpen(false)}
          onConfirm={() => void handleLaunchBatch()}
        />
      )}

      {unknownConfirmJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-amber-500/35 bg-[#121420] p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-white">Confirmar Reexecução de Item com Resultado Desconhecido</h3>
                <p className="text-xs text-slate-300">
                  Esta operação destrutiva ({unknownConfirmJob.job.title}) possui itens cujo resultado no dispositivo é desconhecido (ex.: timeout ou queda do servidor durante a execução). Reexecutá-los pode repetir uma ação já aplicada.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setUnknownConfirmJob(null)}
                className="rounded-xl border border-white/10 bg-[#181B2A] px-3 py-1.5 text-xs text-slate-300 hover:bg-[#22263A]"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = unknownConfirmJob;
                  setUnknownConfirmJob(null);
                  void triggerRetry(target.job, {
                    itemIds: target.itemIds,
                    onlyFailed: target.itemIds ? false : true,
                    includeUnknownResult: true,
                  });
                }}
                className="rounded-xl bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
              >
                Confirmar Reexecução Mesmo Assim
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
