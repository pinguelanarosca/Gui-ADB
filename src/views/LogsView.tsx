import { Download, Pause, Play, Search, Trash2 } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { LogcatEntry } from '../types/adb';

interface LogsViewProps {
  serial: string | null;
}

export const LogsView: React.FC<LogsViewProps> = ({ serial }) => {
  const [logs, setLogs] = useState<LogcatEntry[]>([]);
  const [buffer, setBuffer] = useState<'main' | 'system' | 'events' | 'crash' | 'all'>('main');
  const [minLevel, setMinLevel] = useState<'V' | 'D' | 'I' | 'W' | 'E' | 'F'>('V');
  const [filterText, setFilterText] = useState('');
  const [paused, setPaused] = useState(false);
  const [connected, setConnected] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!serial || paused) {
      setConnected(false);
      return;
    }

    const es = new EventSource(`/api/devices/${encodeURIComponent(serial)}/logcat/stream?buffer=${buffer}`);
    es.addEventListener('open', () => setConnected(true));
    es.addEventListener('logcat', (ev) => {
      try {
        const batch = JSON.parse((ev as MessageEvent).data) as LogcatEntry[];
        setLogs((prev) => [...prev, ...batch].slice(-1200));
      } catch {
        // ignore parse error
      }
    });
    es.addEventListener('error', () => setConnected(false));

    return () => {
      es.close();
      setConnected(false);
    };
  }, [serial, buffer, paused]);

  const levelOrder: Record<string, number> = { V: 0, D: 1, I: 2, W: 3, E: 4, F: 5, S: 6 };

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const minRank = levelOrder[minLevel] ?? 0;
    return logs.filter((entry) => {
      if ((levelOrder[entry.level] ?? 0) < minRank) return false;
      if (q && !entry.tag.toLowerCase().includes(q) && !entry.message.toLowerCase().includes(q) && !entry.pid.includes(q)) {
        return false;
      }
      return true;
    });
  }, [logs, minLevel, filterText]);

  const exportLogs = () => {
    const content = filtered.map((l) => l.raw).join('\n');
    const blob = new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `logcat-${serial}-${Date.now()}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!serial) {
    return (
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-8 text-center text-sm text-slate-400">
        Conecte um dispositivo Android para acompanhar os logs do sistema (Logcat) em tempo real.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#121420] p-4">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative flex-1 max-w-xs">
            <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              placeholder="Filtrar por tag, PID ou texto..."
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0C14] pl-8 pr-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
            />
          </div>

          <select
            aria-label="Buffer Logcat"
            value={buffer}
            onChange={(e) => {
              setLogs([]);
              setBuffer(e.target.value as typeof buffer);
            }}
            className="rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 text-xs text-white"
          >
            <option value="main">Buffer: main</option>
            <option value="system">Buffer: system</option>
            <option value="events">Buffer: events</option>
            <option value="crash">Buffer: crash</option>
            <option value="all">Buffer: all</option>
          </select>

          <select
            aria-label="Nível mínimo de log"
            value={minLevel}
            onChange={(e) => setMinLevel(e.target.value as typeof minLevel)}
            className="rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 text-xs text-white"
          >
            <option value="V">Nível: Verbose (V+)</option>
            <option value="D">Nível: Debug (D+)</option>
            <option value="I">Nível: Info (I+)</option>
            <option value="W">Nível: Warning (W+)</option>
            <option value="E">Nível: Error (E+)</option>
            <option value="F">Nível: Fatal (F)</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          <span className={`text-xs font-medium ${connected ? 'text-emerald-400' : 'text-slate-500'}`}>
            {paused ? 'Pausado' : connected ? 'Transmitindo' : 'Conectando...'}
          </span>
          <button
            type="button"
            onClick={() => setPaused(!paused)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
          >
            {paused ? <Play className="h-3.5 w-3.5 text-emerald-400" /> : <Pause className="h-3.5 w-3.5 text-amber-400" />}
            {paused ? 'Retomar' : 'Pausar'}
          </button>
          <button
            type="button"
            onClick={() => {
              setLogs([]);
              void api.clearLogcat(serial);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A]"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Limpar
          </button>
          <button
            type="button"
            onClick={exportLogs}
            className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-500"
          >
            <Download className="h-3.5 w-3.5" />
            Exportar .log
          </button>
        </div>
      </div>

      <div className="rounded-2xl border border-white/[0.07] bg-[#090A10] p-3 h-[560px] overflow-y-auto font-mono text-[11px] leading-relaxed">
        {filtered.length === 0 ? (
          <div className="py-12 text-center text-slate-500">
            Aguardando linhas do Logcat...
          </div>
        ) : (
          filtered.map((entry, idx) => {
            const levelColor =
              entry.level === 'E' || entry.level === 'F'
                ? 'text-rose-400'
                : entry.level === 'W'
                  ? 'text-amber-400'
                  : entry.level === 'I'
                    ? 'text-emerald-400'
                    : entry.level === 'D'
                      ? 'text-sky-400'
                      : 'text-slate-400';

            return (
              <div key={`${entry.timestamp}-${idx}`} className="flex gap-2 py-0.5 hover:bg-white/[0.03]">
                <span className="text-slate-500 shrink-0 tabular-nums">{entry.timestamp}</span>
                <span className="text-slate-600 shrink-0 tabular-nums w-12 text-right">{entry.pid}</span>
                <span className={`font-bold shrink-0 w-4 text-center ${levelColor}`}>{entry.level}</span>
                <span className="text-violet-300 shrink-0 max-w-[160px] truncate">{entry.tag}</span>
                <span className="text-slate-200 break-all">{entry.message}</span>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
};
