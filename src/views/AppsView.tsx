import {
  ArrowDownUp,
  Download,
  Info,
  Package,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { ConfirmBatchModal } from '../components/ConfirmBatchModal';
import { AppCategory, AppPermissionInfo, InstalledApp, OperationJob, OperationType } from '../types/adb';

interface AppsViewProps {
  serial: string | null;
  userId: number;
  protectEssential: boolean;
  lastCompletedJob?: OperationJob | null;
  onJobEnqueued: () => void;
}

type FilterMode = 'all' | 'user' | 'system' | 'essential' | 'disabled' | 'uninstalled';
type SortKey = 'packageName' | 'category' | 'enabled';

export const AppsView: React.FC<AppsViewProps> = ({
  serial,
  userId,
  protectEssential,
  lastCompletedJob,
  onJobEnqueued,
}) => {
  const [apps, setApps] = useState<InstalledApp[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [sortKey, setSortKey] = useState<SortKey>('packageName');
  const [sortAsc, setSortAsc] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [inspectPkg, setInspectPkg] = useState<InstalledApp | null>(null);
  const [inspectDetails, setInspectDetails] = useState<Record<string, string> | null>(null);
  const [inspectPerms, setInspectPerms] = useState<AppPermissionInfo[]>([]);
  const [loadingInspect, setLoadingInspect] = useState(false);

  const [installingApk, setInstallingApk] = useState(false);
  const [installMessage, setInstallMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [pendingBatch, setPendingBatch] = useState<{
    title: string;
    description: string;
    type: OperationType;
    targets: string[];
    destructive: boolean;
    warningNote?: string;
    paramsBuilder?: (pkg: string) => Record<string, unknown>;
  } | null>(null);

  const loadApps = async () => {
    if (!serial) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.listApps(serial, userId);
      setApps(res.apps);
      setSelected(new Set());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar aplicativos.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadApps();
  }, [serial, userId]);

  useEffect(() => {
    if (
      lastCompletedJob &&
      lastCompletedJob.deviceSerial === serial &&
      ['app_uninstall', 'app_disable', 'app_enable', 'app_restore'].includes(lastCompletedJob.type)
    ) {
      void loadApps();
    }
  }, [lastCompletedJob]);

  const filteredApps = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = apps.filter((app) => {
      if (q && !app.packageName.toLowerCase().includes(q) && !app.apkPath.toLowerCase().includes(q)) {
        return false;
      }
      switch (filter) {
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
    });

    list.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'packageName') cmp = a.packageName.localeCompare(b.packageName);
      else if (sortKey === 'category') cmp = a.category.localeCompare(b.category);
      else cmp = Number(a.enabled) - Number(b.enabled);
      return sortAsc ? cmp : -cmp;
    });

    return list;
  }, [apps, search, filter, sortKey, sortAsc]);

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

  const handleApkUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0 || !serial) return;
    setInstallingApk(true);
    setInstallMessage(null);
    try {
      const res =
        files.length > 1
          ? await api.installApksMultiple(serial, files, userId)
          : await api.installApk(serial, files[0], userId);
      setInstallMessage(
        res.ok
          ? files.length > 1
            ? `Split APKs (${files.length} arquivos) instalados com sucesso no perfil ${userId}.`
            : `APK "${files[0].name}" instalado com sucesso no perfil ${userId}.`
          : res.output,
      );
      await loadApps();
    } catch (err) {
      setInstallMessage(err instanceof Error ? err.message : 'Erro ao instalar APK.');
    } finally {
      setInstallingApk(false);
      e.target.value = '';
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
              aria-label="Filtrar aplicativos por pacote"
              placeholder="Buscar pacote (ex: com.whatsapp, miui)..."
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

        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".apk"
            multiple
            className="hidden"
            onChange={handleApkUpload}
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
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className={`${inspectPkg ? 'xl:col-span-8' : 'xl:col-span-12'} rounded-2xl border border-white/[0.07] bg-[#121420] overflow-hidden`}>
          <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#161929] text-slate-400 border-b border-white/[0.06]">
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
                    <button
                      type="button"
                      onClick={() => handleSort('packageName')}
                      className="inline-flex items-center gap-1 font-semibold hover:text-white"
                    >
                      Pacote / Caminho APK <ArrowDownUp className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-3 py-3">
                    <button
                      type="button"
                      onClick={() => handleSort('category')}
                      className="inline-flex items-center gap-1 font-semibold hover:text-white"
                    >
                      Classificação <ArrowDownUp className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-3 py-3">
                    <button
                      type="button"
                      onClick={() => handleSort('enabled')}
                      className="inline-flex items-center gap-1 font-semibold hover:text-white"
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
                  filteredApps.map((app) => (
                    <tr key={app.packageName} className="hover:bg-white/[0.02] transition-colors">
                      <td className="px-4 py-2.5">
                        <input
                          type="checkbox"
                          aria-label={`Selecionar ${app.packageName}`}
                          checked={selected.has(app.packageName)}
                          onChange={() => toggleSelect(app.packageName)}
                          className="rounded border-white/20 bg-[#0B0C14] accent-violet-600"
                        />
                      </td>
                      <td className="px-3 py-2.5 max-w-[340px]">
                        <div className="flex items-center gap-2">
                          <Package className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                          <span className="font-mono font-medium text-slate-100 truncate">
                            {app.packageName}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 truncate pl-5">
                          {app.apkPath}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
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
                      <td className="px-3 py-2.5 whitespace-nowrap">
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
                      <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1.5">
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
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Details Inspector */}
        {inspectPkg && (
          <div className="xl:col-span-4 rounded-2xl border border-white/[0.07] bg-[#121420] p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-white font-mono truncate">
                  {inspectPkg.packageName}
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {categoryLabel(inspectPkg.category)} · Usuário ID {userId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectPkg(null)}
                className="text-xs text-slate-400 hover:text-white"
              >
                Fechar
              </button>
            </div>

            {inspectPkg.isEssential && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                <strong>Componente protegido:</strong> {inspectPkg.essentialReason}
              </div>
            )}

            <div className="space-y-1.5 text-xs border-t border-white/[0.06] pt-3">
              <div className="flex justify-between">
                <span className="text-slate-400">Versão:</span>
                <span className="font-mono text-slate-200">
                  {loadingInspect ? 'Carregando...' : inspectDetails?.versionName || 'N/D'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Version Code:</span>
                <span className="font-mono text-slate-200">{inspectDetails?.versionCode || '—'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Target SDK:</span>
                <span className="font-mono text-slate-200">{inspectDetails?.targetSdk || '—'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Instalador:</span>
                <span className="font-mono text-slate-200">{inspectDetails?.installer || 'Sistema / Sideload'}</span>
              </div>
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
    </div>
  );
};
