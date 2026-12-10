import {
  ArrowRightLeft,
  Briefcase,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Shield,
  Square,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { AndroidUser, DeviceCapabilities, InstalledApp } from '../types/adb';

interface UsersViewProps {
  serial: string | null;
  selectedUserId: number;
  capabilities?: DeviceCapabilities | null;
  onSelectUserId: (id: number) => void;
  onUsersChanged: () => void;
}

export const UsersView: React.FC<UsersViewProps> = ({
  serial,
  selectedUserId,
  capabilities,
  onSelectUserId,
  onUsersChanged,
}) => {
  const [users, setUsers] = useState<AndroidUser[]>([]);
  const [currentUserId, setCurrentUserId] = useState<number | null>(null);
  const [maxUsers, setMaxUsers] = useState<number | null>(null);
  const [userApps, setUserApps] = useState<InstalledApp[]>([]);
  const [inspectingUserId, setInspectingUserId] = useState<number>(selectedUserId);
  const [compareUserId, setCompareUserId] = useState<number | null>(null);
  const [compareApps, setCompareApps] = useState<InstalledApp[]>([]);
  const [appsNotice, setAppsNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyUserId, setBusyUserId] = useState<number | null>(null);
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<'secondary' | 'managed' | 'restricted' | 'private'>('secondary');
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadUsers = async () => {
    if (!serial) return;
    setLoading(true);
    try {
      const res = await api.listUsers(serial);
      setUsers(res.users);
      setCurrentUserId(res.currentUserId ?? null);
      setMaxUsers(res.maxUsers ?? capabilities?.maxUsers ?? null);
    } finally {
      setLoading(false);
    }
  };

  const loadAppsForUser = async (uid: number) => {
    if (!serial) return;
    setInspectingUserId(uid);
    setAppsNotice(null);
    try {
      const res = await api.listApps(serial, uid);
      const installed = res.apps.filter((a) => a.installedForUser);
      setUserApps(installed);
      if (installed.length === 0) {
        setAppsNotice(
          `Nenhum pacote retornado para o Usuário ID ${uid}. Perfis parados, restritos ou Espaço Privado bloqueado podem exigir desbloqueio/inicialização no aparelho.`,
        );
      }
    } catch (err) {
      setUserApps([]);
      setAppsNotice(
        err instanceof Error
          ? err.message
          : `Permissão negada ou perfil ID ${uid} indisponível para listagem via ADB.`,
      );
    }
  };

  const loadComparisonApps = async (uid: number | null) => {
    setCompareUserId(uid);
    if (!serial || uid === null) {
      setCompareApps([]);
      return;
    }
    try {
      const res = await api.listApps(serial, uid);
      setCompareApps(res.apps.filter((a) => a.installedForUser));
    } catch {
      setCompareApps([]);
    }
  };

  const comparison = useMemo(() => {
    if (compareUserId === null) return null;
    const a = new Set(userApps.map((x) => x.packageName));
    const b = new Set(compareApps.map((x) => x.packageName));
    const both: string[] = [];
    const onlyA: string[] = [];
    const onlyB: string[] = [];
    for (const p of a) {
      if (b.has(p)) both.push(p);
      else onlyA.push(p);
    }
    for (const p of b) {
      if (!a.has(p)) onlyB.push(p);
    }
    return { both: both.sort(), onlyA: onlyA.sort(), onlyB: onlyB.sort() };
  }, [userApps, compareApps, compareUserId]);

  useEffect(() => {
    void loadUsers();
    void loadAppsForUser(selectedUserId);
  }, [serial]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serial || !newName.trim()) return;
    setFeedback(null);
    try {
      const res = await api.createUser(serial, newName.trim(), newType);
      setFeedback(res.output || 'Usuário criado.');
      setNewName('');
      await loadUsers();
      onUsersChanged();
    } catch (err) {
      setFeedback(
        err instanceof Error ? err.message : 'Erro ao criar usuário (pode exigir política do dispositivo).',
      );
    }
  };

  const handleUserLifecycle = async (uid: number, action: 'switch' | 'start' | 'stop') => {
    if (!serial) return;
    setBusyUserId(uid);
    setFeedback(null);
    try {
      const res =
        action === 'switch'
          ? await api.switchUser(serial, uid)
          : action === 'start'
            ? await api.startUser(serial, uid)
            : await api.stopUser(serial, uid);
      setFeedback(res.output || `Ação "${action}" aplicada ao usuário ${uid}.`);
      await loadUsers();
      onUsersChanged();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : `Erro ao executar ${action} no usuário ${uid}.`);
    } finally {
      setBusyUserId(null);
    }
  };

  const handleRemoveUser = async (uid: number) => {
    if (!serial || uid === 0) return;
    setFeedback(null);
    try {
      const res = await api.removeUser(serial, uid);
      setFeedback(res.output || `Usuário ${uid} removido.`);
      await loadUsers();
      onUsersChanged();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Erro ao remover usuário.');
    }
  };

  const typeLabel = (u: AndroidUser) => {
    switch (u.type) {
      case 'primary':
        return 'Principal (Dono)';
      case 'work':
        return 'Perfil de Trabalho';
      case 'private':
        return 'Espaço Privado (Android 15+)';
      case 'restricted':
        return 'Perfil Restrito';
      case 'clone':
        return 'Segundo Espaço / App Clone';
      case 'guest':
        return 'Convidado';
      default:
        return 'Usuário Secundário';
    }
  };

  if (!serial) {
    return (
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-8 text-center text-sm text-slate-400">
        Conecte um dispositivo Android para gerenciar usuários, perfis de trabalho, espaço privado e segundo espaço.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Create user / profile bar */}
      <form
        onSubmit={handleCreateUser}
        className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#121420] p-4"
      >
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="new-user-name" className="block text-[11px] text-slate-400 mb-1">
              Nome do novo perfil / usuário
            </label>
            <input
              id="new-user-name"
              type="text"
              placeholder="Ex: Trabalho ou Segundo Espaço"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="w-60 rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="new-user-type" className="block text-[11px] text-slate-400 mb-1">
              Tipo
            </label>
            <select
              id="new-user-type"
              value={newType}
              onChange={(e) =>
                setNewType(e.target.value as 'secondary' | 'managed' | 'restricted' | 'private')
              }
              className="rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
            >
              <option value="secondary">Usuário Secundário</option>
              <option value="managed">Perfil Gerenciado (Trabalho)</option>
              <option value="restricted">Perfil Restrito</option>
              <option value="private" disabled={capabilities ? !capabilities.supportsPrivateSpace : false}>
                Espaço Privado (Android 15+)
                {capabilities && !capabilities.supportsPrivateSpace ? ' — Indisponível neste SDK' : ''}
              </option>
            </select>
          </div>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500"
          >
            <Plus className="h-3.5 w-3.5" />
            Criar Usuário
          </button>
        </div>

        <div className="flex items-center gap-3">
          {maxUsers !== null && (
            <span className="text-xs font-mono text-slate-400">
              Perfis: <strong className="text-slate-200">{users.length}/{maxUsers}</strong>
              {currentUserId !== null && (
                <>
                  {' · '}Foreground: <strong className="text-emerald-300">ID {currentUserId}</strong>
                </>
              )}
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadUsers()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar Perfis
          </button>
        </div>
      </form>

      {feedback && (
        <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 px-4 py-2.5 text-xs font-mono text-violet-200">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Users list */}
        <div className="lg:col-span-5 space-y-3">
          {users.map((u) => {
            const isSelected = u.id === selectedUserId;
            const isInspecting = u.id === inspectingUserId;
            const isCurrent = Boolean(u.isCurrent || currentUserId === u.id);
            const busy = busyUserId === u.id;
            return (
              <div
                key={u.id}
                className={`rounded-2xl border p-4 transition-colors ${
                  isInspecting
                    ? 'border-violet-500/45 bg-[#16192B]'
                    : 'border-white/[0.07] bg-[#121420]'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#1B1F33] text-violet-400 shrink-0">
                      {u.type === 'work' ? (
                        <Briefcase className="h-5 w-5" />
                      ) : u.type === 'private' ? (
                        <Lock className="h-5 w-5 text-amber-400" />
                      ) : u.type === 'restricted' ? (
                        <Shield className="h-5 w-5 text-sky-400" />
                      ) : (
                        <Users className="h-5 w-5" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-white truncate">{u.name}</span>
                        {isCurrent && (
                          <span className="text-[11px] font-semibold text-emerald-400">Em foco</span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400">
                        ID <span className="font-mono text-slate-200">{u.id}</span> · {typeLabel(u)} ·{' '}
                        <span className={u.running ? 'text-emerald-400' : 'text-slate-500'}>
                          {u.running ? 'Ativo' : 'Parado'}
                        </span>
                      </div>
                      {(u.userTypeString || (u.flagLabels && u.flagLabels.length > 0)) && (
                        <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                          {u.userTypeString ? `${u.userTypeString}` : ''}
                          {u.flagLabels && u.flagLabels.length > 0 ? ` [${u.flagLabels.join(', ')}]` : ''}
                        </div>
                      )}
                    </div>
                  </div>

                  {u.id !== 0 && (
                    <button
                      type="button"
                      onClick={() => void handleRemoveUser(u.id)}
                      aria-label={`Remover usuário ${u.name}`}
                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-400 hover:bg-rose-500/20 shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void loadAppsForUser(u.id)}
                    className="rounded-lg border border-white/10 bg-[#181B2A] px-3 py-1.5 text-xs text-slate-200 hover:bg-[#22263A]"
                  >
                    Ver Aplicativos
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectUserId(u.id)}
                    className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium ${
                      isSelected
                        ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/30'
                        : 'bg-violet-600 text-white hover:bg-violet-500'
                    }`}
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    {isSelected ? 'Alvo na Central' : 'Definir Alvo'}
                  </button>
                  {u.type !== 'work' && u.type !== 'private' && !isCurrent && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleUserLifecycle(u.id, 'switch')}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#181B2A] px-2.5 py-1.5 text-[11px] text-sky-300 hover:bg-[#22263A] disabled:opacity-40"
                    >
                      <ArrowRightLeft className="h-3 w-3" />
                      Alternar
                    </button>
                  )}
                  {!u.running && u.id !== 0 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleUserLifecycle(u.id, 'start')}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#181B2A] px-2.5 py-1.5 text-[11px] text-emerald-300 hover:bg-[#22263A] disabled:opacity-40"
                    >
                      <Play className="h-3 w-3" />
                      Iniciar
                    </button>
                  )}
                  {u.running && u.id !== 0 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleUserLifecycle(u.id, 'stop')}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#181B2A] px-2.5 py-1.5 text-[11px] text-amber-300 hover:bg-[#22263A] disabled:opacity-40"
                    >
                      <Square className="h-3 w-3" />
                      Parar
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Associated apps + Profile Comparison for inspected user */}
        <div className="lg:col-span-7 rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-white">
              Aplicativos associados ao Usuário ID {inspectingUserId}
            </h3>
            <div className="flex items-center gap-2">
              {users.length > 1 && (
                <select
                  aria-label="Comparar aplicativos com outro perfil"
                  value={compareUserId ?? ''}
                  onChange={(e) => {
                    const v = e.target.value;
                    void loadComparisonApps(v === '' ? null : Number(v));
                  }}
                  className="rounded-lg border border-white/10 bg-[#0B0C14] px-2.5 py-1 text-[11px] font-mono text-white"
                >
                  <option value="">Comparar com outro perfil...</option>
                  {users
                    .filter((u) => u.id !== inspectingUserId)
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        Comparar vs ID {u.id} ({u.name})
                      </option>
                    ))}
                </select>
              )}
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {userApps.length} pacote(s)
              </span>
            </div>
          </div>

          {appsNotice && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              {appsNotice}
            </div>
          )}

          {comparison && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 rounded-xl border border-white/[0.06] bg-[#0B0C14] p-3 text-[11px]">
              <div>
                <div className="font-semibold text-violet-300 mb-1">
                  Apenas ID {inspectingUserId} ({comparison.onlyA.length})
                </div>
                <div className="max-h-28 overflow-y-auto font-mono text-slate-300 space-y-0.5">
                  {comparison.onlyA.slice(0, 40).map((p) => (
                    <div key={p} className="truncate">{p}</div>
                  ))}
                </div>
              </div>
              <div>
                <div className="font-semibold text-emerald-300 mb-1">
                  Em Ambos ({comparison.both.length})
                </div>
                <div className="max-h-28 overflow-y-auto font-mono text-slate-300 space-y-0.5">
                  {comparison.both.slice(0, 40).map((p) => (
                    <div key={p} className="truncate">{p}</div>
                  ))}
                </div>
              </div>
              <div>
                <div className="font-semibold text-sky-300 mb-1">
                  Apenas ID {compareUserId} ({comparison.onlyB.length})
                </div>
                <div className="max-h-28 overflow-y-auto font-mono text-slate-300 space-y-0.5">
                  {comparison.onlyB.slice(0, 40).map((p) => (
                    <div key={p} className="truncate">{p}</div>
                  ))}
                </div>
              </div>
            </div>
          )}

          <div className="max-h-[460px] overflow-y-auto divide-y divide-white/[0.05] text-xs">
            {userApps.map((app) => (
              <div key={app.packageName} className="flex items-center justify-between py-2 gap-3">
                <span className="font-mono text-slate-200 truncate">{app.packageName}</span>
                <span className="text-[11px] text-slate-400 shrink-0">
                  {app.isSystem ? 'Sistema' : 'Usuário'} · {app.enabled ? 'Ativo' : 'Desativado'}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

