import { Menu, RefreshCw, Smartphone, Wifi } from 'lucide-react';
import React from 'react';
import { AdbDeviceSummary, AndroidUser, NavSectionId } from '../types/adb';
import { translateDeviceState } from '../utils/formatters';

interface TopBarProps {
  activeSection: NavSectionId;
  devices: AdbDeviceSummary[];
  selectedSerial: string | null;
  onSelectSerial: (serial: string) => void;
  users: AndroidUser[];
  selectedUserId: number;
  onSelectUserId: (id: number) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  onOpenWifiModal: () => void;
  onOpenMobileMenu: () => void;
}

const SECTION_META: Record<NavSectionId, { title: string; subtitle: string }> = {
  dashboard: {
    title: 'Dashboard',
    subtitle: 'Visão geral do dispositivo, status e ações rápidas',
  },
  apps: {
    title: 'Gerenciador de Aplicativos',
    subtitle: 'Instalar, desinstalar, desativar, exportar APKs e restaurar por perfil de usuário',
  },
  cleaner: {
    title: 'Limpeza e Otimização',
    subtitle: 'Diferenciação segura entre caches temporários, resíduos e dados de aplicativos',
  },
  storage: {
    title: 'Análise de Armazenamento',
    subtitle: 'Mapeamento de pastas, arquivos grandes e detecção de duplicados por hash',
  },
  files: {
    title: 'Gerenciador de Arquivos',
    subtitle: 'Transferência bidirecional PC ↔ Android com navegação direta via ADB',
  },
  users: {
    title: 'Usuários e Perfis',
    subtitle: 'Usuário principal, perfil de trabalho, segundo espaço e pacotes associados',
  },
  permissions: {
    title: 'Permissões de Aplicativos',
    subtitle: 'Concessão e revogação de permissões em tempo de execução por usuário',
  },
  processes: {
    title: 'Processos em Execução',
    subtitle: 'Monitoramento de memória RAM por processo e encerramento forçado',
  },
  'advanced-settings': {
    title: 'Configurações Avançadas',
    subtitle: 'Escalas de animação, DPI, resolução, DNS privado, energia e reinicialização',
  },
  scrcpy: {
    title: 'Espelhamento e Controle',
    subtitle: 'Integração nativa com scrcpy para espelhamento, controle e gravação de tela',
  },
  diagnostics: {
    title: 'Diagnóstico de Hardware e Sistema',
    subtitle: 'Telemetria completa de bateria, sensores, zonas térmicas, rede e memória',
  },
  logs: {
    title: 'Logs em Tempo Real (Logcat)',
    subtitle: 'Fluxo contínuo com filtros por prioridade, tag, PID e exportação',
  },
  terminal: {
    title: 'Terminal ADB Integrado',
    subtitle: 'Execução direta de comandos ADB com histórico persistente e favoritos',
  },
  backup: {
    title: 'Backup e Restauração',
    subtitle: 'Snapshot de mídia, pacotes APK, configurações do sistema e arquivos .ab via ADB',
  },
  'batch-ops': {
    title: 'Operações em Massa',
    subtitle: 'Fila assíncrona de execução em lote com cancelamento e detalhamento individual',
  },
  history: {
    title: 'Histórico e Restauração',
    subtitle: 'Registro auditável das operações executadas com reversão quando suportada',
  },
  settings: {
    title: 'Configurações e Atualizador',
    subtitle: 'Preferências locais, integração Ubuntu e atualizador autônomo via Git',
  },
};

export const TopBar: React.FC<TopBarProps> = ({
  activeSection,
  devices,
  selectedSerial,
  onSelectSerial,
  users,
  selectedUserId,
  onSelectUserId,
  onRefresh,
  isRefreshing,
  onOpenWifiModal,
  onOpenMobileMenu,
}) => {
  const meta = SECTION_META[activeSection];
  const readyDevices = devices.filter((d) => d.state === 'device');
  const activeDevice = devices.find((d) => d.serial === selectedSerial);

  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] bg-[#0B0C14]/90 px-4 sm:px-6 py-4 backdrop-blur-sm">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Abrir menu lateral"
          className="lg:hidden rounded-lg border border-white/10 bg-[#141726] p-2 text-slate-300 hover:bg-[#1B1F33]"
        >
          <Menu className="h-4 w-4" />
        </button>
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight text-white truncate">
            {meta.title}
          </h1>
          <p className="text-xs text-slate-400 truncate mt-0.5">{meta.subtitle}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 max-w-full">
        {/* Device selector */}
        <div className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#131523] px-3 py-1.5">
          <Smartphone
            className={`h-4 w-4 shrink-0 ${
              activeDevice?.state === 'device' ? 'text-emerald-400' : 'text-slate-500'
            }`}
          />
          {devices.length === 0 ? (
            <span className="text-xs font-medium text-slate-400 whitespace-nowrap">
              0 dispositivos conectados
            </span>
          ) : (
            <select
              aria-label="Selecionar dispositivo Android"
              value={selectedSerial || ''}
              onChange={(e) => onSelectSerial(e.target.value)}
              className="bg-transparent text-xs font-medium text-slate-100 focus:outline-none max-w-[240px] truncate"
            >
              {devices.map((d) => (
                <option key={d.serial} value={d.serial} className="bg-[#131523] text-slate-100">
                  {d.model || d.serial} · {d.transport.toUpperCase()} ({translateDeviceState(d.state)})
                </option>
              ))}
            </select>
          )}
          {readyDevices.length > 0 && (
            <span className="text-[11px] text-emerald-400 font-medium whitespace-nowrap">
              · {readyDevices.length} ativo{readyDevices.length > 1 ? 's' : ''}
            </span>
          )}
        </div>

        {/* User profile selector when device has multiple users */}
        {activeDevice?.state === 'device' && users.length > 0 && (
          <div className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#131523] px-2.5 py-1.5">
            <label htmlFor="global-user-select" className="text-[11px] text-slate-400 whitespace-nowrap">
              Perfil:
            </label>
            <select
              id="global-user-select"
              value={selectedUserId}
              onChange={(e) => onSelectUserId(Number(e.target.value))}
              className="bg-transparent text-xs font-medium text-slate-100 focus:outline-none"
            >
              {users.map((u) => (
                <option key={u.id} value={u.id} className="bg-[#131523] text-slate-100">
                  {u.name} (ID {u.id})
                </option>
              ))}
            </select>
          </div>
        )}

        <button
          type="button"
          onClick={onOpenWifiModal}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#141726] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#1B1F33] transition-colors whitespace-nowrap shrink-0"
        >
          <Wifi className="h-3.5 w-3.5 text-violet-400" />
          Conectar Wi-Fi
        </button>

        <button
          type="button"
          onClick={onRefresh}
          aria-label="Atualizar dispositivos e status"
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#141726] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#1B1F33] transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin text-violet-400' : ''}`} />
          Atualizar
        </button>
      </div>
    </header>
  );
};
