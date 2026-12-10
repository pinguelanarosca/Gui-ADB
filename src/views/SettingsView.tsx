import {
  AlertTriangle,
  CheckCircle2,
  DownloadCloud,
  GitBranch,
  GitCommit,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  Terminal,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { api } from '../api/client';
import { AppSettings, UpdaterStatus } from '../types/adb';
import { formatTimestamp, translateUpdaterPhase } from '../utils/formatters';

interface SettingsViewProps {
  updaterStatus: UpdaterStatus | null;
  onRefreshUpdater: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ updaterStatus, onRefreshUpdater }) => {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api.getSettings().then((res) => setSettings(res.settings));
  }, []);

  const handleSaveAll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSavingSettings(true);
    setFeedback(null);
    try {
      const res = await api.updateSettings(settings);
      setSettings(res.settings);
      setFeedback({ ok: true, text: 'Configurações e preferências do atualizador salvas com sucesso.' });
      onRefreshUpdater();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Erro ao salvar configurações.' });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleCheckNow = async () => {
    setCheckingUpdate(true);
    setFeedback(null);
    try {
      await api.checkUpdates();
      onRefreshUpdater();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Falha ao verificar atualizações.' });
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleApplyUpdate = async () => {
    setApplyingUpdate(true);
    setFeedback(null);
    try {
      const res = await api.applyUpdate();
      setFeedback({
        ok: res.status.phase !== 'error' && res.status.phase !== 'rolled_back',
        text: res.status.statusMessage,
      });
      onRefreshUpdater();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Erro ao instalar atualização.' });
    } finally {
      setApplyingUpdate(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Section 19: Autonomous Git Auto-Updater */}
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/15 text-violet-400">
              <GitBranch className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">
                Atualizador Automático Integrado via Git
              </h2>
              <p className="text-xs text-slate-400">
                Pipeline autônomo: detectar → baixar em staging → atualizar dependências → compilar → validar → instalar → reiniciar com rollback automático.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={checkingUpdate || applyingUpdate}
              onClick={handleCheckNow}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-[#22263A] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin text-violet-400' : ''}`} />
              Verificar agora
            </button>
            {updaterStatus?.hasUpdate && (
              <button
                type="button"
                disabled={applyingUpdate}
                onClick={handleApplyUpdate}
                className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
              >
                <DownloadCloud className="h-3.5 w-3.5" />
                {applyingUpdate ? 'Atualizando...' : 'Instalar e Reiniciar'}
              </button>
            )}
          </div>
        </div>

        {/* Metrics Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="rounded-xl bg-[#0B0C14] border border-white/[0.05] p-3">
            <div className="text-slate-400">Versão instalada</div>
            <div className="mt-1 font-mono font-bold text-white text-sm tabular-nums">
              v{updaterStatus?.installedVersion || '1.0.0'}
            </div>
          </div>
          <div className="rounded-xl bg-[#0B0C14] border border-white/[0.05] p-3">
            <div className="text-slate-400">Commit atual</div>
            <div className="mt-1 font-mono font-bold text-violet-300 text-sm flex items-center gap-1.5">
              <GitCommit className="h-3.5 w-3.5" />
              {updaterStatus?.currentShortCommit || '—'}
            </div>
          </div>
          <div className="rounded-xl bg-[#0B0C14] border border-white/[0.05] p-3">
            <div className="text-slate-400">Última verificação</div>
            <div className="mt-1 font-mono text-slate-200 text-xs tabular-nums">
              {formatTimestamp(updaterStatus?.lastCheckedAt)}
            </div>
          </div>
          <div className="rounded-xl bg-[#0B0C14] border border-white/[0.05] p-3">
            <div className="text-slate-400">Status da atualização</div>
            <div
              className={`mt-1 font-semibold text-xs ${
                updaterStatus?.phase === 'error' || updaterStatus?.phase === 'rolled_back'
                  ? 'text-rose-400'
                  : updaterStatus?.phase === 'up_to_date'
                    ? 'text-emerald-400'
                    : 'text-violet-300'
              }`}
            >
              {translateUpdaterPhase(updaterStatus?.phase || 'idle')}
            </div>
          </div>
        </div>

        {/* Real-time Progress Bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-300">{updaterStatus?.statusMessage || 'Pronto'}</span>
            <span className="font-mono tabular-nums text-slate-400">{updaterStatus?.progress ?? 0}%</span>
          </div>
          <div className="h-2 w-full rounded-full bg-[#0B0C14] overflow-hidden">
            <div
              className={`h-full transition-all ${
                updaterStatus?.phase === 'error'
                  ? 'bg-rose-500'
                  : updaterStatus?.phase === 'rolled_back'
                    ? 'bg-amber-500'
                    : 'bg-violet-500'
              }`}
              style={{ width: `${updaterStatus?.progress ?? 0}%` }}
            />
          </div>
        </div>

        {updaterStatus?.isDirtyWorkingTree && (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              <strong>Proteção ativa:</strong> Foram detectadas alterações locais não versionadas ({updaterStatus.dirtyFiles.length} arquivo(s)). O atualizador não sobrescreverá seus arquivos locais silenciosamente.
            </div>
          </div>
        )}

        {/* Changelog when update available */}
        {updaterStatus && updaterStatus.changelog.length > 0 && (
          <div className="rounded-xl border border-white/[0.06] bg-[#0B0C14] p-3.5 space-y-2">
            <div className="text-xs font-semibold text-white">
              Changelog pendente ({updaterStatus.changelog.length} commit(s))
            </div>
            <div className="max-h-40 overflow-y-auto space-y-1.5 text-xs">
              {updaterStatus.changelog.map((c) => (
                <div key={c.hash} className="flex items-center justify-between gap-3">
                  <span className="truncate text-slate-200">
                    <span className="font-mono text-violet-400 mr-2">{c.shortHash}</span>
                    {c.subject}
                  </span>
                  <span className="text-[11px] font-mono text-slate-500 shrink-0">{c.date}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Update History */}
        {updaterStatus && updaterStatus.history.length > 0 && (
          <div className="space-y-2">
            <div className="text-xs font-semibold text-white">Histórico de Atualizações</div>
            <div className="max-h-44 overflow-y-auto space-y-1.5 text-xs">
              {updaterStatus.history.map((h) => (
                <div
                  key={h.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#0B0C14] px-3 py-2"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {h.status === 'success' ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <RotateCcw className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                    )}
                    <span className="text-slate-200 truncate">{h.message}</span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-500 shrink-0">
                    {h.fromCommit.slice(0, 7)} → {h.toCommit.slice(0, 7)} · {formatTimestamp(h.timestamp)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* App & Updater Configuration Form */}
      {settings && (
        <form onSubmit={handleSaveAll} className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-5">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Settings className="h-4 w-4 text-violet-400" />
            Preferências Locais & Repositório de Atualização
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <label className="flex items-center justify-between gap-3 rounded-xl bg-[#0B0C14] p-3.5 border border-white/[0.05] cursor-pointer">
              <div>
                <div className="font-semibold text-white">Atualizações automáticas via Git</div>
                <div className="text-slate-400 mt-0.5">
                  Verifica na inicialização e periodicamente em segundo plano
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.updater.autoUpdateEnabled}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    updater: { ...settings.updater, autoUpdateEnabled: e.target.checked },
                  })
                }
                className="h-4 w-4 accent-violet-600"
              />
            </label>

            <label className="flex items-center justify-between gap-3 rounded-xl bg-[#0B0C14] p-3.5 border border-white/[0.05] cursor-pointer">
              <div>
                <div className="font-semibold text-white">Proteger componentes críticos do Android</div>
                <div className="text-slate-400 mt-0.5">
                  Impede remoção acidental de SystemUI, Settings, GMS e launchers
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.protectEssentialPackages}
                onChange={(e) =>
                  setSettings({ ...settings, protectEssentialPackages: e.target.checked })
                }
                className="h-4 w-4 accent-violet-600"
              />
            </label>

            <div>
              <label htmlFor="upd-repo" className="block text-slate-400 mb-1">
                Repositório Git configurado
              </label>
              <input
                id="upd-repo"
                type="text"
                placeholder="https://github.com/pinguelanarosca/Gui-ADB.git"
                value={settings.updater.repoUrl}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    updater: { ...settings.updater, repoUrl: e.target.value },
                  })
                }
                className="w-full rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-white focus:border-violet-500 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="upd-branch" className="block text-slate-400 mb-1">
                  Branch
                </label>
                <input
                  id="upd-branch"
                  type="text"
                  value={settings.updater.branch}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      updater: { ...settings.updater, branch: e.target.value },
                    })
                  }
                  className="w-full rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-white focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="upd-interval" className="block text-slate-400 mb-1">
                  Intervalo (min)
                </label>
                <input
                  id="upd-interval"
                  type="number"
                  min={1}
                  max={1440}
                  value={settings.updater.checkIntervalMinutes}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      updater: { ...settings.updater, checkIntervalMinutes: Number(e.target.value) || 30 },
                    })
                  }
                  className="w-full rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-white focus:border-violet-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="export-dir" className="block text-slate-400 mb-1">
                Diretório padrão de exportação (APKs e gravações)
              </label>
              <input
                id="export-dir"
                type="text"
                value={settings.defaultExportDir}
                onChange={(e) => setSettings({ ...settings, defaultExportDir: e.target.value })}
                className="w-full rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-white focus:border-violet-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="refresh-sec" className="block text-slate-400 mb-1">
                Intervalo de atualização de dispositivos (seg)
              </label>
              <input
                id="refresh-sec"
                type="number"
                min={3}
                max={120}
                value={settings.refreshIntervalSeconds}
                onChange={(e) => setSettings({ ...settings, refreshIntervalSeconds: Number(e.target.value) || 10 })}
                className="w-full rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-white focus:border-violet-500 focus:outline-none"
              />
            </div>
          </div>

          {feedback && (
            <div
              className={`rounded-xl border px-4 py-2.5 text-xs ${
                feedback.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
              }`}
            >
              {feedback.text}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingSettings}
              className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {savingSettings ? 'Salvando...' : 'Salvar Configurações'}
            </button>
          </div>
        </form>
      )}

      {/* Ubuntu Desktop Integration Card */}
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <Terminal className="h-4 w-4 text-sky-400" />
          Instalador & Desinstalador Automático (Ubuntu)
        </div>
        <p className="text-xs text-slate-400 leading-relaxed">
          O instalador instala automaticamente todas as dependências (<span className="font-mono">adb</span>, <span className="font-mono">scrcpy</span>, <span className="font-mono">git</span>, <span className="font-mono">Node.js 20.19+ / 22.12+</span>), regras USB <span className="font-mono">udev</span>, atalho <span className="font-mono">.desktop</span> no menu, serviço em segundo plano via <span className="font-mono">systemd --user</span> na porta <span className="font-mono">127.0.0.1:3040</span> (sem terminal aberto) e configura atualizações via <span className="font-mono">pinguelanarosca/Gui-ADB</span>:
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <div className="text-[11px] font-medium text-slate-400 mb-1">Instalar tudo e deixar pronto para uso:</div>
            <pre className="rounded-xl bg-[#090A10] border border-white/[0.06] p-3 font-mono text-xs text-violet-300 overflow-x-auto">
              bash install.sh
            </pre>
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-400 mb-1">Desinstalar e limpar tudo (ou use <span className="font-mono">--keep-data</span>):</div>
            <pre className="rounded-xl bg-[#090A10] border border-white/[0.06] p-3 font-mono text-xs text-rose-300 overflow-x-auto">
              bash uninstall.sh
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
};
