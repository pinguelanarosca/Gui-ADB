import { RefreshCw, Search, ShieldCheck, ShieldOff, SlidersHorizontal } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { AppOpInfo, AppPermissionInfo, InstalledApp, OperationJob } from '../types/adb';

interface PermissionsViewProps {
  serial: string | null;
  userId: number;
  lastCompletedJob?: OperationJob | null;
  onJobEnqueued: () => void;
}

export const PermissionsView: React.FC<PermissionsViewProps> = ({
  serial,
  userId,
  lastCompletedJob,
  onJobEnqueued,
}) => {
  const [apps, setApps] = useState<InstalledApp[]>([]);
  const [appFilter, setAppFilter] = useState('');
  const [selectedPkg, setSelectedPkg] = useState<string>('');
  const [permissions, setPermissions] = useState<AppPermissionInfo[]>([]);
  const [appOps, setAppOps] = useState<AppOpInfo[]>([]);
  const [activeTab, setActiveTab] = useState<'permissions' | 'appops'>('permissions');
  const [permFilter, setPermFilter] = useState<'runtime' | 'all' | 'granted' | 'denied'>('runtime');
  const [loadingApps, setLoadingApps] = useState(false);
  const [loadingPerms, setLoadingPerms] = useState(false);
  const [appOpFeedback, setAppOpFeedback] = useState<string | null>(null);
  const [comparePkg, setComparePkg] = useState('');
  const [comparePerms, setComparePerms] = useState<AppPermissionInfo[]>([]);
  const lastReloadJobRef = useRef<string | null>(null);

  useEffect(() => {
    if (!serial) return;
    setLoadingApps(true);
    api
      .listApps(serial, userId)
      .then((res) => {
        const installed = res.apps.filter((a) => a.installedForUser);
        setApps(installed);
        if (installed.length > 0 && !selectedPkg) {
          const firstUserApp = installed.find((a) => a.category === 'user') || installed[0];
          setSelectedPkg(firstUserApp.packageName);
        }
      })
      .finally(() => setLoadingApps(false));
  }, [serial, userId]);

  const loadPermissionsAndOps = async (pkg: string) => {
    if (!serial || !pkg) return;
    setLoadingPerms(true);
    try {
      const [permRes, opsRes] = await Promise.all([
        api.getAppPermissions(serial, pkg),
        api.getAppOps(serial, pkg, userId).catch(() => ({ appops: [] as AppOpInfo[] })),
      ]);
      setPermissions(permRes.permissions);
      setAppOps(opsRes.appops);
    } finally {
      setLoadingPerms(false);
    }
  };

  useEffect(() => {
    if (selectedPkg) void loadPermissionsAndOps(selectedPkg);
  }, [selectedPkg, serial, userId]);

  useEffect(() => {
    if (!serial || !selectedPkg || !lastCompletedJob || lastCompletedJob.deviceSerial !== serial) return;
    if (lastCompletedJob.id === lastReloadJobRef.current) return;
    if (lastCompletedJob.type === 'permission_grant' || lastCompletedJob.type === 'permission_revoke') {
      lastReloadJobRef.current = lastCompletedJob.id;
      void loadPermissionsAndOps(selectedPkg);
    }
  }, [lastCompletedJob, serial, selectedPkg]);

  const filteredApps = useMemo(() => {
    const q = appFilter.trim().toLowerCase();
    return apps.filter((a) => !q || a.packageName.toLowerCase().includes(q));
  }, [apps, appFilter]);

  const runtimePerms = useMemo(() => permissions.filter((p) => p.isRuntime), [permissions]);

  useEffect(() => {
    if (!serial || !comparePkg) {
      setComparePerms([]);
      return;
    }
    api
      .getAppPermissions(serial, comparePkg)
      .then((res) => setComparePerms(res.permissions))
      .catch(() => setComparePerms([]));
  }, [serial, comparePkg]);

  const compareSummary = useMemo(() => {
    if (!comparePkg) return null;
    const aMap = new Map(permissions.map((p) => [p.shortName, p]));
    const bMap = new Map(comparePerms.map((p) => [p.shortName, p]));
    const shared: string[] = [];
    const onlyA: string[] = [];
    const onlyB: string[] = [];
    for (const k of aMap.keys()) {
      if (bMap.has(k)) shared.push(k);
      else onlyA.push(k);
    }
    for (const k of bMap.keys()) {
      if (!aMap.has(k)) onlyB.push(k);
    }
    return { shared: shared.sort(), onlyA: onlyA.sort(), onlyB: onlyB.sort() };
  }, [permissions, comparePerms, comparePkg]);

  const filteredPerms = useMemo(() => {
    return permissions.filter((p) => {
      if (permFilter === 'runtime') return p.isRuntime;
      if (permFilter === 'granted') return p.granted;
      if (permFilter === 'denied') return !p.granted;
      return true;
    });
  }, [permissions, permFilter]);

  const handleTogglePermission = async (perm: AppPermissionInfo) => {
    if (!serial || !selectedPkg) return;
    await api.enqueueOperation({
      title: `${perm.granted ? 'Revogar' : 'Conceder'} ${perm.shortName} em ${selectedPkg}`,
      type: perm.granted ? 'permission_revoke' : 'permission_grant',
      deviceSerial: serial,
      userId,
      destructive: false,
      items: [{ target: perm.name, params: { packageName: selectedPkg } }],
    });
    onJobEnqueued();
  };

  const handleBatchRuntime = async (grant: boolean) => {
    if (!serial || !selectedPkg) return;
    const targets = runtimePerms.filter((p) => (grant ? !p.granted : p.granted));
    if (targets.length === 0) return;
    await api.enqueueOperation({
      title: `${grant ? 'Conceder' : 'Revogar'} ${targets.length} permissão(ões) runtime em ${selectedPkg}`,
      type: grant ? 'permission_grant' : 'permission_revoke',
      deviceSerial: serial,
      userId,
      destructive: false,
      items: targets.map((p) => ({ target: p.name, params: { packageName: selectedPkg } })),
    });
    onJobEnqueued();
  };

  const handleChangeAppOp = async (
    op: string,
    mode: 'allow' | 'ignore' | 'deny' | 'default' | 'foreground',
  ) => {
    if (!serial || !selectedPkg) return;
    setAppOpFeedback(null);
    try {
      await api.setAppOp(serial, selectedPkg, op, mode, userId);
      setAppOpFeedback(`AppOp ${op} definido como "${mode}".`);
      await loadPermissionsAndOps(selectedPkg);
    } catch (err) {
      setAppOpFeedback(err instanceof Error ? err.message : `Falha ao alterar AppOp ${op}.`);
    }
  };

  if (!serial) {
    return (
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-8 text-center text-sm text-slate-400">
        Conecte um dispositivo Android para gerenciar permissões de aplicativos.
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* Left: App selector */}
      <div className="lg:col-span-4 rounded-2xl border border-white/[0.07] bg-[#121420] p-4 space-y-3">
        <div className="relative">
          <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
          <input
            type="text"
            placeholder="Filtrar aplicativo..."
            value={appFilter}
            onChange={(e) => setAppFilter(e.target.value)}
            className="w-full rounded-xl border border-white/10 bg-[#0B0C14] pl-8 pr-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
          />
        </div>
        <div className="max-h-[540px] overflow-y-auto space-y-1">
          {loadingApps ? (
            <div className="py-6 text-center text-xs text-slate-400">Carregando aplicativos...</div>
          ) : (
            filteredApps.map((app) => (
              <button
                key={app.packageName}
                type="button"
                onClick={() => setSelectedPkg(app.packageName)}
                className={`w-full rounded-xl px-3 py-2 text-left font-mono text-xs truncate transition-colors ${
                  selectedPkg === app.packageName
                    ? 'bg-violet-600/20 border border-violet-500/35 text-white'
                    : 'text-slate-400 hover:bg-white/[0.03] hover:text-slate-200 border border-transparent'
                }`}
              >
                {app.packageName}
              </button>
            ))
          )}
        </div>
      </div>

      {/* Right: Permissions & AppOps */}
      <div className="lg:col-span-8 rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white font-mono">{selectedPkg || 'Selecione um pacote'}</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Permissões em tempo de execução e modos <span className="font-mono">appops</span> para o usuário ID {userId}.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-xl bg-[#0B0C14] p-1 border border-white/[0.06]">
              <button
                type="button"
                onClick={() => setActiveTab('permissions')}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium ${
                  activeTab === 'permissions' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <ShieldCheck className="h-3 w-3" />
                Permissões ({permissions.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('appops')}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium ${
                  activeTab === 'appops' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <SlidersHorizontal className="h-3 w-3" />
                AppOps ({appOps.length})
              </button>
            </div>
            <button
              type="button"
              onClick={() => void loadPermissionsAndOps(selectedPkg)}
              className="rounded-xl border border-white/10 bg-[#181B2A] p-2 text-slate-300 hover:bg-[#22263A]"
              aria-label="Recarregar permissões"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingPerms ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {activeTab === 'permissions' && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex rounded-xl bg-[#0B0C14] p-1 border border-white/[0.06]">
                {(
                  [
                    ['runtime', 'Runtime'],
                    ['granted', 'Concedidas'],
                    ['denied', 'Negadas'],
                    ['all', 'Todas'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPermFilter(key)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium ${
                      permFilter === key ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {runtimePerms.length > 0 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleBatchRuntime(true)}
                    disabled={runtimePerms.every((p) => p.granted)}
                    className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
                  >
                    Conceder Todas Runtime
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleBatchRuntime(false)}
                    disabled={runtimePerms.every((p) => !p.granted)}
                    className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-40"
                  >
                    Revogar Todas Runtime
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.06] bg-[#0B0C14] p-2.5 text-xs">
              <span className="text-slate-400">Comparar permissões com:</span>
              <select
                aria-label="Comparar permissões com outro app"
                value={comparePkg}
                onChange={(e) => setComparePkg(e.target.value)}
                className="flex-1 min-w-[180px] rounded-lg border border-white/10 bg-[#121420] px-2.5 py-1 font-mono text-[11px] text-white"
              >
                <option value="">Nenhum (visualização simples)</option>
                {apps
                  .filter((a) => a.packageName !== selectedPkg)
                  .map((a) => (
                    <option key={a.packageName} value={a.packageName}>
                      {a.packageName}
                    </option>
                  ))}
              </select>
            </div>

            {compareSummary && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 rounded-xl border border-white/[0.06] bg-[#0B0C14] p-3 text-[11px]">
                <div>
                  <div className="font-semibold text-violet-300 mb-1">
                    Exclusivas ({compareSummary.onlyA.length})
                  </div>
                  <div className="max-h-24 overflow-y-auto font-mono text-slate-300 space-y-0.5">
                    {compareSummary.onlyA.map((s) => (
                      <div key={s} className="truncate">{s}</div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-emerald-300 mb-1">
                    Em Ambos ({compareSummary.shared.length})
                  </div>
                  <div className="max-h-24 overflow-y-auto font-mono text-slate-300 space-y-0.5">
                    {compareSummary.shared.map((s) => (
                      <div key={s} className="truncate">{s}</div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-sky-300 mb-1">
                    Apenas em {comparePkg.split('.').pop()} ({compareSummary.onlyB.length})
                  </div>
                  <div className="max-h-24 overflow-y-auto font-mono text-slate-300 space-y-0.5">
                    {compareSummary.onlyB.map((s) => (
                      <div key={s} className="truncate">{s}</div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="max-h-[480px] overflow-y-auto divide-y divide-white/[0.05]">
              {filteredPerms.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  {loadingPerms ? 'Inspecionando dumpsys package...' : 'Nenhuma permissão encontrada neste filtro.'}
                </div>
              ) : (
                filteredPerms.map((perm) => (
                  <div key={perm.name} className="flex items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-white">{perm.shortName}</span>
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                            perm.isRuntime
                              ? 'bg-sky-500/15 text-sky-300 border border-sky-500/25'
                              : 'bg-slate-700/40 text-slate-400 border border-white/10'
                          }`}
                        >
                          {perm.isRuntime ? 'Runtime' : 'Instalação (Imutável)'}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">{perm.name}</div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span
                        className={`text-xs font-medium ${
                          perm.granted ? 'text-emerald-400' : 'text-slate-500'
                        }`}
                      >
                        {perm.granted ? 'Concedida' : 'Negada'}
                      </span>
                      {perm.isRuntime ? (
                        <button
                          type="button"
                          onClick={() => void handleTogglePermission(perm)}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                            perm.granted
                              ? 'bg-rose-600/20 text-rose-300 border border-rose-500/30 hover:bg-rose-600/30'
                              : 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-600/30'
                          }`}
                        >
                          {perm.granted ? <ShieldOff className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                          {perm.granted ? 'Revogar' : 'Conceder'}
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-500">Somente leitura</span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {activeTab === 'appops' && (
          <div className="space-y-3">
            {appOpFeedback && (
              <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 px-3 py-2 text-xs text-violet-200">
                {appOpFeedback}
              </div>
            )}
            <div className="max-h-[480px] overflow-y-auto divide-y divide-white/[0.05]">
              {appOps.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  {loadingPerms ? 'Consultando cmd appops get...' : 'Nenhuma entrada AppOps retornada para este pacote.'}
                </div>
              ) : (
                appOps.map((item) => (
                  <div key={item.op} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-xs">
                    <div className="min-w-0">
                      <div className="font-mono font-semibold text-white">{item.op}</div>
                      <div className="text-[11px] font-mono text-slate-500 truncate max-w-md">{item.rawLine}</div>
                    </div>
                    <select
                      aria-label={`Modo AppOp ${item.op}`}
                      value={item.mode}
                      onChange={(e) =>
                        void handleChangeAppOp(
                          item.op,
                          e.target.value as 'allow' | 'ignore' | 'deny' | 'default' | 'foreground',
                        )
                      }
                      className="rounded-lg border border-white/10 bg-[#0B0C14] px-2.5 py-1.5 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
                    >
                      <option value="allow">allow</option>
                      <option value="foreground">foreground</option>
                      <option value="ignore">ignore</option>
                      <option value="deny">deny</option>
                      <option value="default">default</option>
                    </select>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

