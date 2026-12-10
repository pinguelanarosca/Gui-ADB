import { Globe, Monitor, Moon, Power, RefreshCw, RotateCcw, Sliders, Sun, Usb } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { ConfirmBatchModal } from '../components/ConfirmBatchModal';
import { AdvancedSettingsSnapshot, OperationJob } from '../types/adb';

interface AdvancedSettingsViewProps {
  serial: string | null;
  userId: number;
  lastCompletedJob?: OperationJob | null;
  onJobEnqueued: () => void;
}

export const AdvancedSettingsView: React.FC<AdvancedSettingsViewProps> = ({
  serial,
  userId,
  lastCompletedJob,
  onJobEnqueued,
}) => {
  const [snapshot, setSnapshot] = useState<AdvancedSettingsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [densityInput, setDensityInput] = useState('');
  const [sizeInput, setSizeInput] = useState('');
  const [brightnessInput, setBrightnessInput] = useState(128);
  const [dnsMode, setDnsMode] = useState('off');
  const [dnsHostname, setDnsHostname] = useState('');
  const [powerNotice, setPowerNotice] = useState<string | null>(null);
  const [rebootConfirmMode, setRebootConfirmMode] = useState<string | null>(null);
  const lastReloadJobRef = useRef<string | null>(null);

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
      if (res.settings.screenBrightness) {
        const b = Number(res.settings.screenBrightness);
        if (Number.isFinite(b) && b >= 0 && b <= 255) setBrightnessInput(b);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSettings();
  }, [serial]);

  useEffect(() => {
    if (!serial || !lastCompletedJob || lastCompletedJob.deviceSerial !== serial) return;
    if (lastCompletedJob.id === lastReloadJobRef.current) return;
    if (lastCompletedJob.type === 'setting_update') {
      lastReloadJobRef.current = lastCompletedJob.id;
      void loadSettings();
    }
  }, [lastCompletedJob, serial]);

  const applySetting = async (
    title: string,
    namespace: 'system' | 'secure' | 'global' | 'wm' | 'uimode' | 'usb',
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
  };

  const handleReboot = async () => {
    if (!serial || !rebootConfirmMode) return;
    await api.enqueueOperation({
      title: rebootConfirmMode === 'shutdown' ? 'Desligar aparelho (reboot -p)' : `Reiniciar dispositivo (${rebootConfirmMode})`,
      type: 'device_reboot',
      deviceSerial: serial,
      userId,
      destructive: true,
      items: [{ target: rebootConfirmMode, params: { mode: rebootConfirmMode } }],
    });
    setRebootConfirmMode(null);
    onJobEnqueued();
  };

  const handlePowerKey = async (action: 'power' | 'wakeup' | 'sleep', label: string) => {
    if (!serial) return;
    setPowerNotice(null);
    try {
      const res = await api.sendPowerKeyEvent(serial, action);
      setPowerNotice(res.ok ? `Comando "${label}" enviado ao aparelho.` : res.output);
    } catch (err) {
      setPowerNotice(err instanceof Error ? err.message : 'Erro ao enviar evento de energia.');
    }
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
          <span>Todas as alterações salvam o valor anterior no histórico para permitir reversão posterior.</span>
          {snapshot?.adbWifiEnabled !== null && snapshot?.adbWifiEnabled !== undefined && (
            <span className="font-mono text-slate-300">
              ADB Wi-Fi:{' '}
              <strong className={snapshot.adbWifiEnabled === '1' ? 'text-emerald-400' : 'text-slate-400'}>
                {snapshot.adbWifiEnabled === '1' ? 'Ativo' : 'Desativado'}
              </strong>
            </span>
          )}
        </div>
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
        {/* Animation Scales, Screen Timeout & Font Scale */}
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Sliders className="h-4 w-4 text-violet-400" />
            Animações, Fonte e Tempo de Tela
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

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-2 border-t border-white/[0.06]">
            <div>
              <div className="text-slate-200 font-medium">Tempo limite de tela (screen_off_timeout)</div>
              <div className="text-[11px] font-mono text-slate-500">
                Atual: {snapshot?.screenOffTimeoutMs ? `${Math.round(Number(snapshot.screenOffTimeoutMs) / 1000)}s` : 'N/D'}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ['30s', '30000'],
                  ['1m', '60000'],
                  ['2m', '120000'],
                  ['5m', '300000'],
                  ['10m', '600000'],
                ] as const
              ).map(([label, val]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() =>
                    void applySetting(
                      `Timeout de tela para ${label}`,
                      'system',
                      'screen_off_timeout',
                      val,
                      snapshot?.screenOffTimeoutMs ?? '60000',
                    )
                  }
                  className={`rounded-lg px-2.5 py-1 font-mono text-xs transition-colors ${
                    snapshot?.screenOffTimeoutMs === val
                      ? 'bg-violet-600 text-white'
                      : 'bg-[#181B2A] text-slate-300 hover:bg-[#22263A]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-2 border-t border-white/[0.06]">
            <div>
              <div className="text-slate-200 font-medium">Escala de fonte (font_scale)</div>
              <div className="text-[11px] font-mono text-slate-500">Atual: {snapshot?.fontScale ?? '1.0'}</div>
            </div>
            <div className="flex items-center gap-1">
              {['0.85', '1.0', '1.15', '1.3'].map((val) => (
                <button
                  key={val}
                  type="button"
                  onClick={() =>
                    void applySetting(
                      `Escala de fonte para ${val}`,
                      'system',
                      'font_scale',
                      val,
                      snapshot?.fontScale ?? '1.0',
                    )
                  }
                  className={`rounded-lg px-2.5 py-1 font-mono text-xs transition-colors ${
                    snapshot?.fontScale === val || (val === '1.0' && snapshot?.fontScale === '1')
                      ? 'bg-violet-600 text-white'
                      : 'bg-[#181B2A] text-slate-300 hover:bg-[#22263A]'
                  }`}
                >
                  {val}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Display DPI & Resolution */}
        <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Monitor className="h-4 w-4 text-sky-400" />
            Tela, DPI, Resolução (<span className="font-mono text-xs">wm</span>) e Tema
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

          {/* Night Mode & USB Function */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-white/[0.06] text-xs">
            <div>
              <div className="flex items-center gap-1.5 text-slate-300 font-medium mb-1.5">
                <Moon className="h-3.5 w-3.5 text-violet-400" />
                Modo Noturno ({snapshot?.nightMode || 'N/D'})
              </div>
              <div className="flex gap-1">
                {(
                  [
                    ['Auto', 'auto'],
                    ['Escuro', 'yes'],
                    ['Claro', 'no'],
                  ] as const
                ).map(([label, val]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() =>
                      void applySetting(
                        `Modo noturno: ${label}`,
                        'uimode',
                        'night',
                        val,
                        snapshot?.nightMode ?? 'auto',
                      )
                    }
                    className={`rounded-lg px-2.5 py-1.5 text-xs ${
                      snapshot?.nightMode === val
                        ? 'bg-violet-600 text-white'
                        : 'bg-[#181B2A] text-slate-300 hover:bg-[#22263A]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center gap-1.5 text-slate-300 font-medium mb-1.5">
                <Sun className="h-3.5 w-3.5 text-amber-400" />
                Brilho ({snapshot?.screenBrightness ?? 'N/D'}) &amp; Rotação
              </div>
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    aria-label="Brilho da tela"
                    min={0}
                    max={255}
                    value={brightnessInput}
                    onChange={(e) => setBrightnessInput(Number(e.target.value))}
                    className="flex-1 accent-violet-500"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      void applySetting(
                        `Definir brilho manual (${brightnessInput})`,
                        'system',
                        'screen_brightness',
                        String(brightnessInput),
                        snapshot?.screenBrightness ?? '128',
                      )
                    }
                    className="rounded-lg bg-violet-600 px-2.5 py-1 font-mono text-[11px] font-semibold text-white hover:bg-violet-500"
                  >
                    {brightnessInput}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      void applySetting(
                        'Brilho automático',
                        'system',
                        'screen_brightness_mode',
                        snapshot?.screenBrightnessMode === '1' ? '0' : '1',
                        snapshot?.screenBrightnessMode ?? '0',
                      )
                    }
                    className={`rounded-lg px-2 py-1 text-[11px] ${
                      snapshot?.screenBrightnessMode === '1'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-[#181B2A] text-slate-300'
                    }`}
                  >
                    Brilho Auto: {snapshot?.screenBrightnessMode === '1' ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void applySetting(
                        'Rotação automática da tela',
                        'system',
                        'accelerometer_rotation',
                        snapshot?.accelerometerRotation === '1' ? '0' : '1',
                        snapshot?.accelerometerRotation ?? '1',
                      )
                    }
                    className={`rounded-lg px-2 py-1 text-[11px] ${
                      snapshot?.accelerometerRotation === '1'
                        ? 'bg-sky-600 text-white'
                        : 'bg-[#181B2A] text-slate-300'
                    }`}
                  >
                    Rotação Auto: {snapshot?.accelerometerRotation === '1' ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
            </div>

            <div>
              <div className="flex items-center gap-1.5 text-slate-300 font-medium mb-1.5">
                <Usb className="h-3.5 w-3.5 text-sky-400" />
                Modo USB ({snapshot?.usbConfiguration || 'N/D'})
              </div>
              <div className="flex flex-wrap gap-1">
                {(['mtp', 'ptp', 'midi', 'adb'] as const).map((fn) => (
                  <button
                    key={fn}
                    type="button"
                    onClick={() =>
                      void applySetting(
                        `Definir USB para ${fn.toUpperCase()}`,
                        'usb',
                        'functions',
                        fn,
                        snapshot?.usbConfiguration ?? 'mtp',
                      )
                    }
                    className={`rounded-lg px-2.5 py-1.5 font-mono text-xs ${
                      snapshot?.usbConfiguration?.includes(fn)
                        ? 'bg-sky-600 text-white'
                        : 'bg-[#181B2A] text-slate-300 hover:bg-[#22263A]'
                    }`}
                  >
                    {fn.toUpperCase()}
                  </button>
                ))}
              </div>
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
            Energia, Tela e Modos de Reinicialização
          </div>
          <p className="text-xs text-slate-400">
            Controle o estado da tela (<span className="font-mono">keyevent</span>) ou reinicie/desligue o aparelho com segurança.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handlePowerKey('wakeup', 'Acordar Tela')}
              className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
            >
              Acordar Tela
            </button>
            <button
              type="button"
              onClick={() => void handlePowerKey('sleep', 'Suspender Tela')}
              className="rounded-xl border border-sky-500/25 bg-sky-500/10 px-3 py-2 text-xs font-medium text-sky-300 hover:bg-sky-500/20"
            >
              Suspender Tela
            </button>
            <button
              type="button"
              onClick={() => void handlePowerKey('power', 'Botão Power')}
              className="rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
            >
              Botão Power (On/Off)
            </button>
          </div>
          {powerNotice && (
            <div className="rounded-lg border border-violet-500/30 bg-violet-500/10 px-3 py-1.5 text-[11px] text-violet-200">
              {powerNotice}
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-white/[0.06]">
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
              Bootloader
            </button>
            <button
              type="button"
              onClick={() => setRebootConfirmMode('shutdown')}
              className="rounded-xl border border-rose-600/40 bg-rose-600/20 px-3 py-2.5 text-xs font-semibold text-rose-200 hover:bg-rose-600/30"
            >
              Desligar Aparelho
            </button>
          </div>
        </div>
      </div>

      <ConfirmBatchModal
        open={Boolean(rebootConfirmMode)}
        title={rebootConfirmMode === 'shutdown' ? 'Desligar aparelho Android' : `Reiniciar para ${rebootConfirmMode}`}
        description={
          rebootConfirmMode === 'shutdown'
            ? 'O smartphone será desligado completamente via adb reboot -p e precisará ser ligado manualmente pelo botão físico.'
            : 'O dispositivo será desconectado temporariamente enquanto reinicia.'
        }
        deviceSerial={serial}
        userId={userId}
        targets={[
          `adb -s ${serial} reboot ${
            rebootConfirmMode === 'system' ? '' : rebootConfirmMode === 'shutdown' ? '-p' : rebootConfirmMode
          }`.trim(),
        ]}
        destructive
        confirmLabel={rebootConfirmMode === 'shutdown' ? 'Desligar Agora' : 'Confirmar Reinicialização'}
        onCancel={() => setRebootConfirmMode(null)}
        onConfirm={() => void handleReboot()}
      />
    </div>
  );
};

