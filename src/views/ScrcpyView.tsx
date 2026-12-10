import { Camera, Download, MonitorSmartphone, Play, Square, Video } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { api } from '../api/client';
import { AdbBinaryStatus, ScrcpyCapabilities, ScrcpySession } from '../types/adb';

interface ScrcpyViewProps {
  serial: string | null;
  binaries: AdbBinaryStatus | null;
  sessions: ScrcpySession[];
  onRefresh: () => void;
}

export const ScrcpyView: React.FC<ScrcpyViewProps> = ({
  serial,
  binaries,
  sessions,
  onRefresh,
}) => {
  const [maxSize, setMaxSize] = useState(1280);
  const [bitrate, setBitrate] = useState(8);
  const [maxFps, setMaxFps] = useState(60);
  const [stayAwake, setStayAwake] = useState(true);
  const [turnScreenOff, setTurnScreenOff] = useState(false);
  const [showTouches, setShowTouches] = useState(false);
  const [noAudio, setNoAudio] = useState(false);
  const [borderless, setBorderless] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [noControl, setNoControl] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [noClipboardAutosync, setNoClipboardAutosync] = useState(false);
  const [lockOrientation, setLockOrientation] = useState('');
  const [recordName, setRecordName] = useState('');
  const [capabilities, setCapabilities] = useState<ScrcpyCapabilities | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [screenshotUrl, setScreenshotUrl] = useState<string | null>(null);

  useEffect(() => {
    api
      .getScrcpyCapabilities()
      .then((res) => setCapabilities(res.capabilities))
      .catch(() => setCapabilities(null));
  }, []);

  const activeSession = sessions.find((s) => s.serial === serial);

  const handleStart = async () => {
    if (!serial) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.startScrcpy({
        serial,
        maxSize,
        videoBitRateMbps: bitrate,
        maxFps,
        stayAwake,
        turnScreenOff,
        showTouches,
        noAudio,
        borderless,
        fullscreen,
        noControl,
        alwaysOnTop,
        noClipboardAutosync,
        lockOrientation: lockOrientation || undefined,
        recordFile: recordName.trim() || undefined,
      });
      setFeedback('Sessão scrcpy iniciada com sucesso.');
      onRefresh();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Erro ao iniciar scrcpy.');
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async (targetSerial = serial) => {
    if (!targetSerial) return;
    setBusy(true);
    try {
      await api.stopScrcpy(targetSerial);
      setFeedback(`Sessão scrcpy (${targetSerial}) encerrada.`);
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleScreenshot = async () => {
    if (!serial) return;
    const res = await fetch(`/api/devices/${encodeURIComponent(serial)}/screenshot?t=${Date.now()}`);
    if (res.ok) {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setScreenshotUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
    }
  };

  if (!serial) {
    return (
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-8 text-center text-sm text-slate-400">
        Conecte um dispositivo Android para espelhar e controlar a tela via scrcpy.
      </div>
    );
  }

  const optionsList: Array<{
    label: string;
    checked: boolean;
    setter: React.Dispatch<React.SetStateAction<boolean>>;
    disabled?: boolean;
  }> = [
    { label: 'Manter tela do aparelho acordada (--stay-awake)', checked: stayAwake, setter: setStayAwake },
    { label: 'Desligar tela física durante espelhamento (--turn-screen-off)', checked: turnScreenOff, setter: setTurnScreenOff },
    { label: 'Exibir toques na tela (--show-touches)', checked: showTouches, setter: setShowTouches },
    {
      label: 'Desativar áudio (--no-audio)',
      checked: noAudio,
      setter: setNoAudio,
      disabled: capabilities ? !capabilities.supportsNoAudio : false,
    },
    { label: 'Janela sem bordas (--window-borderless)', checked: borderless, setter: setBorderless },
    {
      label: 'Abrir em tela cheia (--fullscreen)',
      checked: fullscreen,
      setter: setFullscreen,
      disabled: capabilities ? !capabilities.supportsFullscreen : false,
    },
    {
      label: 'Modo somente visualização (--no-control)',
      checked: noControl,
      setter: setNoControl,
      disabled: capabilities ? !capabilities.supportsNoControl : false,
    },
    { label: 'Janela sempre no topo (--always-on-top)', checked: alwaysOnTop, setter: setAlwaysOnTop },
    {
      label: 'Sem sincronia automática de clipboard',
      checked: noClipboardAutosync,
      setter: setNoClipboardAutosync,
      disabled: capabilities ? !capabilities.supportsNoClipboardAutosync : false,
    },
  ];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* Left Configuration */}
      <div className="lg:col-span-7 rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <MonitorSmartphone className="h-5 w-5 text-violet-400" />
            <div>
              <h2 className="text-sm font-bold text-white">Configuração de Espelhamento scrcpy</h2>
              <p className="text-xs text-slate-400">
                {binaries?.scrcpyAvailable
                  ? `scrcpy v${binaries.scrcpyVersion} detectado (${binaries.scrcpyPath})`
                  : 'Binário scrcpy não instalado no sistema (sudo apt install scrcpy)'}
              </p>
            </div>
          </div>
          <span
            className={`text-xs font-semibold ${
              activeSession ? 'text-emerald-400' : 'text-slate-400'
            }`}
          >
            {activeSession ? 'Espelhamento Ativo' : 'Parado'}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <label htmlFor="scrcpy-maxsize" className="block text-slate-400 mb-1">
              Resolução Máx (px)
            </label>
            <select
              id="scrcpy-maxsize"
              value={maxSize}
              onChange={(e) => setMaxSize(Number(e.target.value))}
              className="w-full rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-white"
            >
              <option value={720}>720p (Leve)</option>
              <option value={1080}>1080p (Balanceado)</option>
              <option value={1280}>1280p (HD+)</option>
              <option value={1920}>1920p (Alta)</option>
            </select>
          </div>
          <div>
            <label htmlFor="scrcpy-bitrate" className="block text-slate-400 mb-1">
              Bitrate Vídeo (Mbps)
            </label>
            <input
              id="scrcpy-bitrate"
              type="number"
              min={1}
              max={50}
              value={bitrate}
              onChange={(e) => setBitrate(Number(e.target.value) || 8)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-white"
            />
          </div>
          <div>
            <label htmlFor="scrcpy-fps" className="block text-slate-400 mb-1">
              FPS Máximo
            </label>
            <select
              id="scrcpy-fps"
              value={maxFps}
              onChange={(e) => setMaxFps(Number(e.target.value))}
              className="w-full rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-white"
            >
              <option value={30}>30 FPS</option>
              <option value={60}>60 FPS</option>
              <option value={90}>90 FPS</option>
              <option value={120}>120 FPS</option>
            </select>
          </div>
          <div>
            <label htmlFor="scrcpy-orientation" className="block text-slate-400 mb-1">
              Orientação ({capabilities?.orientationFlag || 'auto'})
            </label>
            <select
              id="scrcpy-orientation"
              value={lockOrientation}
              onChange={(e) => setLockOrientation(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-white"
            >
              <option value="">Livre (Automática)</option>
              <option value="0">Travar 0° (Retrato)</option>
              <option value="1">Travar 90°</option>
              <option value="2">Travar 180°</option>
              <option value="3">Travar 270°</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          {optionsList.map((opt) => (
            <label
              key={opt.label}
              className={`flex items-center gap-2.5 rounded-xl bg-[#0B0C14] p-3 ${
                opt.disabled ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'
              }`}
            >
              <input
                type="checkbox"
                checked={opt.checked}
                disabled={opt.disabled}
                onChange={(e) => opt.setter(e.target.checked)}
                className="rounded border-white/20 accent-violet-600"
              />
              <span className="text-slate-200">{opt.label}</span>
            </label>
          ))}
        </div>

        <div className="text-xs">
          <label htmlFor="scrcpy-record" className="flex items-center gap-1.5 text-slate-400 mb-1">
            <Video className="h-3.5 w-3.5 text-rose-400" />
            Gravar sessão em MP4 (opcional — informe nome do arquivo)
          </label>
          <input
            id="scrcpy-record"
            type="text"
            placeholder="Ex: gravacao-teste.mp4"
            value={recordName}
            onChange={(e) => setRecordName(e.target.value)}
            className="w-full rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 font-mono text-white"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {!activeSession ? (
            <button
              type="button"
              disabled={!binaries?.scrcpyAvailable || busy}
              onClick={handleStart}
              className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
            >
              <Play className="h-4 w-4" />
              Iniciar Espelhamento scrcpy
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleStop()}
              className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-rose-500"
            >
              <Square className="h-4 w-4" />
              Encerrar Espelhamento
            </button>
          )}
        </div>

        {sessions.length > 0 && (
          <div className="rounded-xl border border-white/[0.06] bg-[#0B0C14] p-3 space-y-2 text-xs">
            <div className="font-semibold text-slate-300">Sessões ativas ({sessions.length})</div>
            {sessions.map((sess) => (
              <div key={sess.id} className="flex items-center justify-between gap-2 font-mono text-[11px]">
                <span className="text-slate-200 truncate">
                  {sess.serial} · PID {sess.pid ?? '—'}{sess.recordingPath ? ` · gravando` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => void handleStop(sess.serial)}
                  className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-rose-300 hover:bg-rose-500/20"
                >
                  Encerrar
                </button>
              </div>
            ))}
          </div>
        )}

        {feedback && (
          <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 px-4 py-2.5 text-xs text-violet-200">
            {feedback}
          </div>
        )}

        {activeSession && activeSession.logs.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-slate-400">Logs da sessão scrcpy</div>
            <pre className="max-h-36 overflow-y-auto rounded-xl bg-[#090A10] border border-white/[0.06] p-3 font-mono text-[11px] text-slate-300">
              {activeSession.logs.join('\n')}
            </pre>
          </div>
        )}
      </div>

      {/* Right Instant Screenshot */}
      <div className="lg:col-span-5 rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-white">Captura Instantânea (screencap)</h3>
          <div className="flex items-center gap-2">
            {screenshotUrl && (
              <a
                href={screenshotUrl}
                download={`captura-${serial}-${Date.now()}.png`}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-[#22263A]"
              >
                <Download className="h-3.5 w-3.5" />
                Baixar PNG
              </a>
            )}
            <button
              type="button"
              onClick={handleScreenshot}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
            >
              <Camera className="h-3.5 w-3.5 text-sky-400" />
              Capturar Tela
            </button>
          </div>
        </div>

        <div className="mx-auto max-w-[260px] aspect-[9/18] rounded-2xl border border-white/10 bg-[#090A10] flex items-center justify-center overflow-hidden p-2">
          {screenshotUrl ? (
            <img src={screenshotUrl} alt="Captura atual da tela do Android" className="h-full w-full object-contain rounded-xl" />
          ) : (
            <div className="text-xs text-slate-500 text-center px-4">
              Clique em "Capturar Tela" para obter a imagem PNG em tempo real via <span className="font-mono">adb exec-out screencap -p</span>.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
