import { Globe, Monitor, Power, RefreshCw, RotateCcw, Sliders } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { api } from '../api/client';
import { ConfirmBatchModal } from '../components/ConfirmBatchModal';
import { AdvancedSettingsSnapshot } from '../types/adb';

interface AdvancedSettingsViewProps {
  serial: string | null;
  userId: number;
  onJobEnqueued: () => void;
}

export const AdvancedSettingsView: React.FC<AdvancedSettingsViewProps> = ({
  serial,
  userId,
  onJobEnqueued,
}) => {
  const [snapshot, setSnapshot] = useState<AdvancedSettingsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [densityInput, setDensityInput] = useState('');
  const [sizeInput, setSizeInput] = useState('');
  const [dnsMode, setDnsMode] = useState('off');
  const [dnsHostname, setDnsHostname] = useState('');
  const [rebootConfirmMode, setRebootConfirmMode] = useState<string | null>(null);

  const loadSettings = async () => {
    if (!serial) return;
    setLoading(true);
    try {
      const res = await api.getAdvancedSettings(serial);
      setSnapshot(res.settings);
      setDnsMode(res.settings.privateDnsMode || 'off');
      setDnsHostname(res.settings.privateDnsSpecifier || '');
      setDensityInput(res.settings.wmDensityOverride || '');
      setSizeInput(res.settings.wmSizeOverride || '');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSettings();
  }, [serial]);

  const applySetting = async (
    title: string,
    namespace: 'system' | 'secure' | 'global' | 'wm',
    key: string,
    value: string,
    previousValue: string | null,
  ) => {
    if (!serial) return;
    await api.enqueueOperation({
      title,
      type: 'setting_update',
      deviceSerial: serial,
      userId,
      destructive: false,
      items: [{ target: key, params: { namespace, key, value, previousValue } }],
    });
    onJobEnqueued();
    setTimeout(() => void loadSettings(), 900);
  };

  const handleReboot = async () => {
    if (!serial || !rebootConfirmMode) return;
    await api.enqueueOperation({
      title: `Reiniciar dispositivo (${rebootConfirmMode})`,
      type: 'device_reboot',
      deviceSerial: serial,
      userId,
      destructive: true,
      items: [{ target: rebootConfirmMode, params: { mode: rebootConfirmMode } }],
    });
    setRebootConfirmMode(null);
    onJobEnqueued();
  };

  if (!serial) {
    return (
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-8 text-center text-sm text-slate-400">
        Conecte um dispositivo Android para ajustar configurações avançadas via ADB.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <p className="text-xs text-slate-400">
          Todas as alterações salvam o valor anterior no histórico para permitir reversão posterior.
        </p>
        <button
          type="button"
          onClick={() => void loadSettings()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Ler Valores Atuais
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Animation Scales */}
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Sliders className="h-4 w-4 text-violet-400" />
            Escalas de Animação do Sistema
          </div>

          {(
            [
              ['Escala de animação da janela', 'window_animation_scale', snapshot?.windowAnimationScale],
              ['Escala de animação de transição', 'transition_animation_scale', snapshot?.transitionAnimationScale],
              ['Escala de duração do Animator', 'animator_duration_scale', snapshot?.animatorDurationScale],
            ] as const
          ).map(([label, key, current]) => (
            <div key={key} className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <div className="text-slate-200 font-medium">{label}</div>
                <div className="text-[11px] font-mono text-slate-500">Atual: {current ?? '1.0'}x</div>
              </div>
              <div className="flex items-center gap-1">
                {['0', '0.5', '1', '1.5'].map((val) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => void applySetting(`Ajustar ${key} para ${val}x`, 'global', key, val, current ?? '1')}
                    className={`rounded-lg px-2.5 py-1 font-mono text-xs transition-colors ${
                      current === val || (val === '1' && current === '1.0')
                        ? 'bg-violet-600 text-white'
                        : 'bg-[#181B2A] text-slate-300 hover:bg-[#22263A]'
                    }`}
                  >
                    {val}x
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* Display DPI & Resolution */}
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Monitor className="h-4 w-4 text-sky-400" />
            Tela, DPI e Resolução (<span className="font-mono text-xs">wm</span>)
          </div>

          <div className="space-y-2 text-xs">
            <div className="flex justify-between text-slate-400">
              <span>Densidade Física: <strong className="font-mono text-slate-200">{snapshot?.wmDensityPhysical || 'N/D'}</strong></span>
              <span>Override: <strong className="font-mono text-violet-300">{snapshot?.wmDensityOverride || 'Padrão'}</strong></span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                placeholder="Ex: 400 (DPI)"
                value={densityInput}
                onChange={(e) => setDensityInput(e.target.value)}
                className="flex-1 rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={!densityInput.trim()}
                onClick={() =>
                  void applySetting(
                    `Alterar DPI para ${densityInput}`,
                    'wm',
                    'density',
                    densityInput.trim(),
                    snapshot?.wmDensityOverride || 'reset',
                  )
                }
                className="rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
              >
                Aplicar DPI
              </button>
              <button
                type="button"
                onClick={() =>
                  void applySetting('Restaurar DPI físico', 'wm', 'density', 'reset', snapshot?.wmDensityOverride || 'reset')
                }
                className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs text-slate-200 hover:bg-[#22263A]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </button>
            </div>
          </div>

          <div className="space-y-2 text-xs pt-2 border-t border-white/[0.06]">
            <div className="flex justify-between text-slate-400">
              <span>Resolução Física: <strong className="font-mono text-slate-200">{snapshot?.wmSizePhysical || 'N/D'}</strong></span>
              <span>Override: <strong className="font-mono text-violet-300">{snapshot?.wmSizeOverride || 'Padrão'}</strong></span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                placeholder="Ex: 1080x2400"
                value={sizeInput}
                onChange={(e) => setSizeInput(e.target.value)}
                className="flex-1 rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={!/^\d+x\d+$/.test(sizeInput.trim())}
                onClick={() =>
                  void applySetting(
                    `Alterar resolução para ${sizeInput}`,
                    'wm',
                    'size',
                    sizeInput.trim(),
                    snapshot?.wmSizeOverride || 'reset',
                  )
                }
                className="rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
              >
                Aplicar
              </button>
              <button
                type="button"
                onClick={() =>
                  void applySetting('Restaurar resolução física', 'wm', 'size', 'reset', snapshot?.wmSizeOverride || 'reset')
                }
                className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs text-slate-200 hover:bg-[#22263A]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </button>
            </div>
          </div>
        </div>

        {/* Private DNS & Developer Toggles */}
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Globe className="h-4 w-4 text-emerald-400" />
            DNS Privado e Depuração Visual
          </div>

          <div className="space-y-2 text-xs">
            <label htmlFor="dns-mode-select" className="block text-slate-300 font-medium">
              Modo de DNS Privado (Android 9+)
            </label>
            <div className="flex flex-wrap gap-2">
              <select
                id="dns-mode-select"
                value={dnsMode}
                onChange={(e) => setDnsMode(e.target.value)}
                className="rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
              >
                <option value="off">Desativado (off)</option>
                <option value="opportunistic">Automático (opportunistic)</option>
                <option value="hostname">Personalizado (hostname)</option>
              </select>
              {dnsMode === 'hostname' && (
                <input
                  type="text"
                  placeholder="dns.adguard-dns.com ou 1dot1dot1dot1.cloudflare-dns.com"
                  value={dnsHostname}
                  onChange={(e) => setDnsHostname(e.target.value)}
                  className="flex-1 rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
                />
              )}
              <button
                type="button"
                onClick={async () => {
                  await applySetting('Alterar modo DNS Privado', 'global', 'private_dns_mode', dnsMode, snapshot?.privateDnsMode ?? 'opportunistic');
                  if (dnsMode === 'hostname' && dnsHostname.trim()) {
                    await applySetting('Alterar servidor DNS Privado', 'global', 'private_dns_specifier', dnsHostname.trim(), snapshot?.privateDnsSpecifier ?? '');
                  }
                }}
                className="rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500"
              >
                Salvar DNS
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-white/[0.06]">
            <button
              type="button"
              onClick={() => {
                const next = snapshot?.showTouches === '1' ? '0' : '1';
                void applySetting('Mostrar toques na tela', 'system', 'show_touches', next, snapshot?.showTouches ?? '0');
              }}
              className={`rounded-xl border px-3 py-2.5 text-xs font-medium text-left ${
                snapshot?.showTouches === '1'
                  ? 'border-violet-500/40 bg-violet-600/20 text-white'
                  : 'border-white/10 bg-[#181B2A] text-slate-300'
              }`}
            >
              <div>Mostrar Toques</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                {snapshot?.showTouches === '1' ? 'Ativado' : 'Desativado'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                const next = snapshot?.pointerLocation === '1' ? '0' : '1';
                void applySetting('Localização do ponteiro', 'system', 'pointer_location', next, snapshot?.pointerLocation ?? '0');
              }}
              className={`rounded-xl border px-3 py-2.5 text-xs font-medium text-left ${
                snapshot?.pointerLocation === '1'
                  ? 'border-violet-500/40 bg-violet-600/20 text-white'
                  : 'border-white/10 bg-[#181B2A] text-slate-300'
              }`}
            >
              <div>Coordenadas do Ponteiro</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                {snapshot?.pointerLocation === '1' ? 'Ativado' : 'Desativado'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                const next = snapshot?.stayOnWhilePluggedIn && snapshot.stayOnWhilePluggedIn !== '0' ? '0' : '7';
                void applySetting('Manter tela ativa no USB', 'global', 'stay_on_while_plugged_in', next, snapshot?.stayOnWhilePluggedIn ?? '0');
              }}
              className={`rounded-xl border px-3 py-2.5 text-xs font-medium text-left ${
                snapshot?.stayOnWhilePluggedIn && snapshot.stayOnWhilePluggedIn !== '0'
                  ? 'border-violet-500/40 bg-violet-600/20 text-white'
                  : 'border-white/10 bg-[#181B2A] text-slate-300'
              }`}
            >
              <div>Tela Ativa no USB</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                {snapshot?.stayOnWhilePluggedIn && snapshot.stayOnWhilePluggedIn !== '0' ? 'Ativado' : 'Desativado'}
              </div>
            </button>
          </div>
        </div>

        {/* Power & Reboot Options */}
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Power className="h-4 w-4 text-amber-400" />
            Energia e Modos de Reinicialização
          </div>
          <p className="text-xs text-slate-400">
            Reinicie o smartphone diretamente para o sistema, Recovery ou Bootloader/Fastboot sem comandos manuais.
          </p>
          <div className="grid grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => setRebootConfirmMode('system')}
              className="rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2.5 text-xs font-medium text-slate-100 hover:bg-[#22263A]"
            >
              Reiniciar Sistema
            </button>
            <button
              type="button"
              onClick={() => setRebootConfirmMode('recovery')}
              className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
            >
              Modo Recovery
            </button>
            <button
              type="button"
              onClick={() => setRebootConfirmMode('bootloader')}
              className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
            >
              Bootloader / Fastboot
            </button>
          </div>
        </div>
      </div>

      <ConfirmBatchModal
        open={Boolean(rebootConfirmMode)}
        title={`Reiniciar para ${rebootConfirmMode}`}
        description="O dispositivo será desconectado temporariamente enquanto reinicia."
        deviceSerial={serial}
        userId={userId}
        targets={[`adb -s ${serial} reboot ${rebootConfirmMode === 'system' ? '' : rebootConfirmMode}`.trim()]}
        destructive
        confirmLabel="Confirmar Reinicialização"
        onCancel={() => setRebootConfirmMode(null)}
        onConfirm={() => void handleReboot()}
      />
    </div>
  );
};
