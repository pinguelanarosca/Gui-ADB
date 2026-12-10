import {
  Activity,
  Archive,
  ArrowLeftRight,
  Cpu,
  FolderOpen,
  HardDrive,
  History,
  Home,
  LayoutGrid,
  MonitorSmartphone,
  ScrollText,
  Settings,
  ShieldCheck,
  Sliders,
  Sparkles,
  Terminal,
  Users,
} from 'lucide-react';
import React from 'react';
import { NavSectionId } from '../types/adb';

interface NavItem {
  id: NavSectionId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
}

interface SidebarProps {
  activeSection: NavSectionId;
  onSelect: (id: NavSectionId) => void;
  activeOpsCount: number;
  hasUpdateAvailable: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeSection,
  onSelect,
  activeOpsCount,
  hasUpdateAvailable,
  mobileOpen,
  onCloseMobile,
}) => {
  const navItems: NavItem[] = [
    { id: 'dashboard', label: 'Dashboard', icon: Home },
    { id: 'apps', label: 'Aplicativos', icon: LayoutGrid },
    { id: 'cleaner', label: 'Limpeza e Otimização', icon: Sparkles },
    { id: 'storage', label: 'Armazenamento', icon: HardDrive },
    { id: 'files', label: 'Arquivos (Transferência)', icon: FolderOpen },
    { id: 'users', label: 'Usuários e Perfis', icon: Users },
    { id: 'permissions', label: 'Permissões', icon: ShieldCheck },
    { id: 'processes', label: 'Processos (Execução)', icon: Activity },
    { id: 'advanced-settings', label: 'Configurações Avançadas', icon: Sliders },
    { id: 'scrcpy', label: 'Espelhamento e Controle', icon: MonitorSmartphone },
    { id: 'diagnostics', label: 'Diagnóstico', icon: Cpu },
    { id: 'logs', label: 'Logs (Logcat)', icon: ScrollText },
    { id: 'terminal', label: 'Terminal ADB', icon: Terminal },
    { id: 'backup', label: 'Backup e Restauração', icon: Archive },
    { id: 'batch-ops', label: 'Operações em Massa', icon: ArrowLeftRight, badge: activeOpsCount || undefined },
    { id: 'history', label: 'Histórico e Restauração', icon: History },
    { id: 'settings', label: 'Configurações', icon: Settings },
  ];

  const content = (
    <aside className="flex h-full w-[276px] shrink-0 flex-col border-r border-white/[0.07] bg-[#0D0F18] select-none">
      {/* Brand header */}
      <div className="flex items-center gap-3 px-4 py-5 border-b border-white/[0.05]">
        <img
          src="/icon.svg"
          alt="ADB Control Center"
          className="h-9 w-9 shrink-0 rounded-xl"
        />
        <div className="min-w-0">
          <div className="text-[15px] font-bold tracking-tight text-white leading-tight truncate">
            ADB Control Center
          </div>
          <div className="text-[10.5px] text-slate-400 whitespace-nowrap mt-0.5">
            Gerenciamento Avançado de Android
          </div>
        </div>
      </div>

      {/* Navigation list */}
      <nav aria-label="Navegação principal" className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelect(item.id);
                onCloseMobile();
              }}
              className={`group flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-gradient-to-r from-violet-600/25 to-violet-500/10 text-white border border-violet-500/30'
                  : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-100 border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? 'text-violet-400' : 'text-slate-500 group-hover:text-slate-300'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </span>

              {item.badge !== undefined && item.badge > 0 && (
                <span className="tabular-nums text-[11px] font-semibold text-violet-300">
                  {item.badge}
                </span>
              )}

              {item.id === 'settings' && hasUpdateAvailable && (
                <span className="text-[11px] font-semibold text-amber-400">
                  Atualizar
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom local boundary indicator */}
      <div className="border-t border-white/[0.06] px-4 py-3 text-[11px] text-slate-500 flex items-center gap-2">
        <Cpu className="h-3.5 w-3.5 text-slate-500 shrink-0" />
        <span className="truncate">Execução local · Sem root</span>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden lg:block h-full">{content}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">{content}</div>
        </div>
      )}
    </>
  );
};
