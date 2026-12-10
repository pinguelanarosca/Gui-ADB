import { Briefcase, Plus, RefreshCw, Trash2, UserCheck, Users } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { api } from '../api/client';
import { AndroidUser, InstalledApp } from '../types/adb';

interface UsersViewProps {
  serial: string | null;
  selectedUserId: number;
  onSelectUserId: (id: number) => void;
  onUsersChanged: () => void;
}

export const UsersView: React.FC<UsersViewProps> = ({
  serial,
  selectedUserId,
  onSelectUserId,
  onUsersChanged,
}) => {
  const [users, setUsers] = useState<AndroidUser[]>([]);
  const [userApps, setUserApps] = useState<InstalledApp[]>([]);
  const [inspectingUserId, setInspectingUserId] = useState<number>(selectedUserId);
  const [loading, setLoading] = useState(false);
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<'secondary' | 'managed'>('secondary');
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadUsers = async () => {
    if (!serial) return;
    setLoading(true);
    try {
      const res = await api.listUsers(serial);
      setUsers(res.users);
    } finally {
      setLoading(false);
    }
  };

  const loadAppsForUser = async (uid: number) => {
    if (!serial) return;
    setInspectingUserId(uid);
    const res = await api.listApps(serial, uid);
    setUserApps(res.apps.filter((a) => a.installedForUser));
  };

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
      setFeedback(err instanceof Error ? err.message : 'Erro ao criar usuário (pode exigir política do dispositivo).');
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

  const typeLabel = (t: AndroidUser['type']) => {
    switch (t) {
      case 'primary':
        return 'Principal (Dono)';
      case 'work':
        return 'Perfil de Trabalho';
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
        Conecte um dispositivo Android para gerenciar usuários, perfis de trabalho e segundo espaço.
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
              onChange={(e) => setNewType(e.target.value as 'secondary' | 'managed')}
              className="rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
            >
              <option value="secondary">Usuário Secundário</option>
              <option value="managed">Perfil Gerenciado (Trabalho)</option>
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

        <button
          type="button"
          onClick={() => void loadUsers()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Atualizar Perfis
        </button>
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
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#1B1F33] text-violet-400">
                      {u.type === 'work' ? <Briefcase className="h-5 w-5" /> : <Users className="h-5 w-5" />}
                    </div>
                    <div>
                      <div className="text-sm font-bold text-white">{u.name}</div>
                      <div className="text-xs text-slate-400">
                        ID <span className="font-mono text-slate-200">{u.id}</span> · {typeLabel(u.type)} ·{' '}
                        <span className={u.running ? 'text-emerald-400' : 'text-slate-500'}>
                          {u.running ? 'Ativo' : 'Parado'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {u.id !== 0 && (
                    <button
                      type="button"
                      onClick={() => void handleRemoveUser(u.id)}
                      aria-label={`Remover usuário ${u.name}`}
                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-400 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="mt-3 flex items-center gap-2">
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
                    {isSelected ? 'Perfil Ativo na Central' : 'Definir como Perfil Alvo'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Associated apps for inspected user */}
        <div className="lg:col-span-7 rounded-2xl border border-white/[0.07] bg-[#121420] p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-white">
              Aplicativos associados ao Usuário ID {inspectingUserId}
            </h3>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {userApps.length} pacote(s)
            </span>
          </div>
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
