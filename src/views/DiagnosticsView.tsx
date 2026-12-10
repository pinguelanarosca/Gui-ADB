import { Battery, Cpu, Download, FileArchive, Network, RefreshCw, ShieldCheck, Thermometer, Wifi } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { api } from '../api/client';
import { AdbBinaryStatus, DiagnosticReport } from '../types/adb';
import { formatBytes, formatDuration } from '../utils/formatters';

interface DiagnosticsViewProps {
  serial: string | null;
  binaries?: AdbBinaryStatus | null;
}

export const DiagnosticsView: React.FC<DiagnosticsViewProps> = ({ serial, binaries }) => {
  const [report, setReport] = useState<DiagnosticReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [bugreportBusy, setBugreportBusy] = useState(false);
  const [bugreportMsg, setBugreportMsg] = useState<string | null>(null);
  const [maskSensitive, setMaskSensitive] = useState(false);

  const loadDiagnostics = async () => {
    if (!serial) return;
    setLoading(true);
    try {
      const res = await api.getDiagnostics(serial);
      setReport(res.report);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDiagnostics();
  }, [serial]);

  const buildSanitizedReport = (r: DiagnosticReport): DiagnosticReport => {
    if (!maskSensitive) return r;
    return {
      ...r,
      overview: {
        ...r.overview,
        serial: '[OFUSCADO]',
        network: {
          ...r.overview.network,
          wifiSsid: r.overview.network.wifiSsid ? '[SSID-OFUSCADO]' : null,
          ipAddress: r.overview.network.ipAddress ? '[IP-OFUSCADO]' : null,
        },
      },
      connectivity: r.connectivity
        ? {
            ...r.connectivity,
            wifiSsid: r.connectivity.wifiSsid ? '[SSID-OFUSCADO]' : null,
          }
        : undefined,
      networkInterfaces: r.networkInterfaces.map((iface) => ({
        ...iface,
        addresses: iface.addresses.map(() => '[IP-OFUSCADO]'),
      })),
    };
  };

  const exportReport = (format: 'json' | 'txt' | 'md') => {
    if (!report) return;
    const safeReport = buildSanitizedReport(report);
    let content = '';
    let mime = 'application/json;charset=utf-8';
    if (format === 'json') {
      content = JSON.stringify(safeReport, null, 2);
    } else if (format === 'txt') {
      mime = 'text/plain;charset=utf-8';
      content = [
        `RELATORIO DE DIAGNOSTICO ADB (${safeReport.generatedAt})`,
        `Dispositivo: ${safeReport.overview.manufacturer} ${safeReport.overview.model} (${safeReport.overview.serial})`,
        `Android ${safeReport.overview.androidVersion} (API ${safeReport.overview.sdkLevel}) · Build ${safeReport.overview.buildId}`,
        `CPU: ${safeReport.cpuInfo?.hardware || 'N/D'} (${safeReport.cpuInfo?.cores ?? 0} nucleos)`,
        `RAM: ${formatBytes(safeReport.overview.memory.totalBytes)} total / ${formatBytes(safeReport.overview.memory.availableBytes)} livre`,
        `Bateria: ${safeReport.overview.battery.level ?? 'N/D'}% (${safeReport.overview.battery.status}, ${safeReport.overview.battery.temperatureC ?? 'N/D'} C)`,
        `Wi-Fi: ${safeReport.connectivity?.wifiEnabled ? safeReport.connectivity.wifiSsid || 'Ativo' : 'Desativado'}`,
        `Sensores (${safeReport.sensors.length}): ${safeReport.sensors.slice(0, 15).join(', ')}`,
      ].join('\n');
    } else {
      mime = 'text/markdown;charset=utf-8';
      content = [
        `# Diagnóstico ADB Control Center`,
        `- **Gerado em:** ${safeReport.generatedAt}`,
        `- **Aparelho:** ${safeReport.overview.manufacturer} ${safeReport.overview.model} (\`${safeReport.overview.serial}\`)`,
        `- **Sistema:** Android ${safeReport.overview.androidVersion} (API ${safeReport.overview.sdkLevel}) · ${safeReport.overview.buildId}`,
        `- **CPU:** ${safeReport.cpuInfo?.hardware || 'N/D'} (${safeReport.cpuInfo?.cores ?? 0} núcleo(s))`,
        `- **Memória RAM:** ${formatBytes(safeReport.overview.memory.totalBytes)} total / ${formatBytes(safeReport.overview.memory.availableBytes)} livre`,
        `- **Bateria:** ${safeReport.overview.battery.level ?? 'N/D'}% · ${safeReport.overview.battery.health} · ${safeReport.overview.battery.temperatureC ?? 'N/D'} °C`,
        `- **Interfaces de Rede:** ${safeReport.networkInterfaces.map((n) => `${n.name} (${n.addresses.join(', ')})`).join('; ')}`,
      ].join('\n');
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `diagnostico-${maskSensitive ? 'ofuscado' : report.overview.serial}-${Date.now()}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleBugreport = async () => {
    if (!serial) return;
    setBugreportBusy(true);
    setBugreportMsg(null);
    try {
      const { blob, fileName } = await api.generateBugreportBlob(serial);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      setBugreportMsg(`Bugreport gerado e baixado: ${fileName}`);
    } catch (err) {
      setBugreportMsg(err instanceof Error ? err.message : 'Falha ao gerar bugreport.');
    } finally {
      setBugreportBusy(false);
    }
  };

  if (!serial) {
    return (
      <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-8 text-center text-sm text-slate-400">
        Conecte um dispositivo Android para executar o diagnóstico de hardware, bateria, rede e sensores.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#121420] p-4">
        <div className="space-y-1">
          <div className="text-xs text-slate-400">
            Leitura direta de <span className="font-mono text-slate-200">dumpsys battery</span>, <span className="font-mono text-slate-200">/proc/meminfo</span>, <span className="font-mono text-slate-200">/proc/cpuinfo</span>, <span className="font-mono text-slate-200">thermal_zone</span>, <span className="font-mono text-slate-200">sensorservice</span> e <span className="font-mono text-slate-200">ip addr</span>.
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-400">
            <span className="inline-flex items-center gap-1 text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              USB/ADB Autorizado: {serial}
            </span>
            {binaries && (
              <>
                <span>ADB v{binaries.adbVersion || '—'}</span>
                <span>scrcpy {binaries.scrcpyAvailable ? `v${binaries.scrcpyVersion}` : 'indisponível'}</span>
                <span>Git {binaries.gitAvailable ? binaries.gitVersion || 'OK' : 'indisponível'}</span>
              </>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#0B0C14] px-3 py-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={maskSensitive}
              onChange={(e) => setMaskSensitive(e.target.checked)}
              className="rounded border-white/20 accent-violet-600"
            />
            Ofuscar serial/IP/SSID
          </label>
          <button
            type="button"
            disabled={bugreportBusy}
            onClick={() => void handleBugreport()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#181B2A] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#22263A] disabled:opacity-40"
          >
            <FileArchive className="h-3.5 w-3.5 text-amber-400" />
            {bugreportBusy ? 'Gerando Bugreport...' : 'Bugreport (.zip)'}
          </button>
          <div className="flex items-center rounded-xl border border-white/10 bg-[#181B2A] p-0.5">
            {(['json', 'txt', 'md'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                disabled={!report}
                onClick={() => exportReport(fmt)}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-mono uppercase text-slate-200 hover:bg-white/10 disabled:opacity-40"
              >
                <Download className="h-3 w-3 text-sky-400" />
                {fmt}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void loadDiagnostics()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Executar Diagnóstico
          </button>
        </div>
      </div>

      {bugreportMsg && (
        <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 px-4 py-2 text-xs text-violet-200">
          {bugreportMsg}
        </div>
      )}

      {report && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Hardware, CPU & System */}
          <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <Cpu className="h-4 w-4 text-violet-400" />
              Hardware, CPU & Sistema
            </div>
            <div className="divide-y divide-white/[0.05] text-xs">
              {[
                ['Fabricante / Modelo', `${report.overview.manufacturer} ${report.overview.model}`],
                ['Codinome / ABI', `${report.overview.codename || '—'} · ${report.overview.abi}`],
                [
                  'CPU / Núcleos',
                  report.cpuInfo
                    ? `${report.cpuInfo.hardware || 'ARM/SoC'} · ${report.cpuInfo.cores} núcleo(s)`
                    : 'N/D',
                ],
                [
                  'Frequências atuais (MHz)',
                  report.cpuInfo && report.cpuInfo.frequenciesMhz.length > 0
                    ? report.cpuInfo.frequenciesMhz.join(', ')
                    : 'Restrito / N/D',
                ],
                ['Android / SDK', `Android ${report.overview.androidVersion} (API ${report.overview.sdkLevel})`],
                ['Build ID', report.overview.buildId],
                ['Patch de Segurança', report.overview.securityPatch],
                ['Uptime do Sistema', formatDuration(report.overview.uptimeSeconds)],
                ['RAM Total / Livre', `${formatBytes(report.overview.memory.totalBytes)} / ${formatBytes(report.overview.memory.availableBytes)}`],
                ['Swap Total / Livre', `${formatBytes(report.overview.memory.swapTotalBytes)} / ${formatBytes(report.overview.memory.swapFreeBytes)}`],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between py-2 gap-4">
                  <span className="text-slate-400">{k}</span>
                  <span className="font-mono text-slate-200 text-right">{v}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Battery */}
          <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <Battery className="h-4 w-4 text-emerald-400" />
              Saúde e Telemetria da Bateria
            </div>
            <div className="divide-y divide-white/[0.05] text-xs">
              {[
                ['Nível de Carga', report.overview.battery.level !== null ? `${report.overview.battery.level}%` : 'N/D'],
                ['Status', report.overview.battery.status],
                ['Fonte de Energia', report.overview.battery.plugged],
                ['Saúde', report.overview.battery.health],
                ['Temperatura', report.overview.battery.temperatureC !== null ? `${report.overview.battery.temperatureC} °C` : 'N/D'],
                ['Tensão', report.overview.battery.voltageMv !== null ? `${report.overview.battery.voltageMv} mV` : 'N/D'],
                ['Tecnologia', report.overview.battery.technology],
                ['Contador de Carga', report.batteryDetails['Charge counter'] ? `${report.batteryDetails['Charge counter']} µAh` : 'N/D'],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between py-2 gap-4">
                  <span className="text-slate-400">{k}</span>
                  <span className="font-mono text-slate-200 text-right">{v}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Connectivity & Network Interfaces */}
          <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <Network className="h-4 w-4 text-sky-400" />
              Conectividade & Interfaces de Rede ({report.networkInterfaces.length})
            </div>

            {report.connectivity && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <div className="rounded-xl bg-[#0B0C14] p-3">
                  <div className="text-slate-400">Wi-Fi</div>
                  <div className="mt-0.5 font-mono text-white">
                    {report.connectivity.wifiEnabled === true
                      ? `Ativo${report.connectivity.wifiSsid ? ` (${report.connectivity.wifiSsid})` : ''}`
                      : report.connectivity.wifiEnabled === false
                        ? 'Desativado'
                        : 'N/D'}
                  </div>
                </div>
                <div className="rounded-xl bg-[#0B0C14] p-3">
                  <div className="text-slate-400">Bluetooth</div>
                  <div className="mt-0.5 font-mono text-white">
                    {report.connectivity.bluetoothEnabled === true
                      ? `Ativo${report.connectivity.bluetoothName ? ` (${report.connectivity.bluetoothName})` : ''}`
                      : report.connectivity.bluetoothEnabled === false
                        ? 'Desativado'
                        : 'N/D'}
                  </div>
                </div>
              </div>
            )}

            <div className="space-y-2 max-h-60 overflow-y-auto text-xs">
              {report.networkInterfaces.map((iface) => (
                <div key={iface.name} className="rounded-xl bg-[#0B0C14] p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-white flex items-center gap-1.5">
                      <Wifi className="h-3.5 w-3.5 text-sky-400" />
                      {iface.name}
                    </span>
                    <span className="text-[11px] text-emerald-400">{iface.state}</span>
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-slate-400 space-y-0.5">
                    {iface.addresses.map((addr) => (
                      <div key={addr}>{addr}</div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Thermal Zones & Sensors */}
          <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <Thermometer className="h-4 w-4 text-amber-400" />
              Sensores Térmicos & Hardware ({report.sensors.length} sensores)
            </div>
            {report.thermalZones.length > 0 && (
              <div className="grid grid-cols-2 gap-2 text-xs">
                {report.thermalZones.slice(0, 8).map((tz, i) => (
                  <div key={`${tz.type}-${i}`} className="flex justify-between rounded-lg bg-[#0B0C14] px-2.5 py-1.5">
                    <span className="font-mono text-slate-400 truncate">{tz.type}</span>
                    <span className="font-mono tabular-nums text-amber-300">{tz.tempC} °C</span>
                  </div>
                ))}
              </div>
            )}
            <div className="max-h-40 overflow-y-auto rounded-xl bg-[#0B0C14] p-3 text-[11px] font-mono text-slate-400 space-y-1">
              {report.sensors.length === 0
                ? 'Lista de sensores não retornada pelo dispositivo.'
                : report.sensors.map((s, idx) => <div key={`${s}-${idx}`}>{s}</div>)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

