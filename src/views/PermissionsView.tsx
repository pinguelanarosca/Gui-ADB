import { RefreshCw, Search, ShieldCheck, ShieldOff } from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { AppPermissionInfo, InstalledApp } from '../types/adb';

interface PermissionsViewProps {
  serial: string | null;
  userId: number;
  onJobEnqueued: () => void;
}

export const PermissionsView: React.FC<PermissionsViewProps> = ({ serial, userId, onJobEnqueued }) => {
  const [apps, setApps] = useState<InstalledApp[]>([]);
  const [appFilter, setAppFilter] = useState('');
  const [selectedPkg, setSelectedPkg] = useState<string>('');
  const [permissions, setPermissions] = useState<AppPermissionInfo[]>([]);
  const [permFilter, setPermFilter] = useState<'runtime' | 'all' | 'granted' | 'denied'>('runtime');
  const [loadingApps, setLoadingApps] = useState(false);
  const [loadingPerms, setLoadingPerms] = useState(false);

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

  const loadPermissions = async (pkg: string) => {
    if (!serial || !pkg) return;
    setLoadingPerms(true);
    try {
      const res = await api.getAppPermissions(serial, pkg);
      setPermissions(res.permissions);
    } finally {
      setLoadingPerms(false);
    }
  };

  useEffect(() => {
    if (selectedPkg) void loadPermissions(selectedPkg);
  }, [selectedPkg, serial]);

  const filteredApps = useMemo(() => {
    const q = appFilter.trim().toLowerCase();
    return apps.filter((a) => !q || a.packageName.toLowerCase().includes(q));
  }, [apps, appFilter]);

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
    setTimeout(() => void loadPermissions(selectedPkg), 900);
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

      {/* Right: Permissions list */}
      <div className="lg:col-span-8 rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white font-mono">{selectedPkg || 'Selecione um pacote'}</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Permissões em tempo de execução (runtime) podem ser concedidas ou revogadas via ADB para o usuário ID {userId}.
            </p>
          </div>
          <div className="flex items-center gap-2">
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
            <button
              type="button"
              onClick={() => void loadPermissions(selectedPkg)}
              className="rounded-xl border border-white/10 bg-[#181B2A] p-2 text-slate-300 hover:bg-[#22263A]"
              aria-label="Recarregar permissões"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingPerms ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="max-h-[480px] overflow-y-auto divide-y divide-white/[0.05]">
          {filteredPerms.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">
              {loadingPerms ? 'Inspecionando dumpsys package...' : 'Nenhuma permissão encontrada neste filtro.'}
            </div>
          ) : (
            filteredPerms.map((perm) => (
              <div key={perm.name} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">{perm.shortName}</div>
                  <div className="text-[11px] font-mono text-slate-500 truncate">{perm.name}</div>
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
                    <span className="text-[11px] text-slate-500">Instalação</span>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
