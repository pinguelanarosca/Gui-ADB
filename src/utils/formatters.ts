export function formatBytes(bytes: number | null | undefined, decimals = 1): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return 'N/D';
  if (bytes === 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  const val = bytes / Math.pow(k, i);
  return `${val.toFixed(dm).replace('.', ',')} ${sizes[i]}`;
}

export function formatPercent(part: number | null | undefined, total: number | null | undefined): number {
  if (!part || !total || total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((part / total) * 100)));
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return 'N/D';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Nunca';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function translateDeviceState(state: string): string {
  switch (state) {
    case 'device':
      return 'Conectado';
    case 'unauthorized':
      return 'Não autorizado (confirme na tela do celular)';
    case 'offline':
      return 'Offline';
    case 'recovery':
      return 'Modo Recovery';
    case 'sideload':
      return 'Modo Sideload';
    default:
      return state;
  }
}

export function translateOperationStatus(status: string): string {
  switch (status) {
    case 'pending':
      return 'Na fila';
    case 'running':
      return 'Em execução';
    case 'completed':
      return 'Concluído';
    case 'partial':
      return 'Parcial';
    case 'failed':
      return 'Falhou';
    case 'cancelled':
      return 'Cancelado';
    default:
      return status;
  }
}

export function translateUpdaterPhase(phase: string): string {
  switch (phase) {
    case 'idle':
      return 'Ocioso';
    case 'checking':
      return 'Verificando repositório...';
    case 'up_to_date':
      return 'Atualizado';
    case 'available':
      return 'Atualização disponível';
    case 'waiting_adb':
      return 'Aguardando operações ADB...';
    case 'downloading':
      return 'Baixando atualização...';
    case 'installing_deps':
      return 'Atualizando dependências...';
    case 'building':
      return 'Compilando build de produção...';
    case 'validating':
      return 'Validando integridade...';
    case 'installing':
      return 'Instalando nova versão...';
    case 'restarting':
      return 'Reiniciando aplicação...';
    case 'rolled_back':
      return 'Rollback automático executado';
    case 'error':
      return 'Erro na atualização';
    default:
      return phase;
  }
}
