import { Bookmark, Play, Plus, Star, Terminal, Trash2 } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { api } from '../api/client';
import { TerminalFavorite, TerminalHistoryEntry } from '../types/adb';
import { formatTimestamp } from '../utils/formatters';

interface TerminalViewProps {
  serial: string | null;
}

export const TerminalView: React.FC<TerminalViewProps> = ({ serial }) => {
  const [commandInput, setCommandInput] = useState('devices -l');
  const [history, setHistory] = useState<TerminalHistoryEntry[]>([]);
  const [favorites, setFavorites] = useState<TerminalFavorite[]>([]);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showAddFav, setShowAddFav] = useState(false);
  const [favName, setFavName] = useState('');
  const [favCategory, setFavCategory] = useState('Personalizado');

  const loadData = async () => {
    const res = await api.getTerminalData();
    setHistory(res.history);
    setFavorites(res.favorites);
  };

  useEffect(() => {
    void loadData();
  }, []);

  const runCommand = async (cmdOverride?: string) => {
    const cmd = (cmdOverride ?? commandInput).trim();
    if (!cmd) return;
    setExecuting(true);
    setError(null);
    try {
      const res = await api.executeTerminal(cmd, serial);
      setHistory((prev) => [res.entry, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao executar comando ADB.');
    } finally {
      setExecuting(false);
    }
  };

  const handleAddFavorite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!favName.trim() || !commandInput.trim()) return;
    setError(null);
    try {
      const res = await api.addTerminalFavorite({
        name: favName.trim(),
        command: commandInput.trim(),
        category: favCategory.trim() || 'Personalizado',
      });
      setFavorites(res.favorites);
      setFavName('');
      setShowAddFav(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar favorito.');
    }
  };

  const handleDeleteFavorite = async (id: string) => {
    const res = await api.removeTerminalFavorite(id);
    setFavorites(res.favorites);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* Left: Terminal Console + History Output */}
      <div className="lg:col-span-8 space-y-4">
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-violet-400" />
              Dispositivo alvo automático:{' '}
              <strong className="font-mono text-white">{serial || 'Global (sem -s)'}</strong>
            </span>
            <span>Execução direta sem shell · Operadores encadeados bloqueados</span>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runCommand();
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <div className="flex flex-1 min-w-[220px] items-center rounded-xl border border-white/10 bg-[#090A10] px-3 py-2">
              <span className="font-mono text-xs font-semibold text-violet-400 mr-2 select-none">adb</span>
              <input
                type="text"
                aria-label="Comando ADB"
                placeholder="Ex: shell getprop ro.build.version.release"
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                className="w-full bg-transparent font-mono text-xs text-white placeholder-slate-500 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={executing}
              className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {executing ? 'Executando...' : 'Executar'}
            </button>

            <button
              type="button"
              onClick={() => setShowAddFav(!showAddFav)}
              aria-label="Favoritar comando atual"
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2.5 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
            >
              <Star className="h-3.5 w-3.5 text-amber-400" />
              Favoritar
            </button>
          </form>

          {showAddFav && (
            <form onSubmit={handleAddFavorite} className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/[0.06]">
              <input
                type="text"
                required
                placeholder="Nome do favorito (ex: Ver bateria)"
                value={favName}
                onChange={(e) => setFavName(e.target.value)}
                className="flex-1 rounded-xl border border-white/10 bg-[#090A10] px-3 py-1.5 text-xs text-white"
              />
              <input
                type="text"
                placeholder="Categoria"
                value={favCategory}
                onChange={(e) => setFavCategory(e.target.value)}
                className="w-36 rounded-xl border border-white/10 bg-[#090A10] px-3 py-1.5 text-xs text-white"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1 rounded-xl bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
              >
                <Plus className="h-3.5 w-3.5" />
                Salvar Favorito
              </button>
            </form>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>

        {/* Execution Output History */}
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-white">Histórico do Terminal ({history.length})</h2>
            {history.length > 0 && (
              <button
                type="button"
                onClick={async () => {
                  await api.clearTerminalHistory();
                  setHistory([]);
                }}
                className="text-xs text-slate-400 hover:text-rose-400"
              >
                Limpar histórico
              </button>
            )}
          </div>

          <div className="space-y-3 max-h-[540px] overflow-y-auto">
            {history.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                Execute um comando ADB acima ou clique em um favorito ao lado.
              </div>
            ) : (
              history.map((item) => (
                <div key={item.id} className="rounded-xl border border-white/[0.06] bg-[#090A10] p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setCommandInput(item.command.replace(/^adb\s+/, ''))}
                      className="font-mono font-semibold text-violet-300 hover:text-violet-200 text-left"
                    >
                      $ {item.command}
                    </button>
                    <div className="flex items-center gap-3 text-slate-500 font-mono tabular-nums">
                      <span className={item.exitCode === 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        exit {item.exitCode}
                      </span>
                      <span>{item.durationMs} ms</span>
                      <span>{formatTimestamp(item.executedAt)}</span>
                    </div>
                  </div>
                  {(item.stdout || item.stderr) && (
                    <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-slate-300 leading-relaxed">
                      {item.stdout}
                      {item.stderr ? `\n[stderr]\n${item.stderr}` : ''}
                    </pre>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Right: Favorites */}
      <div className="lg:col-span-4 rounded-2xl border border-white/[0.07] bg-[#121420] p-4 space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <Bookmark className="h-4 w-4 text-amber-400" />
          Comandos Favoritos ({favorites.length})
        </div>
        <div className="space-y-2 max-h-[600px] overflow-y-auto">
          {favorites.map((fav) => (
            <div
              key={fav.id}
              className="rounded-xl border border-white/[0.06] bg-[#0B0C14] p-3 space-y-1.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-white">{fav.name}</div>
                  <div className="text-[11px] text-slate-500">{fav.category}</div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDeleteFavorite(fav.id)}
                  aria-label={`Remover favorito ${fav.name}`}
                  className="text-slate-500 hover:text-rose-400 p-1"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="font-mono text-[11px] text-violet-300 break-all">{fav.command}</div>
              {fav.description && <p className="text-[11px] text-slate-400">{fav.description}</p>}
              <div className="pt-1 flex gap-2">
                <button
                  type="button"
                  onClick={() => setCommandInput(fav.command.replace(/^adb\s+/, ''))}
                  className="rounded-lg border border-white/10 bg-[#181B2A] px-2.5 py-1 text-[11px] text-slate-200 hover:bg-[#22263A]"
                >
                  Carregar
                </button>
                <button
                  type="button"
                  onClick={() => void runCommand(fav.command)}
                  className="rounded-lg bg-violet-600/25 border border-violet-500/30 px-2.5 py-1 text-[11px] text-violet-200 hover:bg-violet-600/35"
                >
                  Executar agora
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
