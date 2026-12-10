import { CheckSquare, ChevronDown, ChevronUp, HardDrive, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { ConfirmBatchModal } from '../components/ConfirmBatchModal';
import { CleanableCategory, OperationJob } from '../types/adb';
import { formatBytes } from '../utils/formatters';

interface CleanerViewProps {
  serial: string | null;
  userId: number;
  lastCompletedJob?: OperationJob | null;
  onJobEnqueued: () => void;
}

export const CleanerView: React.FC<CleanerViewProps> = ({
  serial,
  userId,
  lastCompletedJob,
  onJobEnqueued,
}) => {
  const [categories, setCategories] = useState<CleanableCategory[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set(['system_trim_caches', 'thumbnails']));
  const [excludedPaths, setExcludedPaths] = useState<Set<string>>(new Set());
  const [expandedCatId, setExpandedCatId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [freeBeforeBytes, setFreeBeforeBytes] = useState<number | null>(null);
  const [freeAfterBytes, setFreeAfterBytes] = useState<number | null>(null);
  const lastReloadJobRef = useRef<string | null>(null);

  const scan = async () => {
    if (!serial) return;
    setLoading(true);
    try {
      const [scanRes, ovRes] = await Promise.all([
        api.scanCleaner(serial, userId),
        api.getDeviceOverview(serial).catch(() => null),
      ]);
      setCategories(scanRes.categories);
      setExcludedPaths(new Set());
      if (ovRes?.overview.storage.freeBytes !== undefined && ovRes.overview.storage.freeBytes !== null) {
        if (freeBeforeBytes === null) {
          setFreeBeforeBytes(ovRes.overview.storage.freeBytes);
        } else {
          setFreeAfterBytes(ovRes.overview.storage.freeBytes);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setFreeBeforeBytes(null);
    setFreeAfterBytes(null);
    void scan();
  }, [serial, userId]);

  useEffect(() => {
    if (!lastCompletedJob || lastCompletedJob.deviceSerial !== serial) return;
    if (lastCompletedJob.id === lastReloadJobRef.current) return;
    if (lastCompletedJob.type === 'clean_paths' || lastCompletedJob.type === 'clean_trim_caches') {
      lastReloadJobRef.current = lastCompletedJob.id;
      void scan();
    }
  }, [lastCompletedJob, serial]);

  const toggle = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleExcludedPath = (p: string) => {
    setExcludedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  const selectedItems = categories.filter((c) => selectedIds.has(c.id));
  const totalRecoverable = selectedItems.reduce((acc, c) => acc + c.estimatedBytes, 0);

  const buildTargets = () => {
    const targets: string[] = [];
    for (const cat of selectedItems) {
      if (cat.id === 'system_trim_caches') {
        targets.push('__trim_caches__');
        continue;
      }
      const catPaths = cat.allPaths || cat.samplePaths || [];
      const hasExclusions = catPaths.some((p) => excludedPaths.has(p));
      if (!hasExclusions) {
        if (cat.id === 'thumbnails') targets.push('__thumbnails__');
        else if (cat.id === 'empty_dirs') targets.push('__empty_dirs__');
        else if (cat.id === 'temp_logs') targets.push('__temp_logs__');
        else targets.push(...catPaths);
      } else {
        targets.push(...catPaths.filter((p) => !excludedPaths.has(p)));
      }
    }
    return targets;
  };

  const handleClean = async () => {
    if (!serial) return;
    const targets = buildTargets();
    if (targets.length === 0) return;

    try {
      const ov = await api.getDeviceOverview(serial);
      setFreeBeforeBytes(ov.overview.storage.freeBytes ?? null);
      setFreeAfterBytes(null);
    } catch {
      // ignore snapshot failure
    }

    await api.enqueueOperation({
      title: `Limpeza em massa (${selectedItems.length} categoria(s))`,
      type: 'clean_paths',
      deviceSerial: serial,
      userId,
      destructive: selectedItems.some((c) => c.type !== 'cache'),
      items: targets.map((t) => ({ target: t })),
    });
    setConfirmOpen(false);
    onJobEnqueued();
  };

  const previewTargets = buildTargets();

  if (!serial) {
    return (
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-8 text-center text-sm text-slate-400">
        Conecte um dispositivo Android para escanear caches e arquivos temporários reais.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Safety distinction banner */}
      <div className="rounded-2xl border border-emerald-500/20 bg-emerald-950/20 p-4 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <ShieldCheck className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
          <div className="text-xs text-slate-300 space-y-1">
            <div className="font-semibold text-white">
              Diferenciação Segura: Limpeza de Cache vs. Exclusão Integral de Dados
            </div>
            <p className="text-slate-400">
              Esta central remove exclusivamente caches gerenciados (<span className="font-mono">pm trim-caches</span>), miniaturas, arquivos temporários (<span className="font-mono">.tmp/.log/.bak</span>) e APKs residuais no perfil ID {userId}. Contas, bancos de dados e logins de aplicativos NÃO são tocados aqui.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void scan()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Reescanear Dispositivo
        </button>
      </div>

      {/* Free space before vs after delta */}
      {freeBeforeBytes !== null && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#121420] px-4 py-3 text-xs">
          <div className="flex items-center gap-2 text-slate-300">
            <HardDrive className="h-4 w-4 text-sky-400" />
            <span>Espaço livre ({freeAfterBytes !== null ? 'Antes vs Depois' : 'Leitura atual'}):</span>
            <strong className="font-mono text-white">{formatBytes(freeBeforeBytes)}</strong>
            {freeAfterBytes !== null && (
              <>
                <span className="text-slate-500">→</span>
                <strong className="font-mono text-emerald-300">{formatBytes(freeAfterBytes)}</strong>
                <span
                  className={`font-mono font-semibold ${
                    freeAfterBytes - freeBeforeBytes >= 0 ? 'text-emerald-400' : 'text-amber-300'
                  }`}
                >
                  ({freeAfterBytes - freeBeforeBytes >= 0 ? '+' : ''}
                  {formatBytes(Math.abs(freeAfterBytes - freeBeforeBytes))})
                </span>
              </>
            )}
          </div>
          {excludedPaths.size > 0 && (
            <span className="font-mono text-amber-300">
              {excludedPaths.size} caminho(s) protegido(s) manualmente nesta sessão
            </span>
          )}
        </div>
      )}

      {/* Category cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {categories.map((cat) => {
          const checked = selectedIds.has(cat.id);
          const paths = cat.allPaths || cat.samplePaths || [];
          const excludedInCat = paths.filter((p) => excludedPaths.has(p)).length;
          const isExpanded = expandedCatId === cat.id;
          return (
            <div
              key={cat.id}
              className={`rounded-2xl border p-5 transition-colors ${
                checked
                  ? 'border-violet-500/45 bg-[#16192B]'
                  : 'border-white/[0.07] bg-[#121420]'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <label className="flex items-start gap-3 cursor-pointer flex-1">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(cat.id)}
                    className="mt-1 rounded border-white/20 bg-[#0B0C14] accent-violet-600"
                  />
                  <div>
                    <div className="text-sm font-semibold text-white">{cat.label}</div>
                    <div className="text-xs text-slate-400 mt-1">{cat.description}</div>
                    {cat.note && (
                      <div className="text-[11px] text-amber-300 mt-1">{cat.note}</div>
                    )}
                    <div className="text-[11px] font-mono text-slate-500 mt-2">
                      Escopo: {cat.pathOrScope}
                    </div>
                  </div>
                </label>

                <div className="text-right shrink-0">
                  <div className="text-sm font-mono tabular-nums font-bold text-violet-300">
                    {cat.id === 'system_trim_caches' ? 'Automático' : formatBytes(cat.estimatedBytes)}
                  </div>
                  <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                    {cat.itemCount} item(ns){excludedInCat > 0 ? ` (-${excludedInCat} proteg.)` : ''}
                  </div>
                </div>
              </div>

              {paths.length > 0 && (
                <div className="mt-3 space-y-2">
                  <button
                    type="button"
                    onClick={() => setExpandedCatId(isExpanded ? null : cat.id)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-300 hover:text-sky-200"
                  >
                    {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    {isExpanded
                      ? 'Recolher prévia e exclusões'
                      : `Pré-visualizar e excluir itens específicos (${paths.length})`}
                  </button>

                  {isExpanded ? (
                    <div className="rounded-xl bg-[#0B0C14] p-2.5 max-h-48 overflow-y-auto space-y-1 font-mono text-[11px]">
                      {paths.slice(0, 150).map((p) => {
                        const keep = !excludedPaths.has(p);
                        return (
                          <label key={p} className="flex items-center gap-2 text-slate-300 cursor-pointer py-0.5">
                            <input
                              type="checkbox"
                              checked={keep}
                              onChange={() => toggleExcludedPath(p)}
                              className="rounded border-white/20 accent-violet-600 shrink-0"
                            />
                            <span className={`truncate ${keep ? '' : 'line-through text-slate-500'}`}>{p}</span>
                          </label>
                        );
                      })}
                      {paths.length > 150 && (
                        <div className="text-slate-500 pt-1">
                          Exibindo os primeiros 150 caminhos de {paths.length}.
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-xl bg-[#0B0C14] p-2.5 max-h-24 overflow-y-auto font-mono text-[11px] text-slate-400 space-y-0.5">
                      {cat.samplePaths.slice(0, 4).map((p) => (
                        <div key={p} className="truncate">
                          {p}
                        </div>
                      ))}
                      {cat.itemCount > 4 && (
                        <div className="text-slate-500">
                          ... +{cat.itemCount - 4} item(ns){cat.truncated ? ' (lista truncada)' : ''}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Action Footer */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/[0.07] bg-[#121420] p-4">
        <div className="flex items-center gap-3 text-xs">
          <CheckSquare className="h-4 w-4 text-violet-400" />
          <span className="text-slate-300">
            Selecionado: <strong className="text-white">{selectedItems.length}</strong> categoria(s) ·
            Espaço estimado em resíduos: <strong className="font-mono text-violet-300">{formatBytes(totalRecoverable)}</strong> + caches internos do Android
          </span>
        </div>

        <button
          type="button"
          disabled={previewTargets.length === 0 || loading}
          onClick={() => setConfirmOpen(true)}
          className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-40 transition-colors"
        >
          <Sparkles className="h-4 w-4" />
          Executar Limpeza Selecionada
        </button>
      </div>

      <ConfirmBatchModal
        open={confirmOpen}
        title="Confirmar limpeza em massa"
        description="As categorias/caminhos confirmados serão limpos em lote na fila assíncrona. Itens desmarcados manualmente serão preservados."
        deviceSerial={serial}
        userId={userId}
        targets={previewTargets.slice(0, 60)}
        destructive={selectedItems.some((c) => c.type !== 'cache')}
        confirmLabel="Iniciar Limpeza"
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void handleClean()}
      />
    </div>
  );
};
