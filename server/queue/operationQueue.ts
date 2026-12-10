import { EventEmitter } from 'events';
import path from 'path';
import fs from 'fs';
import { AdbRunner } from '../adb/runner';
import {
  isEssentialPackage,
  isSafeCleanPath,
  isValidPackageName,
  isValidPermissionName,
} from '../adb/safety';
import { LocalStore } from '../storage';
import { OperationItemResult, OperationJob, OperationType } from '../types';

export interface EnqueueJobRequest {
  title: string;
  type: OperationType;
  deviceSerial: string;
  userId?: number;
  destructive?: boolean;
  items: Array<{
    target: string;
    params?: Record<string, unknown>;
  }>;
}

export class OperationQueue extends EventEmitter {
  private queue: OperationJob[] = [];
  private activeJob: OperationJob | null = null;
  private cancelledIds = new Set<string>();
  private processing = false;
  private idleResolvers: Array<() => void> = [];

  constructor(
    private adb: AdbRunner,
    private store: LocalStore,
  ) {
    super();
  }

  getActiveAndPending(): OperationJob[] {
    const list: OperationJob[] = [];
    if (this.activeJob) list.push(this.activeJob);
    list.push(...this.queue);
    return list;
  }

  getActiveCount(): number {
    return (this.activeJob ? 1 : 0) + this.queue.length;
  }

  hasActiveOperations(): boolean {
    return this.activeJob !== null || this.queue.length > 0;
  }

