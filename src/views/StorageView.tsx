import { Clock, Copy, FileWarning, Folder, FolderSearch, HardDrive, Layers, RefreshCw, Trash2 } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { ConfirmBatchModal } from '../components/ConfirmBatchModal';
import { OperationJob, StorageAnalysisResult } from '../types/adb';
import { formatBytes, formatTimestamp } from '../utils/formatters';

interface StorageViewProps {
  serial: string | null;
  userId: number;
  lastCompletedJob?: OperationJob | null;
  onJobEnqueued: () => void;
}

export const StorageView: React.FC<StorageViewProps> = ({
  serial,
  userId,
  lastCompletedJob,
  onJobEnqueued,
}) => {
  const defaultRoot = userId > 0 ? `/storage/emulated/${userId}` : '/sdcard';
  const [scanPath, setScanPath] = useState(defaultRoot);
  const [minLargeMb, setMinLargeMb] = useState(25);
  const [minAgeDays, setMinAgeDays] = useState(90);
  const [extFilter, setExtFilter] = useState('all');
  const [analysis, setAnalysis] = useState<StorageAnalysisResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [tab, setTab] = useState<'large' | 'old' | 'duplicates' | 'folders'>('large');
  const lastReloadJobRef = useRef<string | null>(null);

  const runAnalysis = async (overridePath?: string) => {
    if (!serial) return;
    const targetPath = overridePath ?? scanPath;
    if (overridePath) setScanPath(overridePath);
    setLoading(true);
    setSelectedPaths(new Set());
    try {
      const res = await api.analyzeStorage(serial, targetPath, minLargeMb, userId, minAgeDays);
      setAnalysis(res.analysis);
      setExtFilter('all');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const root = userId > 0 ? `/storage/emulated/${userId}` : '/sdcard';
    setScanPath(root);
    void runAnalysis(root);
  }, [serial, userId]);

  useEffect(() => {
    if (!serial || !lastCompletedJob || lastCompletedJob.deviceSerial !== serial) return;
    if (lastCompletedJob.id === lastReloadJobRef.current) return;
    if (lastCompletedJob.type === 'file_delete') {
      lastReloadJobRef.current = lastCompletedJob.id;
      void runAnalysis();
    }
  }, [lastCompletedJob, serial]);

  const availableExtensions = useMemo(() => {
    const set = new Set<string>();
    for (const f of analysis?.largeFiles || []) {
      if (f.extension) set.add(f.extension);
    }
    return Array.from(set).sort();
  }, [analysis?.largeFiles]);

  const filteredLargeFiles = useMemo(() => {
    const list = analysis?.largeFiles || [];
    if (extFilter === 'all') return list;
    return list.filter((f) => f.extension === extFilter);
  }, [analysis?.largeFiles, extFilter]);

  const togglePath = (p: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  const handleDeleteSelected = async () => {
    if (!serial || selectedPaths.size === 0) return;
    const targets = Array.from(selectedPaths);
    await api.enqueueOperation({
      title: `Exclusão de arquivos (${targets.length})`,
      type: 'file_delete',
      deviceSerial: serial,
      userId,
      destructive: true,
      items: targets.map((t) => ({ target: t })),
    });
    setConfirmOpen(false);
    setSelectedPaths(new Set());
    onJobEnqueued();
  };

  if (!serial) {
    return (
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-8 text-center text-sm text-slate-400">
        Conecte um dispositivo Android para analisar o armazenamento, arquivos grandes, antigos e duplicados.
      </div>
    );
  }

  const hashLabel =
    analysis?.duplicatesHashedWith === 'sha256'
      ? 'SHA-256'
      : analysis?.duplicatesHashedWith === 'md5'
        ? 'MD5'
        : 'Tamanho/Nome';

  return (
    <div className="space-y-4">
      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#121420] p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label htmlFor="storage-path" className="block text-[11px] text-slate-400 mb-1">
              Diretório raiz (Perfil ID {userId})
            </label>
            <input
              id="storage-path"
              type="text"
              value={scanPath}
              onChange={(e) => setScanPath(e.target.value)}
              className="rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-1.5 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="min-mb" className="block text-[11px] text-slate-400 mb-1">
              Arquivo grande (MB ≥)
            </label>
            <input
              id="min-mb"
              type="number"
              min={1}
              value={minLargeMb}
              onChange={(e) => setMinLargeMb(Number(e.target.value) || 10)}
              className="w-24 rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-1.5 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="min-age-days" className="block text-[11px] text-slate-400 mb-1">
              Antigos (dias ≥)
            </label>
            <input
              id="min-age-days"
              type="number"
              min={1}
              value={minAgeDays}
              onChange={(e) => setMinAgeDays(Number(e.target.value) || 30)}
              className="w-24 rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-1.5 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => void runAnalysis()}
            disabled={loading}
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Analisando...' : 'Analisar Agora'}
          </button>
        </div>

        {selectedPaths.size > 0 && (
          <button
            type="button"
            onClick={() => setConfirmOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Excluir {selectedPaths.size} Selecionado(s)
          </button>
        )}
      </div>

      {/* Category / Extension Breakdown */}
      {analysis?.categoryBreakdown && analysis.categoryBreakdown.length > 0 && (
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-bold text-white">
            <Layers className="h-3.5 w-3.5 text-sky-400" />
            Distribuição por Categoria / Tipo de Arquivo
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
            {analysis.categoryBreakdown.map((cat) => (
              <div key={cat.category} className="rounded-xl border border-white/[0.06] bg-[#0B0C14] p-2.5 text-xs">
                <div className="font-semibold text-slate-200 truncate">{cat.category}</div>
                <div className="font-mono font-bold text-violet-300 mt-1">{formatBytes(cat.totalBytes)}</div>
                <div className="text-[11px] text-slate-500 tabular-nums">{cat.count} arq.</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-[#121420] p-1 border border-white/[0.07]">
          <button
            type="button"
            onClick={() => setTab('large')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
              tab === 'large' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            <FileWarning className="h-3.5 w-3.5" />
            Arquivos Grandes ({analysis?.largeFiles.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setTab('old')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
              tab === 'old' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            Antigos (&gt;{minAgeDays}d) ({analysis?.oldFiles?.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setTab('duplicates')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
              tab === 'duplicates' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Copy className="h-3.5 w-3.5" />
            Duplicados {hashLabel} ({analysis?.duplicateGroups.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setTab('folders')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
              tab === 'folders' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Folder className="h-3.5 w-3.5" />
            Pastas ({analysis?.directories.length ?? 0})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {tab === 'large' && availableExtensions.length > 0 && (
            <select
              aria-label="Filtrar por extensão"
              value={extFilter}
              onChange={(e) => setExtFilter(e.target.value)}
              className="rounded-xl border border-white/10 bg-[#121420] px-2.5 py-1.5 font-mono text-xs text-white"
            >
              <option value="all">Todas extensões</option>
              {availableExtensions.map((ext) => (
                <option key={ext} value={ext}>
                  {ext}
                </option>
              ))}
            </select>
          )}
          {analysis && (
            <div className="text-xs text-slate-400 tabular-nums">
              {analysis.totalScannedFiles} arquivos analisados em <span className="font-mono text-slate-200">{analysis.scannedPath}</span>
            </div>
          )}
        </div>
      </div>

      {/* Tab Content */}
      {tab === 'large' && (
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] overflow-hidden">
          <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#161929] text-slate-400 border-b border-white/[0.06]">
                <tr>
                  <th className="w-10 px-4 py-3" />
                  <th className="px-3 py-3 font-semibold">Arquivo</th>
                  <th className="px-3 py-3 font-semibold">Extensão</th>
                  <th className="px-3 py-3 font-semibold">Modificado</th>
                  <th className="px-4 py-3 font-semibold text-right">Tamanho</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {filteredLargeFiles.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                      {loading ? 'Buscando arquivos...' : `Nenhum arquivo maior ou igual a ${minLargeMb} MB encontrado.`}
                    </td>
                  </tr>
                ) : (
                  filteredLargeFiles.map((f) => (
                    <tr key={f.path} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-2.5">
                        <input
                          type="checkbox"
                          checked={selectedPaths.has(f.path)}
                          onChange={() => togglePath(f.path)}
                          aria-label={`Selecionar ${f.name}`}
                          className="rounded border-white/20 bg-[#0B0C14] accent-violet-600"
                        />
                      </td>
                      <td className="px-3 py-2.5 max-w-md">
                        <div className="font-medium text-white truncate">{f.name}</div>
                        <div className="text-[11px] font-mono text-slate-500 truncate">{f.path}</div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-slate-400">{f.extension || '—'}</td>
                      <td className="px-3 py-2.5 font-mono text-slate-400 whitespace-nowrap">
                        {f.modifiedAt ? formatTimestamp(f.modifiedAt) : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-violet-300 whitespace-nowrap">
                        {formatBytes(f.sizeBytes)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'old' && (
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] overflow-hidden">
          <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#161929] text-slate-400 border-b border-white/[0.06]">
                <tr>
                  <th className="w-10 px-4 py-3" />
                  <th className="px-3 py-3 font-semibold">Arquivo Antigo (&ge; {minAgeDays} dias)</th>
                  <th className="px-3 py-3 font-semibold">Modificado</th>
                  <th className="px-4 py-3 font-semibold text-right">Tamanho</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {(analysis?.oldFiles || []).length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-slate-400">
                      {loading
                        ? 'Buscando arquivos antigos...'
                        : `Nenhum arquivo com mais de ${minAgeDays} dias encontrado acima de 128 KB.`}
                    </td>
                  </tr>
                ) : (
                  (analysis?.oldFiles || []).map((f) => (
                    <tr key={f.path} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-2.5">
                        <input
                          type="checkbox"
                          checked={selectedPaths.has(f.path)}
                          onChange={() => togglePath(f.path)}
                          aria-label={`Selecionar ${f.name}`}
                          className="rounded border-white/20 bg-[#0B0C14] accent-violet-600"
                        />
                      </td>
                      <td className="px-3 py-2.5 max-w-md">
                        <div className="font-medium text-white truncate">{f.name}</div>
                        <div className="text-[11px] font-mono text-slate-500 truncate">{f.path}</div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-amber-300 whitespace-nowrap">
                        {f.modifiedAt ? formatTimestamp(f.modifiedAt) : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-violet-300 whitespace-nowrap">
                        {formatBytes(f.sizeBytes)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'duplicates' && (
        <div className="space-y-3">
          {analysis?.duplicatesTruncated && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200">
              Verificação por hash ({hashLabel}) limitada aos primeiros 40 grupos candidatos para evitar travamento em dispositivos com milhares de arquivos.
            </div>
          )}
          {(analysis?.duplicateGroups || []).length === 0 ? (
            <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-8 text-center text-xs text-slate-400">
              {loading ? `Verificando assinaturas ${hashLabel}...` : 'Nenhum grupo de arquivos duplicados encontrado.'}
            </div>
          ) : (
            analysis?.duplicateGroups.map((group) => (
              <div
                key={group.signature}
                className="rounded-2xl border border-white/[0.07] bg-[#121420] p-4 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-semibold text-white">{group.files.length} cópias idênticas</span>
                    <span className="text-slate-500 font-mono ml-2">
                      {hashLabel}: {group.signature}
                    </span>
                  </div>
                  <span className="font-mono tabular-nums text-amber-400">
                    Desperdício recuperável: {formatBytes(group.totalWastedBytes)}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {group.files.map((file, idx) => (
                    <label
                      key={file.path}
                      className="flex items-center justify-between gap-3 rounded-xl bg-[#0B0C14] px-3 py-2 text-xs cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={selectedPaths.has(file.path)}
                          onChange={() => togglePath(file.path)}
                          className="rounded border-white/20 bg-[#0B0C14] accent-violet-600"
                        />
                        <span className="font-mono text-slate-200 truncate">{file.path}</span>
                      </span>
                      <span className="text-[11px] text-slate-500 shrink-0">
                        {idx === 0 ? 'Original sugerido' : 'Cópia'} · {formatBytes(group.sizeBytes)}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'folders' && (
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-4 space-y-2.5">
          {(analysis?.directories || []).length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">
              {loading ? 'Calculando tamanho de pastas...' : 'Nenhuma subpasta listada neste diretório.'}
            </div>
          ) : (
            analysis?.directories.map((dir) => {
              const maxSize = analysis?.directories[0]?.sizeBytes || 1;
              const pct = Math.max(2, Math.round((dir.sizeBytes / maxSize) * 100));
              return (
                <div key={dir.path} className="space-y-1.5 rounded-xl bg-[#0B0C14] px-3 py-2.5">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="font-mono text-slate-200 flex items-center gap-2 min-w-0 truncate">
                      <HardDrive className="h-3.5 w-3.5 text-violet-400 shrink-0" />
                      <span className="truncate">{dir.path}</span>
                    </span>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-mono tabular-nums text-slate-300">{formatBytes(dir.sizeBytes)}</span>
                      {dir.path !== scanPath && (
                        <button
                          type="button"
                          onClick={() => void runAnalysis(dir.path)}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#181B2A] px-2.5 py-1 text-[11px] text-sky-300 hover:bg-[#22263A]"
                        >
                          <FolderSearch className="h-3 w-3" />
                          Analisar Pasta
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[#141726] overflow-hidden">
                    <div className="h-full bg-violet-500 rounded-full" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {analysis && analysis.limitations.length > 0 && (
        <div className="rounded-xl border border-white/[0.06] bg-[#121420] px-4 py-3 text-[11px] text-slate-400 space-y-1">
          {analysis.limitations.map((l) => (
            <div key={l}>· {l}</div>
          ))}
        </div>
      )}

      <ConfirmBatchModal
        open={confirmOpen}
        title="Confirmar exclusão permanente de arquivos"
        description="Os arquivos selecionados no armazenamento do Android serão excluídos permanentemente."
        deviceSerial={serial}
        userId={userId}
        targets={Array.from(selectedPaths)}
        destructive
        confirmLabel="Excluir Arquivos"
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void handleDeleteSelected()}
      />
    </div>
  );
};
