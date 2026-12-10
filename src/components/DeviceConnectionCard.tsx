import { AlertCircle, CheckCircle2, RefreshCw, Smartphone, Terminal, Usb, Wifi } from 'lucide-react';
import React from 'react';
import { AdbBinaryStatus, AdbDeviceSummary } from '../types/adb';

interface DeviceConnectionCardProps {
  binaries: AdbBinaryStatus | null;
  devices: AdbDeviceSummary[];
  onRefresh: () => void;
  onOpenWifiModal: () => void;
  onOpenTerminal: () => void;
}

export const DeviceConnectionCard: React.FC<DeviceConnectionCardProps> = ({
  binaries,
  devices,
  onRefresh,
  onOpenWifiModal,
  onOpenTerminal,
}) => {
  const unauthorized = devices.find((d) => d.state === 'unauthorized');

  return (
    <div className="rounded-2xl border border-white/[0.07] bg-[#121420] p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-4">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-violet-500/15 border border-violet-500/25 text-violet-400">
            <Smartphone className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">
              {unauthorized
                ? 'Dispositivo aguardando autorização RSA'
                : !binaries?.adbAvailable
                  ? 'Binário ADB não detectado no sistema'
                  : 'Nenhum dispositivo Android autorizado conectado'}
            </h2>
            <p className="mt-1 text-sm text-slate-400 max-w-2xl">
              {unauthorized
                ? `O aparelho ${unauthorized.serial} foi detectado, mas exige que você toque em "Permitir depuração USB" na tela do smartphone.`
                : !binaries?.adbAvailable
                  ? 'Instale o pacote android-tools-adb (ou execute o instalador Ubuntu incluído) para iniciar a comunicação real com dispositivos.'
                  : 'Conecte um smartphone Android via cabo USB com Depuração USB ativada ou conecte via Wi-Fi usando IP e porta.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenWifiModal}
            className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 transition-colors"
          >
            <Wifi className="h-3.5 w-3.5" />
            Conectar via Wi-Fi
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-[#181B2A] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-[#202438] transition-colors"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Verificar novamente
          </button>
          <button
            type="button"
            onClick={onOpenTerminal}
            className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-[#181B2A] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-[#202438] transition-colors"
          >
            <Terminal className="h-3.5 w-3.5" />
            Abrir Terminal ADB
          </button>
        </div>
      </div>

      {/* Real system status strip */}
      <div className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-4 pt-5 border-t border-white/[0.06]">
        <div className="flex items-start gap-3">
          {binaries?.adbAvailable ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 mt-0.5 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 text-rose-400 mt-0.5 shrink-0" />
          )}
          <div>
            <div className="text-xs font-semibold text-slate-200">
              ADB Local: {binaries?.adbAvailable ? `Disponível (v${binaries.adbVersion})` : 'Não encontrado no PATH'}
            </div>
            <div className="text-xs text-slate-400 mt-0.5 font-mono">
              {binaries?.adbPath || 'sudo apt install android-tools-adb'}
            </div>
          </div>
        </div>

        <div className="flex items-start gap-3">
          <Usb className="h-4 w-4 text-violet-400 mt-0.5 shrink-0" />
          <div>
            <div className="text-xs font-semibold text-slate-200">
              Como habilitar no Android
            </div>
            <div className="text-xs text-slate-400 mt-0.5">
              Configurações → Sobre o telefone → Toque 7x em Número da versão → Opções do desenvolvedor → Depuração USB
            </div>
          </div>
        </div>

        <div className="flex items-start gap-3">
          {binaries?.scrcpyAvailable ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 mt-0.5 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 text-amber-400 mt-0.5 shrink-0" />
          )}
          <div>
            <div className="text-xs font-semibold text-slate-200">
              scrcpy: {binaries?.scrcpyAvailable ? `Disponível (v${binaries.scrcpyVersion})` : 'Não instalado'}
            </div>
            <div className="text-xs text-slate-400 mt-0.5 font-mono">
              {binaries?.scrcpyPath || 'sudo apt install scrcpy'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