  waitUntilIdle(): Promise<void> {
    if (!this.hasActiveOperations()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.idleResolvers.push(resolve);
    });
  }

  private notifyIdleIfDone(): void {
    if (!this.hasActiveOperations()) {
      while (this.idleResolvers.length > 0) {
        const resolve = this.idleResolvers.shift();
        resolve?.();
      }
    }
  }

  enqueue(req: EnqueueJobRequest): OperationJob {
    const id = `op-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const job: OperationJob = {
      id,
      title: req.title,
      type: req.type,
      deviceSerial: req.deviceSerial,
      userId: typeof req.userId === 'number' ? req.userId : 0,
      destructive: Boolean(req.destructive),
      status: 'pending',
      progress: 0,
      totalItems: req.items.length,
      completedItems: 0,
      createdAt: new Date().toISOString(),
      results: [],
      reversibleCount: 0,
    };

    // Attach internal execution items map
    (job as OperationJob & { _items?: EnqueueJobRequest['items'] })._items = req.items;

    this.queue.push(job);
    this.store.addOperationJob(this.stripInternal(job));
    this.emit('job:update', this.stripInternal(job));
    void this.processNext();
    return this.stripInternal(job);
  }

  cancelJob(jobId: string): { cancelled: boolean; status: string } {
    const pendingIdx = this.queue.findIndex((j) => j.id === jobId);
    if (pendingIdx >= 0) {
      const [job] = this.queue.splice(pendingIdx, 1);
      job.status = 'cancelled';
      job.finishedAt = new Date().toISOString();
      this.store.updateOperationJob(this.stripInternal(job));
      this.emit('job:update', this.stripInternal(job));
      this.notifyIdleIfDone();
      return { cancelled: true, status: 'cancelled' };
    }
    if (this.activeJob && this.activeJob.id === jobId) {
      this.cancelledIds.add(jobId);
      return { cancelled: true, status: 'cancelling' };
    }
    return { cancelled: false, status: 'not_found' };
  }

  private stripInternal(job: OperationJob & { _items?: unknown }): OperationJob {
    const copy = { ...job };
    delete copy._items;
    return copy;
  }

  private async processNext(): Promise<void> {
    if (this.processing) return;
    this.processing = true;

    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift()!;
        this.activeJob = job;
        const internalItems =
          ((job as OperationJob & { _items?: EnqueueJobRequest['items'] })._items) || [];

        job.status = 'running';
        job.startedAt = new Date().toISOString();
        this.store.updateOperationJob(this.stripInternal(job));
        this.emit('job:update', this.stripInternal(job));

        for (let i = 0; i < internalItems.length; i++) {
          if (this.cancelledIds.has(job.id)) {
            job.status = 'cancelled';
            break;
          }

          const item = internalItems[i];
          job.currentTarget = item.target;
          this.emit('job:update', this.stripInternal(job));

          const result = await this.executeItem(job, item.target, item.params || {});
          job.results.push(result);
          if (result.reversible) job.reversibleCount++;
          job.completedItems = i + 1;
          job.progress = internalItems.length > 0 ? Math.round(((i + 1) / internalItems.length) * 100) : 100;

          this.store.updateOperationJob(this.stripInternal(job));
          this.emit('job:update', this.stripInternal(job));
        }

        if (this.cancelledIds.has(job.id)) {
          this.cancelledIds.delete(job.id);
          job.status = 'cancelled';
        } else {
          const successes = job.results.filter((r) => r.success).length;
          if (successes === job.results.length) job.status = 'completed';
          else if (successes > 0) job.status = 'partial';
          else job.status = 'failed';
        }

        job.currentTarget = undefined;
        job.finishedAt = new Date().toISOString();
        if (job.status === 'completed' || job.status === 'partial') {
          job.progress = 100;
        }

        this.store.updateOperationJob(this.stripInternal(job));
        this.emit('job:update', this.stripInternal(job));
        this.activeJob = null;
      }
    } finally {
      this.activeJob = null;
      this.processing = false;
      this.notifyIdleIfDone();
    }
  }

  private async executeItem(
    job: OperationJob,
    target: string,
    params: Record<string, unknown>,
  ): Promise<OperationItemResult> {
    const serial = job.deviceSerial;
    const userId = job.userId;
    const settings = this.store.getSettings();

    try {
      switch (job.type) {
        case 'app_uninstall': {
          if (!isValidPackageName(target)) {
            return { target, success: false, message: 'Nome de pacote inválido.' };
          }
          const essential = isEssentialPackage(target);
          if (settings.protectEssentialPackages && essential.essential && !params.forceEssential) {
            return {
              target,
              success: false,
              message: `Bloqueado por proteção de componente crítico: ${essential.reason}`,
            };
          }
          const keepData = Boolean(params.keepData);
          const args = ['pm', 'uninstall'];
          if (keepData) args.push('-k');
          args.push('--user', String(userId), target);
          const res = await this.adb.runShell(serial, args, 20000);
          const ok = res.exitCode === 0 && !res.stdout.includes('Failure');
          return {
            target,
            success: ok,
            message: ok ? `Desinstalado para usuário ${userId}` : res.stdout || res.stderr || 'Falha ao desinstalar',
            stdout: res.stdout,
            stderr: res.stderr,
            reversible: ok && Boolean(params.isSystem),
            revertPayload: ok && Boolean(params.isSystem)
              ? { action: 'install-existing', params: { packageName: target, userId } }
              : undefined,
          };
        }

        case 'app_disable': {
          if (!isValidPackageName(target)) {
            return { target, success: false, message: 'Nome de pacote inválido.' };
          }
          const essential = isEssentialPackage(target);
          if (settings.protectEssentialPackages && essential.essential) {
            return {
              target,
              success: false,
              message: `Bloqueado por proteção de componente crítico: ${essential.reason}`,
            };
          }
          const res = await this.adb.runShell(serial, ['pm', 'disable-user', '--user', String(userId), target], 12000);
          const ok = res.exitCode === 0 && !res.stderr.includes('SecurityException');
          return {
            target,
            success: ok,
            message: ok ? `Desativado para usuário ${userId}` : res.stderr || res.stdout || 'Falha ao desativar',
            stdout: res.stdout,
            stderr: res.stderr,
            reversible: ok,
            revertPayload: ok ? { action: 'enable', params: { packageName: target, userId } } : undefined,
          };
        }

        case 'app_enable': {
          if (!isValidPackageName(target)) {
            return { target, success: false, message: 'Nome de pacote inválido.' };
          }
          const res = await this.adb.runShell(serial, ['pm', 'enable', '--user', String(userId), target], 12000);
          const ok = res.exitCode === 0;
          return {
            target,
            success: ok,
            message: ok ? `Reativado para usuário ${userId}` : res.stderr || res.stdout || 'Falha ao reativar',
            stdout: res.stdout,
            stderr: res.stderr,
            reversible: ok,
            revertPayload: ok ? { action: 'disable', params: { packageName: target, userId } } : undefined,
          };
        }

        case 'app_restore': {
          if (!isValidPackageName(target)) {
            return { target, success: false, message: 'Nome de pacote inválido.' };
          }
          const res = await this.adb.runShell(serial, ['cmd', 'package', 'install-existing', '--user', String(userId), target], 15000);
          const ok = res.exitCode === 0 && !res.stdout.includes('Failure');
          return {
            target,
            success: ok,
            message: ok ? `Restaurado para usuário ${userId}` : res.stdout || res.stderr || 'Não foi possível restaurar (app pode não existir mais na partição de sistema)',
            stdout: res.stdout,
            stderr: res.stderr,
          };
        }

        case 'app_export_apk': {
          if (!isValidPackageName(target)) {
            return { target, success: false, message: 'Nome de pacote inválido.' };
          }
          const pathRes = await this.adb.runShell(serial, ['pm', 'path', target], 8000);
          const apkLines = pathRes.stdout
            .split(/\r?\n/)
            .map((l) => l.trim().replace(/^package:/, ''))
            .filter(Boolean);
          if (apkLines.length === 0) {
            return { target, success: false, message: 'Caminho do APK não encontrado no dispositivo.' };
          }
          const exportRoot = path.resolve(settings.defaultExportDir, 'apks', target);
          fs.mkdirSync(exportRoot, { recursive: true });
          const pulled: string[] = [];
          for (const remoteApk of apkLines) {
            const dest = path.resolve(exportRoot, path.basename(remoteApk));
            if (!dest.startsWith(exportRoot + path.sep)) continue;
            const pRes = await this.adb.runDeviceAdb(serial, ['pull', remoteApk, dest], 60000);
            if (pRes.exitCode === 0) pulled.push(dest);
          }
          return {
            target,
            success: pulled.length > 0,
            message: pulled.length > 0 ? `Exportado para ${exportRoot} (${pulled.length} arquivo(s))` : 'Falha ao exportar APK',
          };
        }

        case 'app_clear_cache': {
          // Safe cache cleaning on shared external cache dir without wiping user app data
          if (!isValidPackageName(target)) {
            return { target, success: false, message: 'Nome de pacote inválido.' };
          }
          const extCache = `/sdcard/Android/data/${target}/cache`;
          const res = await this.adb.runShell(serial, ['rm', '-rf', extCache], 10000);
          const ok = res.exitCode === 0;
          return {
            target,
            success: ok,
            message: ok
              ? 'Cache externo limpo (dados internos e logins preservados)'
              : res.stderr || 'Sem permissão para acessar cache externo (Android 11+ Scoped Storage)',
            stdout: res.stdout,
            stderr: res.stderr,
          };
        }

        case 'app_clear_data': {
          if (!isValidPackageName(target)) {
            return { target, success: false, message: 'Nome de pacote inválido.' };
          }
          const essential = isEssentialPackage(target);
          if (settings.protectEssentialPackages && essential.essential) {
            return {
              target,
              success: false,
              message: `Bloqueado: limpar dados de componente crítico (${essential.reason}) pode desestabilizar o sistema.`,
            };
          }
          const res = await this.adb.runShell(serial, ['pm', 'clear', '--user', String(userId), target], 15000);
          const ok = res.exitCode === 0 && res.stdout.includes('Success');
          return {
            target,
            success: ok,
            message: ok ? `Dados integrais do app limpos (usuário ${userId})` : res.stdout || res.stderr || 'Falha ao limpar dados',
            stdout: res.stdout,
            stderr: res.stderr,
          };
        }

        case 'clean_trim_caches': {
          const res = await this.adb.runShell(serial, ['pm', 'trim-caches', '999999999999'], 20000);
          const ok = res.exitCode === 0;
          return {
            target,
            success: ok,
            message: ok ? 'Caches temporários liberados pelo Android (pm trim-caches)' : res.stderr || 'Falha no trim-caches',
            stdout: res.stdout,
            stderr: res.stderr,
          };
        }

        case 'clean_paths': {
          if (target === '__trim_caches__') {
            const res = await this.adb.runShell(serial, ['pm', 'trim-caches', '999999999999'], 20000);
            return {
              target: 'Cache Global (pm trim-caches)',
              success: res.exitCode === 0,
              message: res.exitCode === 0 ? 'Cache global reduzido pelo sistema' : res.stderr || 'Falha',
            };
          }
          if (target === '__thumbnails__') {
            const res = await this.adb.runShell(serial, ['rm', '-rf', '/sdcard/DCIM/.thumbnails/*', '/sdcard/Pictures/.thumbnails/*'], 15000);
            return {
              target: 'Miniaturas (.thumbnails)',
              success: res.exitCode === 0,
              message: res.exitCode === 0 ? 'Miniaturas em cache removidas' : res.stderr || 'Falha ao limpar miniaturas',
            };
          }
          if (target === '__empty_dirs__') {
            const res = await this.adb.runShell(serial, ['find', '/sdcard', '-maxdepth', '3', '-type', 'd', '-empty', '-delete'], 15000);
            return {
              target: 'Pastas vazias',
              success: res.exitCode === 0,
              message: res.exitCode === 0 ? 'Pastas vazias residuais removidas' : res.stderr || 'Falha ao remover pastas vazias',
            };
          }
          if (!isSafeCleanPath(target)) {
            return { target, success: false, message: 'Caminho protegido fora do escopo seguro de limpeza.' };
          }
          const res = await this.adb.deleteAndroidPath(serial, target);
          return {
            target,
            success: res.exitCode === 0,
            message: res.exitCode === 0 ? 'Arquivo/pasta removido' : res.stderr || 'Falha ao remover',
          };
        }

        case 'permission_grant':
        case 'permission_revoke': {
          const packageName = String(params.packageName || '');
          const permission = target;
          const grant = job.type === 'permission_grant';
          if (!isValidPackageName(packageName) || !isValidPermissionName(permission)) {
            return { target, success: false, message: 'Pacote ou permissão inválida.' };
          }
          const res = await this.adb.setAppPermission(serial, packageName, permission, grant, userId);
          const ok = res.exitCode === 0;
          return {
            target: `${packageName} -> ${permission}`,
            success: ok,
            message: ok ? (grant ? 'Permissão concedida' : 'Permissão revogada') : res.stderr || res.stdout || 'Permissão não alterável via ADB',
            reversible: ok,
            revertPayload: ok
              ? {
                  action: grant ? 'revoke_permission' : 'grant_permission',
                  params: { packageName, permission, userId },
                }
              : undefined,
          };
        }

        case 'process_force_stop': {
          if (!isValidPackageName(target)) {
            return { target, success: false, message: 'Pacote inválido.' };
          }
          const res = await this.adb.forceStopApp(serial, target, userId);
          return {
            target,
            success: res.exitCode === 0,
            message: res.exitCode === 0 ? 'Processo encerrado (force-stop)' : res.stderr || 'Falha ao encerrar',
          };
        }

        case 'setting_update': {
          const namespace = String(params.namespace || '');
          const key = String(params.key || target);
          const value = String(params.value ?? '');
          const previousValue = params.previousValue !== undefined ? String(params.previousValue) : null;

          if (namespace === 'wm') {
            if (key === 'density') {
              const args = value === 'reset' ? ['wm', 'density', 'reset'] : ['wm', 'density', value];
              const res = await this.adb.runShell(serial, args, 8000);
              return {
                target: 'wm density',
                success: res.exitCode === 0,
                message: res.exitCode === 0 ? `Densidade ajustada para ${value}` : res.stderr,
                reversible: res.exitCode === 0,
                revertPayload: res.exitCode === 0 ? { action: 'wm_reset', params: { key: 'density', previousValue } } : undefined,
              };
            }
            if (key === 'size') {
              const args = value === 'reset' ? ['wm', 'size', 'reset'] : ['wm', 'size', value];
              const res = await this.adb.runShell(serial, args, 8000);
              return {
                target: 'wm size',
                success: res.exitCode === 0,
                message: res.exitCode === 0 ? `Resolução ajustada para ${value}` : res.stderr,
                reversible: res.exitCode === 0,
                revertPayload: res.exitCode === 0 ? { action: 'wm_reset', params: { key: 'size', previousValue } } : undefined,
              };
            }
          }

          if (!['system', 'secure', 'global'].includes(namespace) || !/^[a-zA-Z0-9_.-]+$/.test(key)) {
            return { target, success: false, message: 'Namespace ou chave de configuração inválida.' };
          }
          const res = await this.adb.runShell(serial, ['settings', 'put', namespace, key, value], 8000);
          const ok = res.exitCode === 0;
          return {
            target: `${namespace}.${key}`,
            success: ok,
            message: ok ? `Atualizado para "${value}"` : res.stderr || 'Falha ao atualizar configuração',
            reversible: ok && previousValue !== null,
            revertPayload:
              ok && previousValue !== null
                ? { action: 'setting_put', params: { namespace, key, value: previousValue } }
                : undefined,
          };
        }

        case 'file_delete': {
          if (!isSafeCleanPath(target)) {
            return { target, success: false, message: 'Caminho protegido fora de /sdcard/.' };
          }
          const res = await this.adb.deleteAndroidPath(serial, target);
          return {
            target,
            success: res.exitCode === 0,
            message: res.exitCode === 0 ? 'Arquivo excluído com sucesso' : res.stderr || 'Falha ao excluir arquivo',
          };
        }

        case 'device_reboot': {
          const mode = String(params.mode || 'system');
          const args = mode === 'system' ? ['reboot'] : ['reboot', mode];
          const res = await this.adb.runDeviceAdb(serial, args, 10000);
          return {
            target: `reboot (${mode})`,
            success: res.exitCode === 0,
            message: res.exitCode === 0 ? `Reinicialização (${mode}) enviada` : res.stderr,
          };
        }

        default:
          return { target, success: false, message: `Tipo de operação não suportado: ${job.type}` };
      }
    } catch (err) {
      return {
        target,
        success: false,
        message: err instanceof Error ? err.message : 'Erro inesperado na execução',
      };
    }
  }

  async revertJob(jobId: string): Promise<OperationJob> {
    const job = this.store.getOperationJob(jobId);
    if (!job) {
      throw new Error('Operação não encontrada no histórico.');
    }
    const reversibleItems = job.results.filter((r) => r.reversible && r.revertPayload);
    if (reversibleItems.length === 0) {
      throw new Error('Esta operação não possui itens tecnicamente reversíveis.');
    }

    const revertResults: OperationItemResult[] = [];
    for (const item of reversibleItems) {
      const payload = item.revertPayload!;
      const p = payload.params;
      let resMsg = '';
      let ok = false;

      if (payload.action === 'install-existing') {
        const res = await this.adb.runShell(
          job.deviceSerial,
          ['cmd', 'package', 'install-existing', '--user', String(p.userId ?? job.userId), String(p.packageName)],
          15000,
        );
        ok = res.exitCode === 0 && !res.stdout.includes('Failure');
        resMsg = ok ? 'App restaurado via install-existing' : res.stdout || res.stderr;
      } else if (payload.action === 'enable') {
        const res = await this.adb.runShell(
          job.deviceSerial,
          ['pm', 'enable', '--user', String(p.userId ?? job.userId), String(p.packageName)],
          12000,
        );
        ok = res.exitCode === 0;
        resMsg = ok ? 'App reativado' : res.stderr || res.stdout;
      } else if (payload.action === 'disable') {
        const res = await this.adb.runShell(
          job.deviceSerial,
          ['pm', 'disable-user', '--user', String(p.userId ?? job.userId), String(p.packageName)],
          12000,
        );
        ok = res.exitCode === 0;
        resMsg = ok ? 'App desativado novamente' : res.stderr || res.stdout;
      } else if (payload.action === 'grant_permission' || payload.action === 'revoke_permission') {
        const grant = payload.action === 'grant_permission';
        const res = await this.adb.setAppPermission(
          job.deviceSerial,
          String(p.packageName),
          String(p.permission),
          grant,
          Number(p.userId ?? job.userId),
        );
        ok = res.exitCode === 0;
        resMsg = ok ? (grant ? 'Permissão restaurada' : 'Permissão revogada novamente') : res.stderr;
      } else if (payload.action === 'setting_put') {
        const res = await this.adb.runShell(
          job.deviceSerial,
          ['settings', 'put', String(p.namespace), String(p.key), String(p.value)],
          8000,
        );
        ok = res.exitCode === 0;
        resMsg = ok ? `Valor restaurado para "${p.value}"` : res.stderr;
      } else if (payload.action === 'wm_reset') {
        const key = String(p.key);
        const prev = p.previousValue ? String(p.previousValue) : 'reset';
        const res = await this.adb.runShell(job.deviceSerial, ['wm', key, prev], 8000);
        ok = res.exitCode === 0;
        resMsg = ok ? `wm ${key} restaurado` : res.stderr;
      }

      revertResults.push({
        target: item.target,
        success: ok,
        message: resMsg,
      });
    }

    job.revertedAt = new Date().toISOString();
    this.store.updateOperationJob(job);

    const revertJobRecord: OperationJob = {
      id: `rev-${Date.now()}`,
      title: `Reversão: ${job.title}`,
      type: 'batch_custom',
      deviceSerial: job.deviceSerial,
      userId: job.userId,
      destructive: false,
      status: revertResults.every((r) => r.success) ? 'completed' : revertResults.some((r) => r.success) ? 'partial' : 'failed',
      progress: 100,
      totalItems: revertResults.length,
      completedItems: revertResults.length,
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      results: revertResults,
      reversibleCount: 0,
    };

    this.store.addOperationJob(revertJobRecord);
    this.emit('job:update', revertJobRecord);
    return revertJobRecord;
  }
}
