import {
  ArrowDownUp,
  ArrowRightLeft,
  CheckCircle2,
  Download,
  FileText,
  Info,
  Layers,
  OctagonX,
  Package,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Settings,
  ShieldAlert,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { ConfirmBatchModal } from '../components/ConfirmBatchModal';
import {
  AndroidUser,
  AppCategory,
  AppPermissionInfo,
  ExportedApkEntry,
  InstalledApp,
  OperationJob,
  OperationType,
} from '../types/adb';
import { formatBytes, formatTimestamp, translateOperationStatus } from '../utils/formatters';

interface AppsViewProps {
  serial: string | null;
  userId: number;
  protectEssential: boolean;
  activeJobs?: OperationJob[];
  recentJobs?: OperationJob[];
  lastCompletedJob?: OperationJob | null;
  onCancelJob?: (id: string) => void;
  onRetryJob?: (
    id: string,
    opts?: { onlyFailed?: boolean; itemIds?: string[]; includeUnknownResult?: boolean },
  ) => Promise<void> | void;
  onJobEnqueued: () => void;
}

type FilterMode = 'all' | 'user' | 'system' | 'essential' | 'disabled' | 'uninstalled';
type SortKey = 'appName' | 'packageName' | 'category' | 'enabled';

interface AppIconTileProps {
  serial: string;
  userId: number;
  app: InstalledApp;
  sizeClass?: string;
}

const AppIconTile: React.FC<AppIconTileProps> = ({
  serial,
  userId,
  app,
  sizeClass = 'h-8 w-8',
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [serial, userId, app.packageName, app.metadataVersion, app.hasIcon]);

  if (app.hasIcon && !imgFailed) {
    return (
      <div
        className={`${sizeClass} shrink-0 rounded-lg border border-white/10 bg-[#0B0C14] overflow-hidden flex items-center justify-center p-0.5`}
      >
        <img
          src={api.getAppIconUrl(serial, app.packageName, userId, app.metadataVersion)}
          alt=""
          loading="lazy"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-contain rounded-[5px]"
        />
      </div>
    );
  }

  return (
    <div
      className={`${sizeClass} shrink-0 rounded-lg border border-white/[0.08] bg-[#181B2A] flex items-center justify-center text-slate-500`}
    >
      <Package className="h-4 w-4" />
    </div>
  );
};

export const AppsView: React.FC<AppsViewProps> = ({
  serial,
  userId,
  protectEssential,
  activeJobs = [],
  recentJobs = [],
  lastCompletedJob,
  onCancelJob,
  onRetryJob,
  onJobEnqueued,
}) => {
  const [apps, setApps] = useState<InstalledApp[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [sortKey, setSortKey] = useState<SortKey>('appName');
  const [sortAsc, setSortAsc] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [metadataProgress, setMetadataProgress] = useState<{ resolved: number; total: number } | null>(null);

  const [inspectPkg, setInspectPkg] = useState<InstalledApp | null>(null);
  const [inspectDetails, setInspectDetails] = useState<Record<string, string> | null>(null);
  const [inspectPerms, setInspectPerms] = useState<AppPermissionInfo[]>([]);
  const [loadingInspect, setLoadingInspect] = useState(false);

  const [installingApk, setInstallingApk] = useState(false);
  const [installMessage, setInstallMessage] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [pendingApkFiles, setPendingApkFiles] = useState<File[]>([]);
  const [allowDowngrade, setAllowDowngrade] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importListInputRef = useRef<HTMLInputElement>(null);

  const appsRef = useRef<InstalledApp[]>([]);
  const filterRef = useRef<FilterMode>(filter);
  const searchRef = useRef<string>(search);
  const metadataGenRef = useRef(0);
  const metadataAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    appsRef.current = apps;
  }, [apps]);

  useEffect(() => {
    filterRef.current = filter;
  }, [filter]);

  useEffect(() => {
    searchRef.current = search;
  }, [search]);

  const [exportedModalOpen, setExportedModalOpen] = useState(false);
  const [exportedApks, setExportedApks] = useState<ExportedApkEntry[]>([]);
  const [loadingExported, setLoadingExported] = useState(false);
  const [selectedExportedPkgs, setSelectedExportedPkgs] = useState<Set<string>>(new Set());

  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [availableUsers, setAvailableUsers] = useState<AndroidUser[]>([]);
  const [compareTargetUserId, setCompareTargetUserId] = useState<number>(0);
  const [compareApps, setCompareApps] = useState<InstalledApp[]>([]);
  const [loadingCompare, setLoadingCompare] = useState(false);

  const [pendingBatch, setPendingBatch] = useState<{
    title: string;
    description: string;
    type: OperationType;
    targets: string[];
    destructive: boolean;
    warningNote?: string;
    paramsBuilder?: (pkg: string) => Record<string, unknown>;
  } | null>(null);

  const matchesFilterMode = (app: InstalledApp, mode: FilterMode, query: string): boolean => {
    const q = query.trim().toLowerCase();
    if (q && !(app.appName || '').toLowerCase().includes(q) && !app.packageName.toLowerCase().includes(q)) {
      return false;
    }
    switch (mode) {
      case 'user':
        return app.category === 'user' && app.installedForUser;
      case 'system':
        return app.isSystem && app.installedForUser;
      case 'essential':
        return app.isEssential;
      case 'disabled':
        return !app.enabled && app.installedForUser;
      case 'uninstalled':
        return !app.installedForUser;
      default:
        return app.installedForUser;
    }
  };

  const runProgressiveMetadataFetch = async (
    generation: number,
    targetSerial: string,
    targetUserId: number,
    initialApps: InstalledApp[],
    signal: AbortSignal,
  ) => {
    const pendingInitial = initialApps.filter((a) => a.metadataStatus === 'pending');
    if (pendingInitial.length === 0) {
      setMetadataProgress(null);
      return;
    }

    const total = pendingInitial.length;
    let resolved = 0;
    setMetadataProgress({ resolved: 0, total });

    const attempted = new Set<string>();
    const CHUNK_SIZE = 12;

    try {
      while (!signal.aborted && metadataGenRef.current === generation) {
        const currentList = appsRef.current;
        const remaining = currentList.filter(
          (a) => a.metadataStatus === 'pending' && !attempted.has(a.packageName),
        );
        if (remaining.length === 0) break;

        // Prioritize currently visible/filtered apps so user sees immediate updates first
        const prioritized = remaining.filter((a) =>
          matchesFilterMode(a, filterRef.current, searchRef.current),
        );
        const queueOrder = prioritized.length > 0 ? prioritized : remaining;
        const chunk = queueOrder.slice(0, CHUNK_SIZE).map((a) => a.packageName);
        for (const pkg of chunk) attempted.add(pkg);

        const batchRes = await api.fetchAppsMetadataBatch(targetSerial, chunk, targetUserId, signal);
        if (signal.aborted || metadataGenRef.current !== generation) break;

        const byPkg = new Map(batchRes.items.map((item) => [item.packageName, item]));
        setApps((prev) =>
          prev.map((app) => {
            const meta = byPkg.get(app.packageName);
            if (!meta) return app;
            return {
              ...app,
              appName: meta.appName,
              hasIcon: meta.hasIcon,
              metadataStatus: meta.metadataStatus,
              metadataVersion: meta.metadataVersion,
            };
          }),
        );

        resolved = Math.min(total, resolved + chunk.length);
        setMetadataProgress({ resolved, total });
      }
    } catch {
      // Ignore abort / transient batch errors so remaining apps stay usable with fallback
    } finally {
      if (metadataGenRef.current === generation) {
        setMetadataProgress(null);
      }
    }
  };

  const loadApps = async () => {
    if (!serial) return;
    metadataAbortRef.current?.abort();
    const generation = ++metadataGenRef.current;
    const controller = new AbortController();
    metadataAbortRef.current = controller;

    setLoading(true);
    setError(null);
    setMetadataProgress(null);
    try {
      const res = await api.listApps(serial, userId);
      if (controller.signal.aborted || metadataGenRef.current !== generation) return;
      appsRef.current = res.apps;
      setApps(res.apps);
      setSelected(new Set());
      void runProgressiveMetadataFetch(generation, serial, userId, res.apps, controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Falha ao carregar aplicativos.');
      }
    } finally {
      if (metadataGenRef.current === generation) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    setInspectPkg(null);
    setInspectDetails(null);
    setInspectPerms([]);
    void loadApps();
    return () => {
      metadataAbortRef.current?.abort();
    };
  }, [serial, userId]);

  useEffect(() => {
    if (
      lastCompletedJob &&
      lastCompletedJob.deviceSerial === serial &&
      ['app_install', 'app_uninstall', 'app_disable', 'app_enable', 'app_restore'].includes(lastCompletedJob.type)
    ) {
      void loadApps();
    }
  }, [lastCompletedJob]);

  const filteredApps = useMemo(() => {
    const list = apps.filter((app) => matchesFilterMode(app, filter, search));

    list.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'appName') {
        const nameA = (a.appName?.trim() || a.packageName).toLocaleLowerCase('pt-BR');
        const nameB = (b.appName?.trim() || b.packageName).toLocaleLowerCase('pt-BR');
        cmp = nameA.localeCompare(nameB, 'pt-BR') || a.packageName.localeCompare(b.packageName);
      } else if (sortKey === 'packageName') {
        cmp = a.packageName.localeCompare(b.packageName);
      } else if (sortKey === 'category') {
        cmp = a.category.localeCompare(b.category);
      } else {
        cmp = Number(a.enabled) - Number(b.enabled);
      }
      return sortAsc ? cmp : -cmp;
    });

    return list;
  }, [apps, search, filter, sortKey, sortAsc]);

  const activeInspectPkg = useMemo(() => {
    if (!inspectPkg) return null;
    return apps.find((a) => a.packageName === inspectPkg.packageName) || inspectPkg;
  }, [apps, inspectPkg]);

  const counts = useMemo(() => {
    const installed = apps.filter((a) => a.installedForUser);
    return {
      all: installed.length,
      user: installed.filter((a) => a.category === 'user').length,
      system: installed.filter((a) => a.isSystem).length,
      essential: apps.filter((a) => a.isEssential).length,
      disabled: installed.filter((a) => !a.enabled).length,
      uninstalled: apps.filter((a) => !a.installedForUser).length,
    };
  }, [apps]);

  const toggleSelect = (pkg: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(pkg)) next.delete(pkg);
      else next.add(pkg);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    if (selected.size === filteredApps.length && filteredApps.length > 0) {
      setSelected(new Set());
    } else {
      setSelected(new Set(filteredApps.map((a) => a.packageName)));
    }
  };

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc(!sortAsc);
    else {
      setSortKey(key);
      setSortAsc(true);
    }
  };

  const handleInspect = async (app: InstalledApp) => {
    if (!serial) return;
    setInspectPkg(app);
    setInspectDetails(null);
    setInspectPerms([]);
    setLoadingInspect(true);
    try {
      const res = await api.getAppDetails(serial, app.packageName);
      setInspectDetails(res.details || {});
      setInspectPerms(res.permissions);
    } catch {
      setInspectDetails({});
    } finally {
      setLoadingInspect(false);
    }
  };

  const handleLaunch = async (packageName: string) => {
    if (!serial) return;
    try {
      const res = await api.launchApp(serial, packageName, userId);
      setInstallMessage(res.ok ? `Aplicativo ${packageName} iniciado no dispositivo.` : res.output);
    } catch (err) {
      setInstallMessage(err instanceof Error ? err.message : 'Não foi possível abrir o aplicativo.');
    }
  };

  const handleOpenAppSettings = async (packageName: string) => {
    if (!serial) return;
    try {
      const res = await api.openAppSettings(serial, packageName, userId);
      setInstallMessage(
        res.ok ? `Tela de informações do sistema aberta para ${packageName}.` : res.output,
      );
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : 'Não foi possível abrir as configurações do app.');
    }
  };

  const handleForceStopApp = async (packageName: string) => {
    if (!serial) return;
    await api.enqueueOperation({
      title: `Forçar parada (${packageName})`,
      type: 'process_force_stop',
      deviceSerial: serial,
      userId,
      destructive: false,
      items: [{ target: packageName }],
    });
    setInstallMessage(`Comando de parada forçada enfileirado para ${packageName}.`);
    onJobEnqueued();
  };

  const handleExportAppsList = (format: 'json' | 'csv' | 'md') => {
    const rows = filteredApps;
    let content = '';
    let mime = 'application/json;charset=utf-8';
    const ext = format;
    if (format === 'json') {
      content = JSON.stringify(rows, null, 2);
    } else if (format === 'csv') {
      mime = 'text/csv;charset=utf-8';
      const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      content = [
        'appName,packageName,category,isSystem,isEssential,enabled,installedForUser,apkPath',
        ...rows.map((a) =>
          [
            a.appName || a.packageName,
            a.packageName,
            a.category,
            a.isSystem,
            a.isEssential,
            a.enabled,
            a.installedForUser,
            a.apkPath,
          ]
            .map(esc)
            .join(','),
        ),
      ].join('\n');
    } else {
      mime = 'text/markdown;charset=utf-8';
      content = [
        `# Lista de Aplicativos (${serial} · Perfil ID ${userId})`,
        '',
        '| Aplicativo | Pacote | Categoria | Estado | Caminho |',
        '| --- | --- | --- | --- | --- |',
        ...rows.map(
          (a) =>
            `| ${a.appName || a.packageName} | \`${a.packageName}\` | ${a.category} | ${a.installedForUser ? (a.enabled ? 'Ativo' : 'Desativado') : 'Removido'} | \`${a.apkPath}\` |`,
        ),
      ].join('\n');
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `apps-${serial || 'device'}-user${userId}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportAppsList = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setInstallError(null);
    setInstallMessage(null);
    try {
      const text = await file.text();
      let pkgCandidates: string[] = [];
      if (file.name.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(text) as unknown;
        if (Array.isArray(parsed)) {
          pkgCandidates = parsed
            .map((item) =>
              typeof item === 'string'
                ? item.trim()
                : item && typeof item === 'object' && 'packageName' in item
                  ? String((item as { packageName: unknown }).packageName).trim()
                  : '',
            )
            .filter(Boolean);
        }
      } else {
        pkgCandidates = text
          .split(/\r?\n/)
          .map((l) => l.trim().replace(/^package:/i, ''))
          .filter((l) => l && !l.startsWith('#'));
      }
      const uniqueCandidates = Array.from(new Set(pkgCandidates));
      const availableSet = new Set(apps.map((a) => a.packageName));
      const matched = uniqueCandidates.filter((p) => availableSet.has(p));
      if (matched.length === 0) {
        setInstallError(
          `Nenhum dos ${uniqueCandidates.length} pacote(s) importado(s) foi encontrado neste dispositivo/perfil.`,
        );
        return;
      }
      setFilter('all');
      setSelected(new Set(matched));
      setInstallMessage(
        `Lista importada (${file.name}): ${matched.length} de ${uniqueCandidates.length} pacote(s) localizado(s) e selecionado(s) para ação em lote.`,
      );
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : 'Não foi possível interpretar a lista importada.');
    }
  };

  const openExportedApksModal = async () => {
    setExportedModalOpen(true);
    setLoadingExported(true);
    setSelectedExportedPkgs(new Set());
    try {
      const res = await api.listExportedApks();
      setExportedApks(res.exported);
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : 'Erro ao listar APKs exportados.');
    } finally {
      setLoadingExported(false);
    }
  };

  const handleReinstallExported = async () => {
    if (!serial || selectedExportedPkgs.size === 0) return;
    try {
      const res = await api.reinstallExportedApks(
        serial,
        Array.from(selectedExportedPkgs),
        userId,
        allowDowngrade,
      );
      setExportedModalOpen(false);
      setInstallMessage(
        `Reinstalação em fila criada (${res.job.totalItems} pacote(s) exportado(s) para o perfil ${userId}).`,
      );
      onJobEnqueued();
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : 'Erro ao reinstalar APKs exportados.');
    }
  };

  const openCompareModal = async () => {
    if (!serial) return;
    setCompareModalOpen(true);
    setLoadingCompare(true);
    try {
      const usersRes = await api.listUsers(serial);
      setAvailableUsers(usersRes.users);
      const other = usersRes.users.find((u) => u.id !== userId) || usersRes.users[0];
      const targetId = other ? other.id : 0;
      setCompareTargetUserId(targetId);
      const appsRes = await api.listApps(serial, targetId);
      setCompareApps(appsRes.apps);
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : 'Erro ao comparar aplicativos entre perfis.');
    } finally {
      setLoadingCompare(false);
    }
  };

  const loadCompareTarget = async (targetUid: number) => {
    if (!serial) return;
    setCompareTargetUserId(targetUid);
    setLoadingCompare(true);
    try {
      const res = await api.listApps(serial, targetUid);
      setCompareApps(res.apps);
    } finally {
      setLoadingCompare(false);
    }
  };

  const compareSummary = useMemo(() => {
    const aSet = new Set(apps.filter((a) => a.installedForUser).map((a) => a.packageName));
    const bSet = new Set(compareApps.filter((a) => a.installedForUser).map((a) => a.packageName));
    const both: string[] = [];
    const onlyCurrent: string[] = [];
    const onlyOther: string[] = [];
    for (const p of aSet) {
      if (bSet.has(p)) both.push(p);
      else onlyCurrent.push(p);
    }
    for (const p of bSet) {
      if (!aSet.has(p)) onlyOther.push(p);
    }
    both.sort();
    onlyCurrent.sort();
    onlyOther.sort();
    return { both, onlyCurrent, onlyOther };
  }, [apps, compareApps]);

  const splitPreview = useMemo(() => {
    if (pendingApkFiles.length <= 1) return { looksLikeSplit: false, reason: '' };
    const names = pendingApkFiles.map((f) => f.name.trim());
    const splitRegex =
      /^(?:split_.*|config\..*|base[-_.](?:arm|x86|armeabi|mdpi|hdpi|xhdpi|xxhdpi|xxxhdpi|tvdpi|nodpi|anydpi|[a-z]{2}(?:_[A-Z]{2})?).*|.*[-_.](?:arm64[-_]?v8a|armeabi[-_]?v7a|x86_64|x86|mdpi|hdpi|xhdpi|xxhdpi|xxxhdpi|tvdpi|nodpi|anydpi))\.apk$/i;
    const splits = names.filter((n) => n.toLowerCase() !== 'base.apk' && splitRegex.test(n));
    const nonSplits = names.filter((n) => !splits.includes(n));
    const looksLikeSplit = splits.length > 0 && nonSplits.length === 1;
    const reason = looksLikeSplit
      ? `Base provável: ${nonSplits[0]} + ${splits.length} split(s)`
      : nonSplits.length > 1
        ? `Detectados ${nonSplits.length} APKs principais distintos — recomendado usar "APKs Independentes".`
        : 'Nenhum split (split_*.apk / config.*.apk) detectado.';
    return { looksLikeSplit, reason };
  }, [pendingApkFiles]);

  const latestInstallJob = useMemo(() => {
    const activeInstall = activeJobs.find((j) => j.type === 'app_install' && j.deviceSerial === serial);
    if (activeInstall) return activeInstall;
    return recentJobs.find((j) => j.type === 'app_install' && j.deviceSerial === serial) || null;
  }, [activeJobs, recentJobs, serial]);

  const handleApkUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0 || !serial) return;

    setInstallMessage(null);
    setInstallError(null);

    if (files.length > 1) {
      setPendingApkFiles(files);
      return;
    }

    setInstallingApk(true);
    try {
      const res = await api.installApk(serial, files[0], userId, allowDowngrade);
      setInstallMessage(
        res.ok
          ? `APK "${files[0].name}" instalado com sucesso no perfil ${userId}.`
          : res.output,
      );
      await loadApps();
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : 'Erro ao instalar APK.');
    } finally {
      setInstallingApk(false);
    }
  };

  const handleConfirmMultiApkMode = async (mode: 'independent' | 'split') => {
    if (!serial || pendingApkFiles.length === 0) return;
    const files = [...pendingApkFiles];
    setPendingApkFiles([]);
    setInstallingApk(true);
    setInstallMessage(null);
    setInstallError(null);
    try {
      if (mode === 'independent') {
        const res = await api.installApksIndependent(serial, files, userId, allowDowngrade);
        setInstallMessage(
          `Fila "${res.job.title}" criada com ${files.length} APK(s) independentes para o perfil ${userId}.`,
        );
        onJobEnqueued();
      } else {
        const res = await api.installApksMultiple(serial, files, userId, allowDowngrade);
        setInstallMessage(
          res.ok
            ? `Split APKs (${res.baseApk || files[0].name} + ${res.splitCount ?? files.length - 1} splits) instalados com sucesso no perfil ${userId}.`
            : res.output,
        );
        await loadApps();
      }
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : 'Erro ao instalar múltiplos APKs.');
    } finally {
      setInstallingApk(false);
    }
  };

  const prepareBatch = (
    type: OperationType,
    targetsOverride?: string[],
  ) => {
    const targets = targetsOverride || Array.from(selected);
    if (targets.length === 0 || !serial) return;

    const appMap = new Map(apps.map((a) => [a.packageName, a]));
    const essentialTargets = targets.filter((t) => appMap.get(t)?.isEssential);

    const metaMap: Record<
      string,
      { title: string; description: string; destructive: boolean; warningNote?: string }
    > = {
      app_uninstall: {
        title: 'Desinstalar aplicativos em lote',
        description: `Os aplicativos selecionados serão removidos para o usuário ID ${userId}. Apps de sistema podem ser restaurados posteriormente em "Desinstalados".`,
        destructive: true,
        warningNote:
          protectEssential && essentialTargets.length > 0
            ? `${essentialTargets.length} componente(s) crítico(s) protegido(s) (${essentialTargets.join(', ')}) serão bloqueados automaticamente.`
            : undefined,
      },
      app_disable: {
        title: 'Desativar aplicativos em lote',
        description: `Os aplicativos selecionados ficarão congelados/desativados para o usuário ID ${userId} sem apagar dados.`,
        destructive: true,
        warningNote:
          protectEssential && essentialTargets.length > 0
            ? `Componentes essenciais protegidos serão ignorados por segurança.`
            : undefined,
      },
      app_enable: {
        title: 'Reativar aplicativos em lote',
        description: `Os aplicativos selecionados voltarão a ficar habilitados no perfil ${userId}.`,
        destructive: false,
      },
      app_restore: {
        title: 'Restaurar aplicativos de sistema',
        description: `Executa "cmd package install-existing --user ${userId}" para restaurar apps pré-instalados removidos.`,
        destructive: false,
      },
      app_export_apk: {
        title: 'Exportar APKs para o computador',
        description: 'Os arquivos APK base e splits serão copiados do dispositivo para sua pasta padrão de exportação.',
        destructive: false,
      },
      app_clear_cache: {
        title: 'Limpar cache externo dos aplicativos',
        description: 'Remove apenas caches externos (/sdcard/Android/data/<pkg>/cache), preservando logins e dados do usuário.',
        destructive: false,
      },
      app_clear_data: {
        title: 'LIMPAR DADOS INTEGRAIS (pm clear)',
        description: 'ATENÇÃO: Apaga permanentemente contas, configurações, bancos locais e estado dos apps selecionados.',
        destructive: true,
        warningNote: 'Esta ação equivale a "Limpar armazenamento" nas configurações do Android e NÃO pode ser desfeita.',
      },
    };

    const meta = metaMap[type];
    if (!meta) return;

    if (!meta.destructive) {
      void executeBatch(type, targets, false);
      return;
    }

    setPendingBatch({
      ...meta,
      type,
      targets,
      paramsBuilder: (pkg) => ({ isSystem: appMap.get(pkg)?.isSystem ?? false }),
    });
  };

  const executeBatch = async (
    type: OperationType,
    targets: string[],
    destructive: boolean,
    paramsBuilder?: (pkg: string) => Record<string, unknown>,
  ) => {
    if (!serial) return;
    const appMap = new Map(apps.map((a) => [a.packageName, a]));
    await api.enqueueOperation({
      title: `${type.replace('app_', '').toUpperCase()} (${targets.length} app${targets.length > 1 ? 's' : ''})`,
      type,
      deviceSerial: serial,
      userId,
      destructive,
      items: targets.map((t) => ({
        target: t,
        params: paramsBuilder ? paramsBuilder(t) : { isSystem: appMap.get(t)?.isSystem ?? false },
      })),
    });
    setPendingBatch(null);
    setSelected(new Set());
    onJobEnqueued();
  };

  const categoryLabel = (cat: AppCategory) => {
    if (cat === 'essential') return 'Essencial';
    if (cat === 'system') return 'Sistema';
    return 'Usuário';
  };

  if (!serial) {
    return (
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-8 text-center text-sm text-slate-400">
        Conecte e autorize um dispositivo Android para gerenciar os aplicativos instalados.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#121420] p-4">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              aria-label="Filtrar aplicativos por nome ou pacote"
              placeholder="Buscar nome ou pacote (ex: WhatsApp, com.whatsapp)..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0C14] pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:border-violet-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-xl bg-[#0B0C14] p-1 border border-white/[0.06]">
            {(
              [
                ['all', `Ativos (${counts.all})`],
                ['user', `Usuário (${counts.user})`],
                ['system', `Sistema (${counts.system})`],
                ['essential', `Essenciais (${counts.essential})`],
                ['disabled', `Desativados (${counts.disabled})`],
                ['uninstalled', `Removidos (${counts.uninstalled})`],
              ] as Array<[FilterMode, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  filter === key ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".apk"
            multiple
            className="hidden"
            onChange={handleApkUpload}
          />
          <input
            ref={importListInputRef}
            type="file"
            accept=".txt,.json"
            className="hidden"
            onChange={handleImportAppsList}
          />
          <button
            type="button"
            disabled={installingApk}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50 whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" />
            {installingApk ? 'Instalando APK...' : 'Instalar APK(s)'}
          </button>
          <button
            type="button"
            onClick={() => void openExportedApksModal()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
          >
            <Package className="h-3.5 w-3.5 text-sky-400" />
            APKs Locais
          </button>
          <button
            type="button"
            onClick={() => void openCompareModal()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
          >
            <ArrowRightLeft className="h-3.5 w-3.5 text-amber-400" />
            Comparar Perfis
          </button>
          <button
            type="button"
            onClick={() => importListInputRef.current?.click()}
            title="Importar lista (.txt/.json) para selecionar pacotes"
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
          >
            <FileText className="h-3.5 w-3.5 text-emerald-400" />
            Importar Lista
          </button>
          <div className="flex items-center rounded-xl border border-white/10 bg-[#181B2A] p-0.5">
            {(['json', 'csv', 'md'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => handleExportAppsList(fmt)}
                title={`Exportar lista visível em ${fmt.toUpperCase()}`}
                className="rounded-lg px-2 py-1.5 text-[11px] font-mono text-slate-300 hover:bg-white/10 hover:text-white uppercase"
              >
                {fmt}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={loadApps}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Recarregar
          </button>
        </div>
      </div>

      {installMessage && (
        <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 px-4 py-2.5 text-xs text-violet-200">
          {installMessage}
        </div>
      )}

      {installError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
          {installError}
        </div>
      )}

      {latestInstallJob && (
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-white flex items-center gap-2">
                <Layers className="h-3.5 w-3.5 text-violet-400" />
                {latestInstallJob.title}
              </div>
              <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                {translateOperationStatus(latestInstallJob.status)} · {latestInstallJob.completedItems}/{latestInstallJob.totalItems} APK(s)
                {latestInstallJob.currentTarget ? ` · Instalando: ${latestInstallJob.currentTarget}` : ''}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {(latestInstallJob.status === 'pending' || latestInstallJob.status === 'running') && onCancelJob && (
                <button
                  type="button"
                  onClick={() => onCancelJob(latestInstallJob.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
                >
                  <X className="h-3 w-3" />
                  Cancelar pendentes
                </button>
              )}
              {(latestInstallJob.status === 'failed' ||
                latestInstallJob.status === 'partial' ||
                latestInstallJob.status === 'cancelled') &&
                onRetryJob && (
                  <button
                    type="button"
                    onClick={() => {
                      void Promise.resolve(onRetryJob(latestInstallJob.id, { onlyFailed: true })).catch((err) => {
                        setInstallError(err instanceof Error ? err.message : 'Não foi possível reexecutar.');
                      });
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] text-sky-300 hover:bg-sky-500/20"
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
                latestInstallJob.status === 'failed'
                  ? 'bg-rose-500'
                  : latestInstallJob.status === 'completed'
                    ? 'bg-emerald-500'
                    : 'bg-violet-500'
              }`}
              style={{ width: `${latestInstallJob.progress}%` }}
            />
          </div>

          {latestInstallJob.results.length > 0 && (
            <div className="max-h-32 overflow-y-auto space-y-1 text-[11px] font-mono">
              {latestInstallJob.results.map((r, idx) => (
                <div key={r.itemId || `${r.target}-${idx}`} className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-slate-200 truncate">
                    {r.success ? (
                      <CheckCircle2 className="h-3 w-3 text-emerald-400 shrink-0" />
                    ) : (
                      <XCircle className="h-3 w-3 text-rose-400 shrink-0" />
                    )}
                    <span className="truncate">{r.target}</span>
                  </span>
                  <span className="text-slate-400 truncate max-w-[260px]">{r.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Batch Action Bar */}
      {selected.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-violet-500/35 bg-violet-950/30 px-4 py-3">
          <span className="text-xs font-semibold text-white tabular-nums">
            {selected.size} aplicativo(s) selecionado(s) · Perfil ID {userId}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {filter === 'uninstalled' ? (
              <button
                type="button"
                onClick={() => prepareBatch('app_restore')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Restaurar Existentes
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => prepareBatch('app_export_apk')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#181B2A] border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-[#22263A]"
                >
                  <Download className="h-3.5 w-3.5 text-sky-400" />
                  Exportar APK
                </button>
                <button
                  type="button"
                  onClick={() => prepareBatch('app_clear_cache')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#181B2A] border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-[#22263A]"
                >
                  Limpar Cache
                </button>
                <button
                  type="button"
                  onClick={() => prepareBatch('app_disable')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600/20 border border-amber-500/30 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-600/30"
                >
                  <Power className="h-3.5 w-3.5" />
                  Desativar
                </button>
                <button
                  type="button"
                  onClick={() => prepareBatch('app_enable')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/30 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-600/30"
                >
                  Reativar
                </button>
                <button
                  type="button"
                  onClick={() => prepareBatch('app_clear_data')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600/20 border border-rose-500/30 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-600/30"
                >
                  Limpar Dados
                </button>
                <button
                  type="button"
                  onClick={() => prepareBatch('app_uninstall')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Desinstalar
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Apps Table + Inspector split */}
      {metadataProgress && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#121420] px-3.5 py-2 text-[11px] text-slate-400">
          <span>
            Extraindo nomes e ícones reais dos aplicativos ({metadataProgress.resolved}/{metadataProgress.total})...
          </span>
          <div className="h-1.5 w-28 rounded-full bg-[#191C2D] overflow-hidden shrink-0">
            <div
              className="h-full bg-violet-500 transition-all"
              style={{ width: `${Math.round((metadataProgress.resolved / metadataProgress.total) * 100)}%` }}
            />
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className={`${activeInspectPkg ? 'xl:col-span-8' : 'xl:col-span-12'} rounded-2xl border border-white/[0.07] bg-[#121420] overflow-hidden`}>
          <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 z-10 bg-[#161929] text-slate-400 border-b border-white/[0.06]">
                <tr>
                  <th className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label="Selecionar todos os aplicativos visíveis"
                      checked={filteredApps.length > 0 && selected.size === filteredApps.length}
                      onChange={toggleSelectAllVisible}
                      className="rounded border-white/20 bg-[#0B0C14] accent-violet-600"
                    />
                  </th>
                  <th className="px-3 py-3">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleSort('appName')}
                        className={`inline-flex items-center gap-1 font-semibold hover:text-white ${
                          sortKey === 'appName' ? 'text-violet-300' : ''
                        }`}
                      >
                        Aplicativo <ArrowDownUp className="h-3 w-3" />
                      </button>
                      <span className="text-slate-600">·</span>
                      <button
                        type="button"
                        onClick={() => handleSort('packageName')}
                        className={`inline-flex items-center gap-1 text-[11px] font-medium hover:text-white ${
                          sortKey === 'packageName' ? 'text-violet-300' : 'text-slate-500'
                        }`}
                      >
                        Pacote
                      </button>
                    </div>
                  </th>
                  <th className="px-3 py-3">
                    <button
                      type="button"
                      onClick={() => handleSort('category')}
                      className={`inline-flex items-center gap-1 font-semibold hover:text-white ${
                        sortKey === 'category' ? 'text-violet-300' : ''
                      }`}
                    >
                      Classificação <ArrowDownUp className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-3 py-3">
                    <button
                      type="button"
                      onClick={() => handleSort('enabled')}
                      className={`inline-flex items-center gap-1 font-semibold hover:text-white ${
                        sortKey === 'enabled' ? 'text-violet-300' : ''
                      }`}
                    >
                      Estado <ArrowDownUp className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-4 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {loading && apps.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                      Carregando lista de pacotes via ADB...
                    </td>
                  </tr>
                ) : filteredApps.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                      Nenhum aplicativo corresponde aos filtros selecionados.
                    </td>
                  </tr>
                ) : (
                  filteredApps.map((app) => {
                    const friendly = app.appName?.trim();
                    const hasFriendly = Boolean(friendly && friendly !== app.packageName);
                    const primaryLabel = hasFriendly ? friendly! : app.packageName;
                    return (
                      <tr key={app.packageName} className="hover:bg-white/[0.02] transition-colors">
                        <td className="px-4 py-2">
                          <input
                            type="checkbox"
                            aria-label={`Selecionar ${primaryLabel}`}
                            checked={selected.has(app.packageName)}
                            onChange={() => toggleSelect(app.packageName)}
                            className="rounded border-white/20 bg-[#0B0C14] accent-violet-600"
                          />
                        </td>
                        <td className="px-3 py-2 max-w-[360px]">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <AppIconTile serial={serial} userId={userId} app={app} />
                            <div className="min-w-0 flex-1">
                              <div
                                className={`truncate font-medium ${
                                  hasFriendly ? 'text-slate-100' : 'font-mono text-slate-200'
                                }`}
                              >
                                {primaryLabel}
                              </div>
                              {hasFriendly && (
                                <div className="text-[11px] font-mono text-slate-400 truncate">
                                  {app.packageName}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 font-medium ${
                              app.category === 'essential'
                                ? 'text-amber-400'
                                : app.category === 'system'
                                  ? 'text-sky-400'
                                  : 'text-violet-300'
                            }`}
                          >
                            {app.isEssential && <ShieldAlert className="h-3.5 w-3.5" />}
                            {categoryLabel(app.category)}
                          </span>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span
                            className={`font-medium ${
                              !app.installedForUser
                                ? 'text-slate-500'
                                : app.enabled
                                  ? 'text-emerald-400'
                                  : 'text-amber-400'
                            }`}
                          >
                            {!app.installedForUser ? 'Removido' : app.enabled ? 'Ativo' : 'Desativado'}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right whitespace-nowrap space-x-1.5">
                          {app.installedForUser && app.enabled && (
                            <button
                              type="button"
                              onClick={() => void handleLaunch(app.packageName)}
                              title="Abrir aplicativo no dispositivo"
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-600/15 px-2 py-1 text-[11px] text-emerald-300 hover:bg-emerald-600/25"
                            >
                              <Play className="h-3 w-3" />
                              Abrir
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleInspect(app)}
                            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#181B2A] px-2 py-1 text-[11px] text-slate-200 hover:bg-[#22263A]"
                          >
                            <Info className="h-3 w-3" />
                            Detalhes
                          </button>
                          {!app.installedForUser ? (
                            <button
                              type="button"
                              onClick={() => prepareBatch('app_restore', [app.packageName])}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600/20 px-2 py-1 text-[11px] text-emerald-300 hover:bg-emerald-600/30"
                            >
                              Restaurar
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => prepareBatch('app_export_apk', [app.packageName])}
                              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#181B2A] px-2 py-1 text-[11px] text-slate-200 hover:bg-[#22263A]"
                            >
                              APK
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Details Inspector */}
        {activeInspectPkg && (
          <div className="xl:col-span-4 rounded-2xl border border-white/[0.07] bg-[#121420] p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <AppIconTile
                  serial={serial}
                  userId={userId}
                  app={activeInspectPkg}
                  sizeClass="h-10 w-10"
                />
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-white truncate">
                    {activeInspectPkg.appName?.trim() || activeInspectPkg.packageName}
                  </h3>
                  {activeInspectPkg.appName?.trim() &&
                    activeInspectPkg.appName.trim() !== activeInspectPkg.packageName && (
                      <p className="text-[11px] text-slate-400 font-mono truncate">
                        {activeInspectPkg.packageName}
                      </p>
                    )}
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {categoryLabel(activeInspectPkg.category)} · Usuário ID {userId}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectPkg(null)}
                className="text-xs text-slate-400 hover:text-white shrink-0"
              >
                Fechar
              </button>
            </div>

            {activeInspectPkg.isEssential && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                <strong>Componente protegido:</strong> {activeInspectPkg.essentialReason}
              </div>
            )}

            <div className="space-y-1.5 text-xs border-t border-white/[0.06] pt-3">
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Versão:</span>
                <span className="font-mono text-slate-200">
                  {loadingInspect ? 'Carregando...' : inspectDetails?.versionName || 'N/D'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Version Code:</span>
                <span className="font-mono text-slate-200">{inspectDetails?.versionCode || '—'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Target SDK:</span>
                <span className="font-mono text-slate-200">{inspectDetails?.targetSdk || '—'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Tamanho APK(s):</span>
                <span className="font-mono text-violet-300">
                  {inspectDetails?.apkSizeBytes ? formatBytes(Number(inspectDetails.apkSizeBytes)) : '—'}
                  {inspectDetails?.splitCount && Number(inspectDetails.splitCount) > 0
                    ? ` (base + ${inspectDetails.splitCount} split)`
                    : ''}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Instalado em:</span>
                <span className="font-mono text-slate-300 text-right">
                  {inspectDetails?.firstInstallTime ? formatTimestamp(inspectDetails.firstInstallTime) : '—'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Atualizado em:</span>
                <span className="font-mono text-slate-300 text-right">
                  {inspectDetails?.lastUpdateTime ? formatTimestamp(inspectDetails.lastUpdateTime) : '—'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Instalador:</span>
                <span className="font-mono text-slate-200">{inspectDetails?.installer || 'Sistema / Sideload'}</span>
              </div>
              <div className="flex flex-col gap-1 pt-1">
                <span className="text-slate-400">Caminho completo do APK:</span>
                <span className="font-mono text-[11px] text-slate-200 break-all rounded-lg bg-[#0B0C14] border border-white/[0.06] px-2.5 py-1.5">
                  {activeInspectPkg.apkPath || 'N/D'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleOpenAppSettings(activeInspectPkg.packageName)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#181B2A] px-2.5 py-1.5 text-[11px] text-sky-300 hover:bg-[#22263A]"
              >
                <Settings className="h-3 w-3" />
                Config. no Sistema
              </button>
              {activeInspectPkg.installedForUser && (
                <button
                  type="button"
                  onClick={() => void handleForceStopApp(activeInspectPkg.packageName)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-600/15 px-2.5 py-1.5 text-[11px] text-amber-300 hover:bg-amber-600/25"
                >
                  <OctagonX className="h-3 w-3" />
                  Forçar Parada
                </button>
              )}
            </div>

            <div className="border-t border-white/[0.06] pt-3">
              <div className="text-xs font-semibold text-white mb-2">
                Permissões declaradas ({inspectPerms.length})
              </div>
              <div className="max-h-56 overflow-y-auto space-y-1 text-[11px] font-mono">
                {inspectPerms.map((p) => (
                  <div key={p.name} className="flex items-center justify-between gap-2 py-0.5">
                    <span className="truncate text-slate-300">{p.shortName}</span>
                    <span className={p.granted ? 'text-emerald-400' : 'text-slate-500'}>
                      {p.granted ? 'Concedida' : 'Negada'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      <ConfirmBatchModal
        open={Boolean(pendingBatch)}
        title={pendingBatch?.title || ''}
        description={pendingBatch?.description || ''}
        deviceSerial={serial}
        userId={userId}
        targets={pendingBatch?.targets || []}
        destructive={pendingBatch?.destructive}
        warningNote={pendingBatch?.warningNote}
        onCancel={() => setPendingBatch(null)}
        onConfirm={() => {
          if (pendingBatch) {
            void executeBatch(
              pendingBatch.type,
              pendingBatch.targets,
              pendingBatch.destructive,
              pendingBatch.paramsBuilder,
            );
          }
        }}
      />

      {pendingApkFiles.length > 1 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-xl rounded-2xl border border-white/10 bg-[#121420] p-5 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-white">
                  Modo de Instalação Múltipla ({pendingApkFiles.length} arquivos .apk)
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  Escolha se estes arquivos são vários aplicativos separados ou componentes Split de um único aplicativo.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPendingApkFiles([])}
                className="rounded-lg p-1 text-slate-400 hover:bg-white/5 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-32 overflow-y-auto rounded-xl border border-white/[0.06] bg-[#0B0C14] p-3 space-y-1 text-[11px] font-mono text-slate-300">
              {pendingApkFiles.map((f, idx) => (
                <div key={`${f.name}-${idx}`} className="flex justify-between gap-2">
                  <span className="truncate">{f.name}</span>
                  <span className="text-slate-500 shrink-0">{(f.size / (1024 * 1024)).toFixed(2)} MB</span>
                </div>
              ))}
            </div>

            <div
              className={`rounded-xl border px-3 py-2 text-xs ${
                splitPreview.looksLikeSplit
                  ? 'border-sky-500/30 bg-sky-500/10 text-sky-200'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
              }`}
            >
              {splitPreview.reason}
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={allowDowngrade}
                onChange={(e) => setAllowDowngrade(e.target.checked)}
                className="rounded border-white/20 bg-[#0B0C14] accent-violet-600"
              />
              Permitir downgrade de versão (`adb install -d`)
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                onClick={() => void handleConfirmMultiApkMode('independent')}
                className="flex flex-col items-start gap-1 rounded-xl border border-violet-500/40 bg-violet-600/20 p-3.5 text-left hover:bg-violet-600/30 transition-colors"
              >
                <span className="text-xs font-bold text-white">APKs Independentes (Fila Individual)</span>
                <span className="text-[11px] text-slate-300">
                  Instala cada arquivo separadamente (`adb install`), com fila, progresso individual e reexecução de falhos.
                </span>
              </button>

              <button
                type="button"
                onClick={() => void handleConfirmMultiApkMode('split')}
                className={`flex flex-col items-start gap-1 rounded-xl border p-3.5 text-left transition-colors ${
                  splitPreview.looksLikeSplit
                    ? 'border-sky-500/40 bg-sky-600/20 hover:bg-sky-600/30'
                    : 'border-white/10 bg-[#181B2A] hover:bg-[#22263A]'
                }`}
              >
                <span className="text-xs font-bold text-white">Split APKs (Mesmo Aplicativo)</span>
                <span className="text-[11px] text-slate-300">
                  Instalação atômica única (`adb install-multiple`) para `base.apk` + splits de arquitetura/densidade.
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Exported APKs Local Library Modal */}
      {exportedModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-2xl rounded-2xl border border-white/10 bg-[#121420] p-5 shadow-2xl space-y-4 text-xs">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-white">Biblioteca Local de APKs Exportados</h3>
                <p className="text-slate-400 mt-1">
                  Reinstale no perfil ID {userId} pacotes exportados previamente do próprio ou de outro aparelho.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setExportedModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-72 overflow-y-auto divide-y divide-white/[0.05] rounded-xl border border-white/[0.06] bg-[#0B0C14]">
              {loadingExported ? (
                <div className="p-6 text-center text-slate-400">Carregando APKs exportados...</div>
              ) : exportedApks.length === 0 ? (
                <div className="p-6 text-center text-slate-400">
                  Nenhum APK exportado encontrado localmente. Use "Exportar APK" para salvar pacotes.
                </div>
              ) : (
                exportedApks.map((entry) => (
                  <label
                    key={entry.packageName}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 cursor-pointer hover:bg-white/[0.02]"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={selectedExportedPkgs.has(entry.packageName)}
                        onChange={() => {
                          setSelectedExportedPkgs((prev) => {
                            const next = new Set(prev);
                            if (next.has(entry.packageName)) next.delete(entry.packageName);
                            else next.add(entry.packageName);
                            return next;
                          });
                        }}
                        className="rounded border-white/20 accent-violet-600"
                      />
                      <span className="min-w-0">
                        <span className="block font-mono text-white truncate">{entry.packageName}</span>
                        <span className="block text-[11px] text-slate-500 font-mono truncate">
                          {entry.files.length} arquivo(s): {entry.files.join(', ')}
                        </span>
                      </span>
                    </span>
                    <span className="font-mono text-violet-300 shrink-0">{formatBytes(entry.totalBytes)}</span>
                  </label>
                ))
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={allowDowngrade}
                  onChange={(e) => setAllowDowngrade(e.target.checked)}
                  className="rounded border-white/20 accent-violet-600"
                />
                Permitir downgrade (`-d`)
              </label>
              <button
                type="button"
                disabled={selectedExportedPkgs.size === 0}
                onClick={() => void handleReinstallExported()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
              >
                <Upload className="h-3.5 w-3.5" />
                Reinstalar Selecionados ({selectedExportedPkgs.size})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Profile Apps Comparison Modal */}
      {compareModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-3xl rounded-2xl border border-white/10 bg-[#121420] p-5 shadow-2xl space-y-4 text-xs">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-white">Comparar Aplicativos Entre Perfis</h3>
                <p className="text-slate-400 mt-0.5">
                  Perfil atual: <strong className="text-white">ID {userId}</strong> vs perfil selecionado
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCompareModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-3">
              <label htmlFor="compare-user-select" className="text-slate-300">
                Comparar com:
              </label>
              <select
                id="compare-user-select"
                value={compareTargetUserId}
                onChange={(e) => void loadCompareTarget(Number(e.target.value))}
                className="rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-1.5 font-mono text-white"
              >
                {availableUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    ID {u.id} · {u.name}
                  </option>
                ))}
              </select>
            </div>

            {loadingCompare ? (
              <div className="py-8 text-center text-slate-400">Comparando pacotes instalados...</div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {[
                  [`Apenas no Perfil ${userId}`, compareSummary.onlyCurrent, 'text-violet-300'],
                  ['Em Ambos os Perfis', compareSummary.both, 'text-emerald-300'],
                  [`Apenas no Perfil ${compareTargetUserId}`, compareSummary.onlyOther, 'text-sky-300'],
                ].map(([heading, list, cls]) => (
                  <div key={String(heading)} className="rounded-xl border border-white/[0.06] bg-[#0B0C14] p-3">
                    <div className={`font-semibold mb-2 ${cls}`}>
                      {heading} ({(list as string[]).length})
                    </div>
                    <div className="max-h-60 overflow-y-auto space-y-1 font-mono text-[11px] text-slate-300">
                      {(list as string[]).length === 0 ? (
                        <div className="text-slate-500">Nenhum pacote</div>
                      ) : (
                        (list as string[]).map((pkg) => (
                          <div key={pkg} className="truncate">
                            {pkg}
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
