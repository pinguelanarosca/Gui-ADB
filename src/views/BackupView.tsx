import {
  AlertTriangle,
  Archive,
  ArrowRightLeft,
  CheckCircle2,
  Download,
  FolderArchive,
  Package,
  RefreshCw,
  RotateCcw,
  Settings2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { BackupArchiveInfo, DeviceCapabilities, ExportedApkEntry, OperationJob } from '../types/adb';
import { formatBytes, formatTimestamp } from '../utils/formatters';

interface BackupViewProps {
  serial: string | null;
  userId: number;
  capabilities?: DeviceCapabilities | null;
  lastCompletedJob?: OperationJob | null;
  onJobEnqueued: () => void;
}

const DEFAULT_SNAPSHOT_DIRS = [
  { path: '/sdcard/DCIM', label: 'Fotos e Câmera (DCIM)' },
  { path: '/sdcard/Download', label: 'Downloads' },
  { path: '/sdcard/Documents', label: 'Documentos' },
  { path: '/sdcard/Pictures', label: 'Imagens (Pictures)' },
];

export const BackupView: React.FC<BackupViewProps> = ({
  serial,
  userId,
  capabilities,
  lastCompletedJob,
  onJobEnqueued,
}) => {
  const [backups, setBackups] = useState<BackupArchiveInfo[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Snapshot directories
  const [selectedDirs, setSelectedDirs] = useState<Set<string>>(
    new Set(['/sdcard/DCIM', '/sdcard/Download', '/sdcard/Documents']),
  );
  // ADB Backup (.ab) options
  const [abLabel, setAbLabel] = useState('');
  const [abIncludeApk, setAbIncludeApk] = useState(false);
  const [abShared, setAbShared] = useState(false);

  // Settings JSON Diff Modal
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffIdA, setDiffIdA] = useState('');
  const [diffIdB, setDiffIdB] = useState('');
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffEntries, setDiffEntries] = useState<Array<{ ns: string; key: string; valA: string; valB: string }>>([]);

  // Exported APK Bundle Reinstall Modal
  const [reinstallModalOpen, setReinstallModalOpen] = useState(false);
  const [exportedList, setExportedList] = useState<ExportedApkEntry[]>([]);
  const [selectedExportPkgs, setSelectedExportPkgs] = useState<Set<string>>(new Set());

  const restoreFileRef = useRef<HTMLInputElement>(null);

  const loadBackups = async () => {
    setLoadingList(true);
    try {
      const res = await api.listBackups();
      setBackups(res.backups);
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Erro ao listar backups locais.' });
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    void loadBackups();
  }, []);

  useEffect(() => {
    if (lastCompletedJob && lastCompletedJob.type === 'app_export_apk') {
      void loadBackups();
    }
  }, [lastCompletedJob]);

  const toggleDir = (dir: string) => {
    setSelectedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });
  };

  const handleMediaSnapshot = async () => {
    if (!serial || selectedDirs.size === 0) return;
    setBusyAction('snapshot');
    setFeedback(null);
    try {
      const res = await api.createMediaSnapshot(serial, Array.from(selectedDirs));
      setFeedback({
        ok: res.ok,
        text: `Snapshot concluído em ${res.destDir}. Copiados: ${res.pulled.length}${res.failed.length > 0 ? ` · Indisponíveis/Falhos: ${res.failed.join(', ')}` : ''}`,
      });
      await loadBackups();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Falha no snapshot de mídia.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleApkBundle = async () => {
    if (!serial) return;
    setBusyAction('apk');
    setFeedback(null);
    try {
      const res = await api.createApkBundle(serial, undefined, userId);
      onJobEnqueued();
      setFeedback({
        ok: true,
        text: `Exportação de APKs enfileirada na fila assíncrona (${res.job.totalItems} app(s) de usuário).`,
      });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Falha ao iniciar bundle de APKs.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportSettings = async () => {
    if (!serial) return;
    setBusyAction('settings');
    setFeedback(null);
    try {
      const res = await api.exportSettingsBackup(serial);
      setFeedback({ ok: true, text: `Configurações system/secure/global exportadas para ${res.fileName}.` });
      await loadBackups();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Falha ao exportar configurações.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAdbBackup = async () => {
    if (!serial) return;
    setBusyAction('adb');
    setFeedback({
      ok: true,
      text: 'Aguardando confirmação na tela do smartphone ("Fazer backup dos meus dados")...',
    });
    try {
      const res = await api.createAdbBackup(serial, {
        includeApk: abIncludeApk,
        sharedStorage: abShared,
        allApps: true,
        label: abLabel.trim() || undefined,
      });
      setFeedback({
        ok: true,
        text: `Backup .ab gerado com sucesso (${formatBytes(res.sizeBytes)}) em ${res.filePath}.`,
      });
      setAbLabel('');
      await loadBackups();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Falha ao executar adb backup.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestoreAbUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !serial) return;
    setBusyAction('restore-ab');
    setFeedback({ ok: true, text: 'Aguardando confirmação de restauração na tela do smartphone...' });
    try {
      const res = await api.restoreAdbBackupUpload(serial, file);
      setFeedback({ ok: res.ok, text: res.output || 'Restauração .ab enviada ao dispositivo.' });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Falha ao restaurar .ab.' });
    } finally {
      setBusyAction(null);
      e.target.value = '';
    }
  };

  const handleRestoreItem = async (b: BackupArchiveInfo) => {
    if (!serial) return;
    setBusyAction(`restore-${b.id}`);
    setFeedback(null);
    try {
      if (b.kind === 'adb_ab') {
        setFeedback({ ok: true, text: 'Confirme a restauração na tela do dispositivo Android...' });
        const res = await api.restoreAdbBackupById(serial, b.id);
        setFeedback({ ok: res.ok, text: res.output || `Backup ${b.name} restaurado.` });
      } else if (b.kind === 'settings_json') {
        const res = await api.restoreSettingsBackup(serial, b.id);
        setFeedback({
          ok: res.ok,
          text: `Configurações restauradas: ${res.applied} chave(s) aplicada(s)${res.failed > 0 ? `, ${res.failed} bloqueada(s) por política do Android` : ''}.`,
        });
      }
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Erro ao restaurar backup.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteBackup = async (id: string) => {
    try {
      await api.deleteBackup(id);
      await loadBackups();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Falha ao excluir backup local.' });
    }
  };

  const settingsBackups = useMemo(
    () => backups.filter((b) => b.kind === 'settings_json'),
    [backups],
  );

  const runSettingsDiff = async (idA: string, idB: string) => {
    if (!idA || !idB) return;
    setDiffLoading(true);
    try {
      const [resA, resB] = await Promise.all([
        api.getSettingsBackupContent(idA),
        api.getSettingsBackupContent(idB),
      ]);
      const diffs: Array<{ ns: string; key: string; valA: string; valB: string }> = [];
      for (const ns of ['global', 'system', 'secure'] as const) {
        const mapA = resA.settings?.[ns] || {};
        const mapB = resB.settings?.[ns] || {};
        const keys = new Set([...Object.keys(mapA), ...Object.keys(mapB)]);
        for (const key of Array.from(keys).sort()) {
          const valA = mapA[key] ?? '(ausente)';
          const valB = mapB[key] ?? '(ausente)';
          if (valA !== valB) {
            diffs.push({ ns, key, valA, valB });
          }
        }
      }
      setDiffEntries(diffs);
    } finally {
      setDiffLoading(false);
    }
  };

  const openDiffModal = () => {
    if (settingsBackups.length < 2) return;
    const a = settingsBackups[0].id;
    const b = settingsBackups[1].id;
    setDiffIdA(a);
    setDiffIdB(b);
    setDiffOpen(true);
    void runSettingsDiff(a, b);
  };

  const openReinstallModal = async () => {
    setReinstallModalOpen(true);
    setSelectedExportPkgs(new Set());
    try {
      const res = await api.listExportedApks();
      setExportedList(res.exported);
    } catch {
      setExportedList([]);
    }
  };

  const handleConfirmReinstall = async () => {
    if (!serial || selectedExportPkgs.size === 0) return;
    try {
      const res = await api.reinstallExportedApks(serial, Array.from(selectedExportPkgs), userId, false);
      setReinstallModalOpen(false);
      setFeedback({
        ok: true,
        text: `Reinstalação de ${res.job.totalItems} pacote(s) exportado(s) adicionada à fila.`,
      });
      onJobEnqueued();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Erro ao reinstalar APKs.' });
    }
  };

  const backupTypeLabel = (k: BackupArchiveInfo['kind']) => {
    if (k === 'adb_ab') return 'Arquivo .ab (ADB)';
    if (k === 'settings_json') return 'Configurações (JSON)';
    if (k === 'apk_bundle') return 'Pacotes APK';
    return 'Snapshot de Mídia';
  };

  return (
    <div className="space-y-5">
      {!serial && (
        <div className="rounded-2xl border border-amber-500/25 bg-amber-950/20 p-4 text-xs text-amber-200">
          Nenhum dispositivo pronto selecionado. Você pode gerenciar ou excluir backups locais abaixo; conecte um smartphone para gerar novos backups ou restaurar.
        </div>
      )}

      {feedback && (
        <div
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
            feedback.ok
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          {feedback.ok ? <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" /> : <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />}
          <span>{feedback.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* 1. Media & Folders Snapshot */}
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <FolderArchive className="h-4 w-4 text-sky-400" />
            Snapshot de Pastas e Mídia (adb pull)
          </div>
          <p className="text-xs text-slate-400">
            Copia integralmente os diretórios de usuário selecionados em <span className="font-mono">/sdcard</span> para a pasta local de backups. Funciona em todas as versões do Android sem root.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            {DEFAULT_SNAPSHOT_DIRS.map((d) => (
              <label key={d.path} className="flex items-center gap-2 rounded-xl bg-[#0B0C14] p-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={selectedDirs.has(d.path)}
                  onChange={() => toggleDir(d.path)}
                  className="rounded border-white/20 accent-violet-600"
                />
                <div className="min-w-0">
                  <div className="text-slate-200 font-medium truncate">{d.label}</div>
                  <div className="font-mono text-[10px] text-slate-500">{d.path}</div>
                </div>
              </label>
            ))}
          </div>
          <button
            type="button"
            disabled={!serial || selectedDirs.size === 0 || busyAction !== null}
            onClick={() => void handleMediaSnapshot()}
            className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
          >
            <FolderArchive className="h-3.5 w-3.5" />
            {busyAction === 'snapshot' ? 'Copiando diretórios...' : 'Criar Snapshot de Mídia'}
          </button>
        </div>

        {/* 2. APK Bundle & Settings Snapshot */}
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Package className="h-4 w-4 text-violet-400" />
            Pacotes APK & Configurações do Android
          </div>
          <p className="text-xs text-slate-400">
            Exporte todos os APKs de terceiros instalados no perfil ID {userId} em lote ou gere um snapshot auditável das chaves <span className="font-mono">system/secure/global</span>.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <button
              type="button"
              disabled={!serial || busyAction !== null}
              onClick={() => void handleApkBundle()}
              className="flex flex-col items-start gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] p-3.5 text-left hover:bg-[#22263A] disabled:opacity-40"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Package className="h-4 w-4 text-violet-400" />
                {busyAction === 'apk' ? 'Enfileirando...' : 'Exportar Todos APKs de Usuário'}
              </div>
              <span className="text-[11px] text-slate-400">
                Copia APKs base e splits para a pasta local de exportação via fila assíncrona.
              </span>
            </button>

            <button
              type="button"
              disabled={!serial || busyAction !== null}
              onClick={() => void handleExportSettings()}
              className="flex flex-col items-start gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] p-3.5 text-left hover:bg-[#22263A] disabled:opacity-40"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Settings2 className="h-4 w-4 text-emerald-400" />
                {busyAction === 'settings' ? 'Exportando...' : 'Snapshot de Configurações (JSON)'}
              </div>
              <span className="text-[11px] text-slate-400">
                Salva configurações seguras para restauração rápida com proteção de chaves sensíveis.
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* 3. Classic ADB Backup (.ab) + Upload Restore */}
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <Archive className="h-4 w-4 text-amber-400" />
              Backup e Restauração ADB (.ab)
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Executa <span className="font-mono">adb backup</span> / <span className="font-mono">adb restore</span> exigindo confirmação física na tela do aparelho.
            </p>
          </div>
          <div>
            <input
              ref={restoreFileRef}
              type="file"
              accept=".ab"
              className="hidden"
              onChange={handleRestoreAbUpload}
            />
            <button
              type="button"
              disabled={!serial || busyAction !== null}
              onClick={() => restoreFileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A] disabled:opacity-40"
            >
              <Upload className="h-3.5 w-3.5 text-sky-400" />
              Restaurar Arquivo .ab do PC
            </button>
          </div>
        </div>

        {capabilities && !capabilities.supportsAdbBackup && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              <strong>Limitação do Android 12+ (SDK {capabilities.sdkLevel}):</strong> O Google descontinuou o backup de dados de aplicativos modernos via <span className="font-mono">adb backup</span> (apps com <span className="font-mono">targetSdk &ge; 31</span> retornam arquivo vazio por política de segurança sem root). Use o <strong>Snapshot de Mídia</strong>, <strong>Exportação de APKs</strong> e <strong>Snapshot de Configurações</strong> acima para garantia total de preservação.
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <input
            type="text"
            placeholder="Rótulo opcional (ex: antes-reset)"
            value={abLabel}
            onChange={(e) => setAbLabel(e.target.value)}
            className="w-64 rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 text-white focus:border-violet-500 focus:outline-none"
          />
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={abIncludeApk}
              onChange={(e) => setAbIncludeApk(e.target.checked)}
              className="rounded border-white/20 accent-violet-600"
            />
            Incluir APKs (-apk)
          </label>
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={abShared}
              onChange={(e) => setAbShared(e.target.checked)}
              className="rounded border-white/20 accent-violet-600"
            />
            Incluir armazenamento compartilhado (-shared)
          </label>
          <button
            type="button"
            disabled={!serial || busyAction !== null}
            onClick={() => void handleAdbBackup()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-40"
          >
            <Archive className="h-3.5 w-3.5" />
            {busyAction === 'adb' ? 'Aguardando confirmação no celular...' : 'Gerar Backup .ab'}
          </button>
        </div>
      </div>

      {/* 4. Local Backups List */}
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-white">
            Backups Locais Armazenados ({backups.length})
          </h3>
          <div className="flex items-center gap-2">
            {settingsBackups.length >= 2 && (
              <button
                type="button"
                onClick={openDiffModal}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-1.5 text-xs text-sky-300 hover:bg-[#22263A]"
              >
                <ArrowRightLeft className="h-3.5 w-3.5" />
                Comparar Snapshots JSON
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadBackups()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-1.5 text-xs text-slate-200 hover:bg-[#22263A]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
              Atualizar Lista
            </button>
          </div>
        </div>

        {backups.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            Nenhum backup local criado ainda na pasta de exportação.
          </div>
        ) : (
          <div className="divide-y divide-white/[0.05] text-xs">
            {backups.map((b) => (
              <div key={b.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="font-mono font-semibold text-white truncate">{b.name}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {backupTypeLabel(b.kind)} · {b.isDirectory ? 'Pasta local' : formatBytes(b.sizeBytes)} · {formatTimestamp(b.createdAt)}
                    {b.deviceSerial ? ` · Serial: ${b.deviceSerial}` : ''}
                  </div>
                  {(b.sha256 || b.notes) && (
                    <div className="text-[10px] font-mono text-slate-500 truncate mt-0.5" title={b.sha256}>
                      {b.sha256 ? `SHA-256: ${b.sha256.slice(0, 16)}…` : ''}
                      {b.sha256 && b.notes ? ' · ' : ''}
                      {b.notes || ''}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {b.kind === 'apk_bundle' && b.id === 'exported-apks-library' && (
                    <button
                      type="button"
                      disabled={!serial || busyAction !== null}
                      onClick={() => void openReinstallModal()}
                      className="inline-flex items-center gap-1 rounded-lg bg-violet-600/20 border border-violet-500/30 px-2.5 py-1.5 text-[11px] font-medium text-violet-300 hover:bg-violet-600/30 disabled:opacity-40"
                    >
                      <Upload className="h-3 w-3" />
                      Reinstalar APKs
                    </button>
                  )}
                  {(b.kind === 'adb_ab' || b.kind === 'settings_json') && (
                    <button
                      type="button"
                      disabled={!serial || busyAction !== null}
                      onClick={() => void handleRestoreItem(b)}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600/20 border border-emerald-500/30 px-2.5 py-1.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-600/30 disabled:opacity-40"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Restaurar
                    </button>
                  )}
                  {!b.isDirectory && b.kind !== 'media_snapshot' && b.kind !== 'apk_bundle' && (
                    <a
                      href={api.getBackupDownloadUrl(b.id)}
                      download={b.name}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#181B2A] px-2.5 py-1.5 text-[11px] text-slate-200 hover:bg-[#22263A]"
                    >
                      <Download className="h-3 w-3 text-sky-400" />
                      Baixar
                    </a>
                  )}
                  {b.id !== 'exported-apks-library' && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteBackup(b.id)}
                      aria-label={`Excluir backup ${b.name}`}
                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-400 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Settings JSON Diff Modal */}
      {diffOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-3xl rounded-2xl border border-white/10 bg-[#121420] p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="font-bold text-white text-sm">Comparação (Diff) de Snapshots de Configurações</div>
              <button
                type="button"
                onClick={() => setDiffOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <select
                aria-label="Snapshot A"
                value={diffIdA}
                onChange={(e) => {
                  setDiffIdA(e.target.value);
                  void runSettingsDiff(e.target.value, diffIdB);
                }}
                className="rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-1.5 font-mono text-white"
              >
                {settingsBackups.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Snapshot B"
                value={diffIdB}
                onChange={(e) => {
                  setDiffIdB(e.target.value);
                  void runSettingsDiff(diffIdA, e.target.value);
                }}
                className="rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-1.5 font-mono text-white"
              >
                {settingsBackups.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="max-h-80 overflow-y-auto rounded-xl border border-white/[0.06] bg-[#0B0C14] divide-y divide-white/[0.05] font-mono text-[11px]">
              {diffLoading ? (
                <div className="p-6 text-center text-slate-400">Calculando diferenças...</div>
              ) : diffEntries.length === 0 ? (
                <div className="p-6 text-center text-slate-400">Nenhuma diferença encontrada entre estes dois snapshots.</div>
              ) : (
                diffEntries.map((d) => (
                  <div key={`${d.ns}.${d.key}`} className="p-2.5 grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <span className="text-violet-300 truncate">{d.ns}.{d.key}</span>
                    <span className="text-rose-300 truncate">A: {d.valA}</span>
                    <span className="text-emerald-300 truncate">B: {d.valB}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Reinstall Exported APKs Modal */}
      {reinstallModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-xl rounded-2xl border border-white/10 bg-[#121420] p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="font-bold text-white text-sm">Reinstalar APKs Exportados (Perfil ID {userId})</div>
              <button
                type="button"
                onClick={() => setReinstallModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-64 overflow-y-auto rounded-xl border border-white/[0.06] bg-[#0B0C14] divide-y divide-white/[0.05]">
              {exportedList.map((e) => (
                <label key={e.packageName} className="flex items-center justify-between gap-2 px-3 py-2 cursor-pointer">
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={selectedExportPkgs.has(e.packageName)}
                      onChange={() => {
                        setSelectedExportPkgs((prev) => {
                          const next = new Set(prev);
                          if (next.has(e.packageName)) next.delete(e.packageName);
                          else next.add(e.packageName);
                          return next;
                        });
                      }}
                      className="rounded border-white/20 accent-violet-600"
                    />
                    <span className="font-mono text-white truncate">{e.packageName}</span>
                  </span>
                  <span className="font-mono text-slate-400 shrink-0">{formatBytes(e.totalBytes)}</span>
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReinstallModalOpen(false)}
                className="rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={selectedExportPkgs.size === 0}
                onClick={() => void handleConfirmReinstall()}
                className="rounded-xl bg-violet-600 px-4 py-2 font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
              >
                Reinstalar ({selectedExportPkgs.size})
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
