import {
  ArrowUp,
  Download,
  File,
  Folder,
  FolderPlus,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { ConfirmBatchModal } from '../components/ConfirmBatchModal';
import { AndroidFileEntry } from '../types/adb';
import { formatBytes } from '../utils/formatters';

interface FilesViewProps {
  serial: string | null;
  userId: number;
  onJobEnqueued: () => void;
}

export const FilesView: React.FC<FilesViewProps> = ({ serial, userId, onJobEnqueued }) => {
  const [currentPath, setCurrentPath] = useState('/sdcard');
  const [entries, setEntries] = useState<AndroidFileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transferMsg, setTransferMsg] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [showMkdir, setShowMkdir] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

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
    void loadDir('/sdcard');
  }, [serial]);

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
    setTimeout(() => void loadDir(currentPath), 1200);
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
          <div className="flex items-center gap-1">
            {['/sdcard', '/sdcard/Download', '/sdcard/DCIM', '/sdcard/Documents'].map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => void loadDir(p)}
                className={`rounded-lg px-2.5 py-1.5 text-[11px] font-mono transition-colors ${
                  currentPath === p ? 'bg-violet-600 text-white' : 'bg-[#0B0C14] text-slate-400 hover:text-white'
                }`}
              >
                {p.replace('/sdcard', '') || '/sdcard'}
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
                <th className="px-4 py-3 font-semibold text-right">Transferência</th>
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
                      {entry.type === 'file' && (
                        <a
                          href={api.getDownloadFileUrl(serial, entry.path)}
                          download={entry.name}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#181B2A] px-2.5 py-1 text-[11px] text-slate-200 hover:bg-[#22263A]"
                        >
                          <Download className="h-3 w-3 text-emerald-400" />
                          Baixar
                        </a>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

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
