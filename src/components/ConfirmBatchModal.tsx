import { AlertTriangle, ShieldAlert, X } from 'lucide-react';
import React from 'react';

interface ConfirmBatchModalProps {
  open: boolean;
  title: string;
  description: string;
  deviceSerial: string;
  userId: number;
  targets: string[];
  destructive?: boolean;
  warningNote?: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmBatchModal: React.FC<ConfirmBatchModalProps> = ({
  open,
  title,
  description,
  deviceSerial,
  userId,
  targets,
  destructive = true,
  warningNote,
  confirmLabel = 'Confirmar Execução em Lote',
  onConfirm,
  onCancel,
}) => {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-batch-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs"
    >
      <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#121420] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                destructive ? 'bg-rose-500/15 text-rose-400' : 'bg-amber-500/15 text-amber-400'
              }`}
            >
              {destructive ? <ShieldAlert className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}
            </div>
            <div>
              <h2 id="confirm-batch-title" className="text-base font-bold text-white">
                {title}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Dispositivo: <span className="font-mono text-slate-200">{deviceSerial}</span> · Usuário ID:{' '}
                <span className="font-mono text-slate-200">{userId}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Fechar confirmação"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-4 text-sm text-slate-300 leading-relaxed">{description}</p>

        {warningNote && (
          <div className="mt-3 rounded-xl border border-amber-500/25 bg-amber-500/10 p-3 text-xs text-amber-200">
            {warningNote}
          </div>
        )}

        <div className="mt-4">
          <div className="text-xs font-medium text-slate-400 mb-1.5">
            Itens selecionados ({targets.length}):
          </div>
          <div className="max-h-40 overflow-y-auto rounded-xl border border-white/[0.06] bg-[#0B0C14] p-2.5 space-y-1 font-mono text-xs text-slate-300">
            {targets.slice(0, 50).map((t) => (
              <div key={t} className="truncate">
                {t}
              </div>
            ))}
            {targets.length > 50 && (
              <div className="text-slate-500">... e mais {targets.length - 50} item(ns)</div>
            )}
          </div>
        </div>

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-white/10 bg-[#181B2A] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-[#202438] transition-colors"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`rounded-xl px-4 py-2 text-xs font-semibold text-white transition-colors ${
              destructive
                ? 'bg-rose-600 hover:bg-rose-500'
                : 'bg-violet-600 hover:bg-violet-500'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
