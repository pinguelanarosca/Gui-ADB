import { KeyRound, Link2, Plug, Wifi, X } from 'lucide-react';
import React, { useState } from 'react';
import { api } from '../api/client';

interface WifiConnectModalProps {
  open: boolean;
  selectedSerial: string | null;
  onClose: () => void;
  onConnected: () => void;
}

export const WifiConnectModal: React.FC<WifiConnectModalProps> = ({
  open,
  selectedSerial,
  onClose,
  onConnected,
}) => {
  const [mode, setMode] = useState<'connect' | 'pair'>('connect');
  const [address, setAddress] = useState('');
  const [pairCode, setPairCode] = useState('');
  const [tcpipPort, setTcpipPort] = useState('5555');
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setFeedback(null);
    try {
      if (mode === 'connect') {
        const res = await api.connectWifi(address);
        setFeedback({ ok: res.ok, text: res.output });
        if (res.ok) onConnected();
      } else {
        const res = await api.pairWifi(address, pairCode);
        setFeedback({ ok: res.ok, text: res.output });
        if (res.ok) onConnected();
      }
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Erro ao conectar via Wi-Fi.' });
    } finally {
      setLoading(false);
    }
  };

  const handleEnableTcpip = async () => {
    if (!selectedSerial) return;
    setLoading(true);
    setFeedback(null);
    try {
      const res = await api.enableTcpip(selectedSerial, Number(tcpipPort) || 5555);
      setFeedback({ ok: res.ok, text: res.output || `Porta TCP/IP ${tcpipPort} ativada no dispositivo.` });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Falha ao ativar modo TCP/IP.' });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="wifi-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs"
    >
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#121420] p-6 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-500/15 text-violet-400">
              <Wifi className="h-4 w-4" />
            </div>
            <div>
              <h2 id="wifi-modal-title" className="text-base font-bold text-white">
                Conexão ADB via Wi-Fi
              </h2>
              <p className="text-xs text-slate-400">
                Conecte ou pareie por Depuração Sem Fio (Android 11+)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela Wi-Fi"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 flex rounded-xl bg-[#0B0C14] p-1 border border-white/[0.06]">
          <button
            type="button"
            onClick={() => setMode('connect')}
            className={`flex-1 rounded-lg py-1.5 text-xs font-medium transition-colors ${
              mode === 'connect' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Conectar (IP:Porta)
          </button>
          <button
            type="button"
            onClick={() => setMode('pair')}
            className={`flex-1 rounded-lg py-1.5 text-xs font-medium transition-colors ${
              mode === 'pair' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Parear (Android 11+)
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          <div>
            <label htmlFor="wifi-address-input" className="block text-xs font-medium text-slate-300 mb-1">
              Endereço IP e Porta
            </label>
            <input
              id="wifi-address-input"
              type="text"
              required
              placeholder={mode === 'pair' ? '192.168.1.50:37123' : '192.168.1.50:5555'}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-violet-500 focus:outline-none"
            />
          </div>

          {mode === 'pair' && (
            <div>
              <label htmlFor="wifi-pair-code" className="block text-xs font-medium text-slate-300 mb-1">
                Código de Pareamento (6 dígitos)
              </label>
              <div className="relative">
                <KeyRound className="absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
                <input
                  id="wifi-pair-code"
                  type="text"
                  required
                  placeholder="482910"
                  value={pairCode}
                  onChange={(e) => setPairCode(e.target.value)}
                  className="w-full rounded-xl border border-white/10 bg-[#0B0C14] pl-9 pr-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-violet-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-violet-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50 transition-colors"
          >
            <Link2 className="h-3.5 w-3.5" />
            {loading ? 'Executando...' : mode === 'connect' ? 'Conectar Dispositivo' : 'Parear Dispositivo'}
          </button>
        </form>

        {selectedSerial && !selectedSerial.includes(':') && (
          <div className="mt-4 pt-4 border-t border-white/[0.06]">
            <div className="text-xs font-medium text-slate-300 mb-2">
              Ativar ADB TCP/IP no aparelho USB atual ({selectedSerial})
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                aria-label="Porta TCP/IP"
                value={tcpipPort}
                onChange={(e) => setTcpipPort(e.target.value)}
                className="w-24 rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={loading}
                onClick={handleEnableTcpip}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
              >
                <Plug className="h-3.5 w-3.5 text-emerald-400" />
                Ativar adb tcpip {tcpipPort}
              </button>
            </div>
          </div>
        )}

        {feedback && (
          <div
            className={`mt-4 rounded-xl border p-3 text-xs font-mono ${
              feedback.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </div>
    </div>
  );
};
