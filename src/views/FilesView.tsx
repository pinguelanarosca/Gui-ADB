import {
  ArrowUp,
  Copy,
  Download,
  Edit3,
  Eye,
  File,
  Folder,
  FolderPlus,
  HardDrive,
  Hash,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { ConfirmBatchModal } from '../components/ConfirmBatchModal';
import { AndroidFileEntry, OperationJob, StorageVolumeInfo } from '../types/adb';
import { formatBytes } from '../utils/formatters';

interface FilesViewProps {
  serial: string | null;
  userId: number;
  lastCompletedJob?: OperationJob | null;
  onJobEnqueued: () => void;
}

export const FilesView: React.FC<FilesViewProps> = ({
  serial,
  userId,
  lastCompletedJob,
  onJobEnqueued,
}) => {
  const [currentPath, setCurrentPath] = useState('/sdcard');
  const [entries, setEntries] = useState<AndroidFileEntry[]>([]);
  const [volumes, setVolumes] = useState<StorageVolumeInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transferMsg, setTransferMsg] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [showMkdir, setShowMkdir] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [pathAction, setPathAction] = useState<{
    mode: 'rename' | 'copy';
    source: AndroidFileEntry;
    destPath: string;
  } | null>(null);
  const [checksumModal, setChecksumModal] = useState<{
    path: string;
    md5: string | null;
    sha256: string | null;
    loading: boolean;
  } | null>(null);
  const [previewModal, setPreviewModal] = useState<{
    path: string;
    content: string;
    truncated: boolean;
    loading: boolean;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastReloadJobRef = useRef<string | null>(null);

  const loadDir = async (dirPath: string) => {
    if (!serial) return;
    setLoading(true);
    setError(null);
    setSelected(new Set());
    try {
      const res = await api.listFiles(serial, dirPath);
      setCurrentPath(res.path);
      setEntries(res.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao listar diretório.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!serial) return;
    void loadDir('/sdcard');
    api
      .getStorageVolumes(serial)
      .then((res) => setVolumes(res.volumes))
      .catch(() => setVolumes([]));
  }, [serial]);

  useEffect(() => {
    if (!serial || !lastCompletedJob || lastCompletedJob.deviceSerial !== serial) return;
    if (lastCompletedJob.id === lastReloadJobRef.current) return;
    if (lastCompletedJob.type === 'file_delete') {
      lastReloadJobRef.current = lastCompletedJob.id;
      void loadDir(currentPath);
    }
  }, [lastCompletedJob, serial, currentPath]);

  const navigateUp = () => {
    if (currentPath === '/' || currentPath === '/sdcard') return;
    const idx = currentPath.lastIndexOf('/');
    const parent = idx <= 0 ? '/' : currentPath.slice(0, idx);
    void loadDir(parent);
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0 || !serial) return;
    setUploading(true);
    setTransferMsg(null);
    setError(null);
    try {
      for (const file of Array.from(files)) {
        const res = await api.uploadFileToAndroid(serial, file, currentPath);
        setTransferMsg(`Enviado: ${res.target}`);
      }
      await loadDir(currentPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro no envio do arquivo.');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serial || !newFolderName.trim()) return;
    const clean = newFolderName.trim().replace(/[/\\]/g, '');
    const target = `${currentPath === '/' ? '' : currentPath}/${clean}`;
    try {
      await api.mkdirAndroid(serial, target);
      setNewFolderName('');
      setShowMkdir(false);
      await loadDir(currentPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao criar pasta.');
    }
  };

  const handleSubmitPathAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serial || !pathAction || !pathAction.destPath.trim()) return;
    setError(null);
    setTransferMsg(null);
    try {
      if (pathAction.mode === 'rename') {
        await api.renameAndroid(serial, pathAction.source.path, pathAction.destPath.trim());
        setTransferMsg(`Movido/renomeado para: ${pathAction.destPath.trim()}`);
      } else {
        await api.copyAndroid(serial, pathAction.source.path, pathAction.destPath.trim());
        setTransferMsg(`Copiado para: ${pathAction.destPath.trim()}`);
      }
      setPathAction(null);
      await loadDir(currentPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha na operação com arquivo.');
    }
  };

  const handleShowChecksum = async (entry: AndroidFileEntry) => {
    if (!serial) return;
    setChecksumModal({ path: entry.path, md5: null, sha256: null, loading: true });
    try {
      const res = await api.getFileChecksum(serial, entry.path);
      setChecksumModal({ path: res.path, md5: res.md5, sha256: res.sha256, loading: false });
    } catch (err) {
      setChecksumModal(null);
      setError(err instanceof Error ? err.message : 'Falha ao calcular hash.');
    }
  };

  const handlePreview = async (entry: AndroidFileEntry) => {
    if (!serial) return;
    setPreviewModal({ path: entry.path, content: '', truncated: false, loading: true });
    try {
      const res = await api.previewTextFile(serial, entry.path);
      setPreviewModal({ path: res.path, content: res.content, truncated: res.truncated, loading: false });
    } catch (err) {
      setPreviewModal(null);
      setError(err instanceof Error ? err.message : 'Falha ao pré-visualizar arquivo.');
    }
  };

  const handleDeleteSelected = async () => {
    if (!serial || selected.size === 0) return;
    await api.enqueueOperation({
      title: `Excluir arquivos/pastas (${selected.size})`,
      type: 'file_delete',
      deviceSerial: serial,
      userId,
      destructive: true,
      items: Array.from(selected).map((p) => ({ target: p })),
    });
    setConfirmDelete(false);
    setSelected(new Set());
    onJobEnqueued();
  };

  if (!serial) {
    return (
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-8 text-center text-sm text-slate-400">
        Conecte um dispositivo Android para explorar e transferir arquivos entre PC e smartphone.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Path & Transfer Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#121420] p-4">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
          <button
            type="button"
            onClick={navigateUp}
            aria-label="Subir diretório"
            className="rounded-xl border border-white/10 bg-[#181B2A] p-2 text-slate-200 hover:bg-[#22263A]"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
          <input
            type="text"
            aria-label="Caminho atual no Android"
            value={currentPath}
            onChange={(e) => setCurrentPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void loadDir(currentPath);
            }}
            className="flex-1 max-w-md rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-1">
            {volumes.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => void loadDir(v.path)}
                title={v.path}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                  currentPath === v.path ? 'bg-sky-600 text-white' : 'bg-[#0B0C14] text-sky-300 hover:text-white'
                }`}
              >
                <HardDrive className="h-3 w-3" />
                {v.label}
              </button>
            ))}
            {['/sdcard/Download', '/sdcard/DCIM', '/sdcard/Documents'].map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => void loadDir(p)}
                className={`rounded-lg px-2.5 py-1.5 text-[11px] font-mono transition-colors ${
                  currentPath === p ? 'bg-violet-600 text-white' : 'bg-[#0B0C14] text-slate-400 hover:text-white'
                }`}
              >
                {p.replace('/sdcard', '')}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleUpload}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            {uploading ? 'Enviando...' : 'Enviar do PC'}
          </button>
          <button
            type="button"
            onClick={() => setShowMkdir(!showMkdir)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            Nova Pasta
          </button>
          <button
            type="button"
            onClick={() => void loadDir(currentPath)}
            aria-label="Atualizar pasta"
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {showMkdir && (
        <form
          onSubmit={handleCreateFolder}
          className="flex items-center gap-2 rounded-2xl border border-white/[0.07] bg-[#121420] p-3"
        >
          <input
            type="text"
            required
            placeholder="Nome da nova pasta..."
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            className="flex-1 max-w-xs rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-1.5 text-xs text-white focus:border-violet-500 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-xl bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-500"
          >
            Criar
          </button>
        </form>
      )}

      {pathAction && (
        <form
          onSubmit={handleSubmitPathAction}
          className="flex flex-wrap items-center gap-2 rounded-2xl border border-violet-500/30 bg-[#141728] p-3 text-xs"
        >
          <span className="font-semibold text-violet-300">
            {pathAction.mode === 'rename' ? 'Renomear / Mover:' : 'Copiar:'}
          </span>
          <span className="font-mono text-slate-400 truncate max-w-xs">{pathAction.source.path}</span>
          <input
            type="text"
            required
            value={pathAction.destPath}
            onChange={(e) => setPathAction({ ...pathAction, destPath: e.target.value })}
            className="flex-1 min-w-[220px] rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-1.5 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-xl bg-violet-600 px-3.5 py-1.5 font-semibold text-white hover:bg-violet-500"
          >
            Confirmar
          </button>
          <button
            type="button"
            onClick={() => setPathAction(null)}
            className="rounded-xl border border-white/10 bg-[#181B2A] px-3 py-1.5 text-slate-300"
          >
            Cancelar
          </button>
        </form>
      )}

      {transferMsg && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-300">
          {transferMsg}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {selected.size > 0 && (
        <div className="flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-950/25 px-4 py-2.5 text-xs">
          <span className="text-rose-200 font-medium">{selected.size} item(ns) selecionado(s)</span>
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 font-semibold text-white hover:bg-rose-500"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Excluir Selecionados
          </button>
        </div>
      )}

      {/* File Table */}
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] overflow-hidden">
        <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[#161929] text-slate-400 border-b border-white/[0.06]">
              <tr>
                <th className="w-10 px-4 py-3" />
                <th className="px-3 py-3 font-semibold">Nome</th>
                <th className="px-3 py-3 font-semibold">Permissões</th>
                <th className="px-3 py-3 font-semibold">Modificado</th>
                <th className="px-3 py-3 font-semibold text-right">Tamanho</th>
                <th className="px-4 py-3 font-semibold text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                    {loading ? 'Lendo diretório...' : 'Pasta vazia ou sem permissão de listagem.'}
                  </td>
                </tr>
              ) : (
                entries.map((entry) => (
                  <tr key={entry.path} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-2.5">
                      <input
                        type="checkbox"
                        checked={selected.has(entry.path)}
                        onChange={() => {
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (next.has(entry.path)) next.delete(entry.path);
                            else next.add(entry.path);
                            return next;
                          });
                        }}
                        aria-label={`Selecionar ${entry.name}`}
                        className="rounded border-white/20 bg-[#0B0C14] accent-violet-600"
                      />
                    </td>
                    <td className="px-3 py-2.5">
                      {entry.type === 'dir' ? (
                        <button
                          type="button"
                          onClick={() => void loadDir(entry.path)}
                          className="inline-flex items-center gap-2 font-medium text-sky-300 hover:text-sky-200"
                        >
                          <Folder className="h-4 w-4 text-sky-400 shrink-0" />
                          <span>{entry.name}</span>
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-2 text-slate-200">
                          <File className="h-4 w-4 text-slate-500 shrink-0" />
                          <span>{entry.name}</span>
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-slate-500">{entry.permissions}</td>
                    <td className="px-3 py-2.5 font-mono text-slate-400 whitespace-nowrap">{entry.modifiedAt}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                      {entry.type === 'dir' ? '—' : formatBytes(entry.sizeBytes)}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          title="Renomear ou mover"
                          onClick={() =>
                            setPathAction({ mode: 'rename', source: entry, destPath: entry.path })
                          }
                          className="rounded-lg border border-white/10 bg-[#181B2A] p-1.5 text-slate-300 hover:bg-[#22263A]"
                        >
                          <Edit3 className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          title="Copiar"
                          onClick={() =>
                            setPathAction({
                              mode: 'copy',
                              source: entry,
                              destPath: `${entry.path}.copia`,
                            })
                          }
                          className="rounded-lg border border-white/10 bg-[#181B2A] p-1.5 text-slate-300 hover:bg-[#22263A]"
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                        {entry.type === 'file' && (
                          <>
                            <button
                              type="button"
                              title="Pré-visualizar texto"
                              onClick={() => void handlePreview(entry)}
                              className="rounded-lg border border-white/10 bg-[#181B2A] p-1.5 text-sky-300 hover:bg-[#22263A]"
                            >
                              <Eye className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              title="Calcular hash MD5 / SHA-256"
                              onClick={() => void handleShowChecksum(entry)}
                              className="rounded-lg border border-white/10 bg-[#181B2A] p-1.5 text-violet-300 hover:bg-[#22263A]"
                            >
                              <Hash className="h-3 w-3" />
                            </button>
                            <a
                              href={api.getDownloadFileUrl(serial, entry.path)}
                              download={entry.name}
                              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#181B2A] px-2.5 py-1 text-[11px] text-slate-200 hover:bg-[#22263A]"
                            >
                              <Download className="h-3 w-3 text-emerald-400" />
                              Baixar
                            </a>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Checksum Modal */}
      {checksumModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#121420] p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <div className="font-bold text-white text-sm">Checksums do Arquivo</div>
              <button
                type="button"
                onClick={() => setChecksumModal(null)}
                className="rounded-lg p-1 text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="font-mono text-slate-400 truncate">{checksumModal.path}</div>
            {checksumModal.loading ? (
              <div className="py-4 text-center text-slate-400">Calculando MD5 e SHA-256 no aparelho...</div>
            ) : (
              <div className="space-y-2 rounded-xl bg-[#0B0C14] p-3 font-mono">
                <div>
                  <span className="text-slate-500">MD5:</span>{' '}
                  <span className="text-emerald-300 break-all">{checksumModal.md5 || 'Indisponível no dispositivo'}</span>
                </div>
                <div>
                  <span className="text-slate-500">SHA-256:</span>{' '}
                  <span className="text-sky-300 break-all">{checksumModal.sha256 || 'Indisponível no dispositivo'}</span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Text Preview Modal */}
      {previewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-white/10 bg-[#121420] p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <div className="font-bold text-white text-sm truncate pr-4">
                Pré-visualização: <span className="font-mono text-violet-300">{previewModal.path}</span>
              </div>
              <button
                type="button"
                onClick={() => setPreviewModal(null)}
                className="rounded-lg p-1 text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {previewModal.loading ? (
              <div className="py-8 text-center text-slate-400">Lendo conteúdo textual...</div>
            ) : (
              <>
                <pre className="max-h-[420px] overflow-auto rounded-xl bg-[#090A10] border border-white/[0.06] p-3 font-mono text-[11px] text-slate-200 whitespace-pre-wrap">
                  {previewModal.content || '(arquivo vazio)'}
                </pre>
                {previewModal.truncated && (
                  <div className="text-[11px] text-amber-300">
                    Exibição limitada aos primeiros 64 KB do arquivo.
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      <ConfirmBatchModal
        open={confirmDelete}
        title="Excluir arquivos no dispositivo"
        description="Os arquivos ou pastas selecionados serão removidos permanentemente do armazenamento do Android."
        deviceSerial={serial}
        userId={userId}
        targets={Array.from(selected)}
        destructive
        confirmLabel="Excluir"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void handleDeleteSelected()}
      />
    </div>
  );
};

