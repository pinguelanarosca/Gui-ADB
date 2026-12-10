import {
  ArrowDownUp,
  ArrowUp,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  Eye,
  File,
  Folder,
  FolderPlus,
  HardDrive,
  Hash,
  LayoutGrid,
  List,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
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

interface QueuedTransfer {
  id: string;
  fileName: string;
  targetDir: string;
  sizeBytes: number;
  status: 'pending' | 'uploading' | 'done' | 'skipped' | 'error' | 'cancelled';
  message?: string;
}

export const FilesView: React.FC<FilesViewProps> = ({
  serial,
  userId,
  lastCompletedJob,
  onJobEnqueued,
}) => {
  const defaultRoot = userId > 0 ? `/storage/emulated/${userId}` : '/sdcard';
  const [currentPath, setCurrentPath] = useState(defaultRoot);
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

  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'dir' | 'file'>('all');
  const [sortBy, setSortBy] = useState<'name' | 'size' | 'modified'>('name');
  const [sortAsc, setSortAsc] = useState(true);
  const [dragActive, setDragActive] = useState(false);

  const [transferQueue, setTransferQueue] = useState<QueuedTransfer[]>([]);
  const cancelQueueRef = useRef(false);
  const [collisionPrompt, setCollisionPrompt] = useState<{
    items: Array<{ file: File; destDir: string }>;
    existingTargets: string[];
  } | null>(null);

  const [pathAction, setPathAction] = useState<{
    mode: 'rename' | 'copy';
    source: AndroidFileEntry;
    destPath: string;
    overwrite: boolean;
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
  const folderInputRef = useRef<HTMLInputElement>(null);
  const lastReloadJobRef = useRef<string | null>(null);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, []);

  const loadDir = async (dirPath: string) => {
    if (!serial) return;
    setLoading(true);
    setError(null);
    setSelected(new Set());
    try {
      const res = await api.listFiles(serial, dirPath, userId);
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
    const root = userId > 0 ? `/storage/emulated/${userId}` : '/sdcard';
    void loadDir(root);
    api
      .getStorageVolumes(serial)
      .then((res) => setVolumes(res.volumes))
      .catch(() => setVolumes([]));
  }, [serial, userId]);

  useEffect(() => {
    if (!serial || !lastCompletedJob || lastCompletedJob.deviceSerial !== serial) return;
    if (lastCompletedJob.id === lastReloadJobRef.current) return;
    if (lastCompletedJob.type === 'file_delete') {
      lastReloadJobRef.current = lastCompletedJob.id;
      void loadDir(currentPath);
    }
  }, [lastCompletedJob, serial, currentPath]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = entries.filter((entry) => {
      if (q && !entry.name.toLowerCase().includes(q)) return false;
      if (typeFilter === 'dir' && entry.type !== 'dir') return false;
      if (typeFilter === 'file' && entry.type !== 'file') return false;
      return true;
    });

    list.sort((a, b) => {
      if (a.type === 'dir' && b.type !== 'dir') return -1;
      if (a.type !== 'dir' && b.type === 'dir') return 1;
      let cmp = 0;
      if (sortBy === 'name') cmp = a.name.localeCompare(b.name);
      else if (sortBy === 'size') cmp = a.sizeBytes - b.sizeBytes;
      else cmp = a.modifiedAt.localeCompare(b.modifiedAt);
      return sortAsc ? cmp : -cmp;
    });
    return list;
  }, [entries, searchQuery, typeFilter, sortBy, sortAsc]);

  const navigateUp = () => {
    if (currentPath === '/' || currentPath === '/sdcard' || currentPath === `/storage/emulated/${userId}`) return;
    const idx = currentPath.lastIndexOf('/');
    const parent = idx <= 0 ? '/' : currentPath.slice(0, idx);
    void loadDir(parent);
  };

  const executeUploadQueue = async (
    items: Array<{ file: File; destDir: string }>,
    collisionPolicy: 'overwrite' | 'skip',
    existingSet: Set<string>,
  ) => {
    if (!serial || items.length === 0) return;
    cancelQueueRef.current = false;
    setUploading(true);
    setError(null);

    const queueState: QueuedTransfer[] = items.map((item, idx) => ({
      id: `tx-${Date.now()}-${idx}`,
      fileName: item.file.name,
      targetDir: item.destDir,
      sizeBytes: item.file.size,
      status: 'pending',
    }));
    setTransferQueue(queueState);

    const ensuredDirs = new Set<string>([currentPath]);

    for (let i = 0; i < items.length; i++) {
      if (cancelQueueRef.current) {
        setTransferQueue((prev) =>
          prev.map((q, idx) => (idx >= i && q.status === 'pending' ? { ...q, status: 'cancelled' } : q)),
        );
        break;
      }

      const item = items[i];
      const remoteTarget = `${item.destDir.replace(/\/+$/, '')}/${item.file.name}`;
      if (existingSet.has(remoteTarget) && collisionPolicy === 'skip') {
        setTransferQueue((prev) =>
          prev.map((q, idx) => (idx === i ? { ...q, status: 'skipped', message: 'Pulado (já existe)' } : q)),
        );
        continue;
      }

      setTransferQueue((prev) => prev.map((q, idx) => (idx === i ? { ...q, status: 'uploading' } : q)));
      try {
        if (!ensuredDirs.has(item.destDir)) {
          await api.mkdirAndroid(serial, item.destDir, userId);
          ensuredDirs.add(item.destDir);
        }
        const res = await api.uploadFileToAndroid(
          serial,
          item.file,
          item.destDir,
          collisionPolicy === 'overwrite',
          userId,
        );
        setTransferQueue((prev) =>
          prev.map((q, idx) => (idx === i ? { ...q, status: 'done', message: res.target } : q)),
        );
        setTransferMsg(`Enviado: ${res.target}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Erro no envio';
        setTransferQueue((prev) =>
          prev.map((q, idx) => (idx === i ? { ...q, status: 'error', message: msg } : q)),
        );
      }
    }

    setUploading(false);
    await loadDir(currentPath);
  };

  const prepareUploadFiles = async (files: File[]) => {
    if (!serial || files.length === 0) return;
    setError(null);
    setTransferMsg(null);

    const items = files.map((file) => {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
      const relDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      const cleanRelDir = relDir
        .split('/')
        .map((s) => s.replace(/[^a-zA-Z0-9._ -]/g, '_'))
        .filter((s) => s && s !== '.' && s !== '..')
        .join('/');
      const destDir = cleanRelDir ? `${currentPath.replace(/\/+$/, '')}/${cleanRelDir}` : currentPath;
      return { file, destDir };
    });

    const checks = await Promise.all(
      items.slice(0, 30).map(async (it) => {
        const target = `${it.destDir.replace(/\/+$/, '')}/${it.file.name}`;
        try {
          const r = await api.existsAndroidPath(serial, target, userId);
          return r.exists ? target : null;
        } catch {
          return null;
        }
      }),
    );
    const existingTargets = checks.filter((x): x is string => Boolean(x));
    if (existingTargets.length > 0) {
      setCollisionPrompt({ items, existingTargets });
      return;
    }

    await executeUploadQueue(items, 'overwrite', new Set());
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    await prepareUploadFiles(files);
  };

  const handleDropFiles = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files || []);
    await prepareUploadFiles(files);
  };

  const handleDownloadSelected = () => {
    if (!serial || selected.size === 0) return;
    const selectedFiles = entries.filter((e) => selected.has(e.path) && e.type === 'file');
    selectedFiles.forEach((entry, idx) => {
      setTimeout(() => {
        const a = document.createElement('a');
        a.href = api.getDownloadFileUrl(serial, entry.path, userId);
        a.download = entry.name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }, idx * 250);
    });
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serial || !newFolderName.trim()) return;
    const clean = newFolderName.trim().replace(/[/\\]/g, '');
    const target = `${currentPath === '/' ? '' : currentPath}/${clean}`;
    try {
      await api.mkdirAndroid(serial, target, userId);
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
        await api.renameAndroid(serial, pathAction.source.path, pathAction.destPath.trim(), {
          overwrite: pathAction.overwrite,
          userId,
        });
        setTransferMsg(`Movido/renomeado para: ${pathAction.destPath.trim()}`);
      } else {
        await api.copyAndroid(serial, pathAction.source.path, pathAction.destPath.trim(), {
          overwrite: pathAction.overwrite,
          userId,
        });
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
      const res = await api.getFileChecksum(serial, entry.path, userId);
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
      const res = await api.previewTextFile(serial, entry.path, userId);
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
    <div
      className="space-y-4"
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={(e) => void handleDropFiles(e)}
    >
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
            {['/Download', '/DCIM', '/Documents'].map((suffix) => {
              const p = `${defaultRoot}${suffix}`;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => void loadDir(p)}
                  className={`rounded-lg px-2.5 py-1.5 text-[11px] font-mono transition-colors ${
                    currentPath === p ? 'bg-violet-600 text-white' : 'bg-[#0B0C14] text-slate-400 hover:text-white'
                  }`}
                >
                  {suffix}
                </button>
              );
            })}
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
          <input
            ref={folderInputRef}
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
            {uploading ? 'Enviando...' : 'Enviar Arquivos'}
          </button>
          <button
            type="button"
            disabled={uploading}
            onClick={() => folderInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A] disabled:opacity-50"
          >
            <Folder className="h-3.5 w-3.5 text-sky-400" />
            Enviar Pasta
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

      {/* Filter, Sort & View Mode Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#121420] px-4 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
          <div className="relative flex-1 max-w-xs">
            <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              placeholder="Buscar nesta pasta..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-[#0B0C14] pl-8 pr-3 py-1.5 text-xs text-white focus:border-violet-500 focus:outline-none"
            />
          </div>
          <select
            aria-label="Filtrar por tipo"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'all' | 'dir' | 'file')}
            className="rounded-lg border border-white/10 bg-[#0B0C14] px-2.5 py-1.5 text-xs text-white"
          >
            <option value="all">Todos ({entries.length})</option>
            <option value="dir">Pastas</option>
            <option value="file">Arquivos</option>
          </select>
          <button
            type="button"
            onClick={() => setSortAsc((p) => !p)}
            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0B0C14] px-2.5 py-1.5 text-slate-300 hover:text-white"
          >
            <ArrowDownUp className="h-3 w-3" />
            {sortAsc ? 'Crescente' : 'Decrescente'}
          </button>
          <select
            aria-label="Ordenar arquivos por"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'name' | 'size' | 'modified')}
            className="rounded-lg border border-white/10 bg-[#0B0C14] px-2.5 py-1.5 text-xs text-white"
          >
            <option value="name">Nome</option>
            <option value="size">Tamanho</option>
            <option value="modified">Modificado</option>
          </select>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[#0B0C14] p-0.5">
          <button
            type="button"
            onClick={() => setViewMode('list')}
            aria-label="Visualização em lista"
            className={`rounded-md p-1.5 ${viewMode === 'list' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'}`}
          >
            <List className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            aria-label="Visualização em grade"
            className={`rounded-md p-1.5 ${viewMode === 'grid' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'}`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {dragActive && (
        <div className="rounded-2xl border-2 border-dashed border-violet-500 bg-violet-600/10 p-6 text-center text-xs font-semibold text-violet-200">
          Solte os arquivos aqui para enviar para <span className="font-mono">{currentPath}</span> (Perfil ID {userId})
        </div>
      )}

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
          <label className="flex items-center gap-1.5 text-slate-300">
            <input
              type="checkbox"
              checked={pathAction.overwrite}
              onChange={(e) => setPathAction({ ...pathAction, overwrite: e.target.checked })}
              className="rounded border-white/20 accent-violet-600"
            />
            Sobrescrever se existir
          </label>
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

      {/* Local Transfer Queue */}
      {transferQueue.length > 0 && (
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-3.5 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-white">
              Fila Local de Transferência ({transferQueue.filter((q) => q.status === 'done').length}/{transferQueue.length})
            </span>
            <div className="flex items-center gap-2">
              {uploading && (
                <button
                  type="button"
                  onClick={() => {
                    cancelQueueRef.current = true;
                  }}
                  className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-300"
                >
                  Cancelar Restantes
                </button>
              )}
              {!uploading && (
                <button
                  type="button"
                  onClick={() => setTransferQueue([])}
                  className="text-[11px] text-slate-400 hover:text-white"
                >
                  Limpar fila
                </button>
              )}
            </div>
          </div>
          <div className="max-h-32 overflow-y-auto space-y-1 font-mono text-[11px]">
            {transferQueue.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-slate-200 truncate">
                  {item.status === 'done' && <CheckCircle2 className="h-3 w-3 text-emerald-400 shrink-0" />}
                  {item.status === 'error' && <XCircle className="h-3 w-3 text-rose-400 shrink-0" />}
                  <span className="truncate">{item.fileName}</span>
                </span>
                <span className="text-slate-400 shrink-0">
                  {item.status === 'uploading'
                    ? 'Enviando...'
                    : item.status === 'pending'
                      ? 'Aguardando'
                      : item.status === 'done'
                        ? 'Concluído'
                        : item.status === 'skipped'
                          ? 'Pulado'
                          : item.status === 'cancelled'
                            ? 'Cancelado'
                            : item.message || 'Erro'}
                </span>
              </div>
            ))}
          </div>
        </div>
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
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-950/25 px-4 py-2.5 text-xs">
          <span className="text-rose-200 font-medium">{selected.size} item(ns) selecionado(s)</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadSelected}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#181B2A] px-3 py-1.5 font-medium text-slate-200 hover:bg-[#22263A]"
            >
              <Download className="h-3.5 w-3.5 text-emerald-400" />
              Baixar Selecionados
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 font-semibold text-white hover:bg-rose-500"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Excluir Selecionados
            </button>
          </div>
        </div>
      )}

      {/* File List / Grid */}
      {viewMode === 'list' ? (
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
                {filteredEntries.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                      {loading ? 'Lendo diretório...' : 'Pasta vazia ou nenhum item corresponde ao filtro.'}
                    </td>
                  </tr>
                ) : (
                  filteredEntries.map((entry) => (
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
                              setPathAction({ mode: 'rename', source: entry, destPath: entry.path, overwrite: false })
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
                                overwrite: false,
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
                                href={api.getDownloadFileUrl(serial, entry.path, userId)}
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
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          {filteredEntries.map((entry) => (
            <div
              key={entry.path}
              className="rounded-2xl border border-white/[0.07] bg-[#121420] p-3.5 space-y-2 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                {entry.type === 'dir' ? (
                  <button
                    type="button"
                    onClick={() => void loadDir(entry.path)}
                    className="flex items-center gap-2 font-semibold text-sky-300 truncate text-left"
                  >
                    <Folder className="h-4 w-4 shrink-0" />
                    <span className="truncate">{entry.name}</span>
                  </button>
                ) : (
                  <span className="flex items-center gap-2 font-medium text-white truncate">
                    <File className="h-4 w-4 text-slate-400 shrink-0" />
                    <span className="truncate">{entry.name}</span>
                  </span>
                )}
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
                  className="rounded border-white/20 accent-violet-600 shrink-0"
                />
              </div>
              <div className="flex justify-between text-[11px] text-slate-400 font-mono">
                <span>{entry.type === 'dir' ? 'Pasta' : formatBytes(entry.sizeBytes)}</span>
                <span>{entry.modifiedAt}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Collision Confirmation Modal */}
      {collisionPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-amber-500/30 bg-[#121420] p-5 space-y-3 text-xs">
            <div className="font-bold text-white text-sm">Arquivos já existentes no destino</div>
            <p className="text-slate-300">
              {collisionPrompt.existingTargets.length} arquivo(s) já existe(m) no dispositivo. Como deseja proceder?
            </p>
            <div className="max-h-32 overflow-y-auto rounded-xl bg-[#0B0C14] p-2.5 font-mono text-[11px] text-amber-200 space-y-0.5">
              {collisionPrompt.existingTargets.map((t) => (
                <div key={t} className="truncate">{t}</div>
              ))}
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCollisionPrompt(null)}
                className="rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  const p = collisionPrompt;
                  setCollisionPrompt(null);
                  void executeUploadQueue(p.items, 'skip', new Set(p.existingTargets));
                }}
                className="rounded-xl border border-sky-500/30 bg-sky-600/20 px-3 py-2 font-semibold text-sky-200"
              >
                Pular Existentes
              </button>
              <button
                type="button"
                onClick={() => {
                  const p = collisionPrompt;
                  setCollisionPrompt(null);
                  void executeUploadQueue(p.items, 'overwrite', new Set(p.existingTargets));
                }}
                className="rounded-xl bg-amber-600 px-3 py-2 font-semibold text-white hover:bg-amber-500"
              >
                Sobrescrever Todos
              </button>
            </div>
          </div>
        </div>
      )}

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

