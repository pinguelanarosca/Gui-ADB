import { CheckSquare, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import React, { useEffect, useState } from 'react';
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
  const [loading, setLoading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const scan = async () => {
    if (!serial) return;
    setLoading(true);
    try {
      const res = await api.scanCleaner(serial);
      setCategories(res.categories);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void scan();
  }, [serial]);

  useEffect(() => {
    if (
      lastCompletedJob &&
      lastCompletedJob.deviceSerial === serial &&
      (lastCompletedJob.type === 'clean_paths' || lastCompletedJob.type === 'clean_trim_caches')
    ) {
      void scan();
    }
  }, [lastCompletedJob]);

  const toggle = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectedItems = categories.filter((c) => selectedIds.has(c.id));
  const totalRecoverable = selectedItems.reduce((acc, c) => acc + c.estimatedBytes, 0);

  const buildTargets = () => {
    const targets: string[] = [];
    for (const cat of selectedItems) {
      if (cat.id === 'system_trim_caches') targets.push('__trim_caches__');
      else if (cat.id === 'thumbnails') targets.push('__thumbnails__');
      else if (cat.id === 'empty_dirs') targets.push('__empty_dirs__');
      else if (cat.id === 'temp_logs') targets.push('__temp_logs__');
      else targets.push(...(cat.allPaths || cat.samplePaths));
    }
    return targets;
  };

  const handleClean = async () => {
    if (!serial) return;
    const targets = buildTargets();
    if (targets.length === 0) return;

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
              Esta central remove exclusivamente caches gerenciados (<span className="font-mono">pm trim-caches</span>), miniaturas e arquivos temporários residuais (<span className="font-mono">.tmp/.log/.bak</span>). Contas, bancos de dados e logins de aplicativos NÃO são tocados aqui (para apagar dados completos de um app específico, utilize a opção explícita no Gerenciador de Aplicativos).
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={scan}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Reescanear Dispositivo
        </button>
      </div>

      {/* Category cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {categories.map((cat) => {
          const checked = selectedIds.has(cat.id);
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
                    {cat.itemCount} item(ns)
                  </div>
                </div>
              </div>

              {cat.samplePaths.length > 0 && (
                <div className="mt-3 rounded-xl bg-[#0B0C14] p-2.5 max-h-24 overflow-y-auto font-mono text-[11px] text-slate-400 space-y-0.5">
                  {cat.samplePaths.slice(0, 6).map((p) => (
                    <div key={p} className="truncate">
                      {p}
                    </div>
                  ))}
                  {cat.itemCount > 6 && (
                    <div className="text-slate-500">
                      ... +{cat.itemCount - 6} item(ns) neste escopo{cat.truncated ? ' (lista detalhada truncada na prévia)' : ''}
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
          disabled={selectedItems.length === 0 || loading}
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
        description="As categorias marcadas serão limpas em lote na fila assíncrona. Caches serão recriados naturalmente conforme necessário; arquivos temporários e miniaturas selecionadas serão removidos."
        deviceSerial={serial}
        userId={userId}
        targets={selectedItems.map((i) => `${i.label} (${i.itemCount} item(ns))`)}
        destructive={selectedItems.some((c) => c.type !== 'cache')}
        confirmLabel="Iniciar Limpeza"
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void handleClean()}
      />
    </div>
  );
};
