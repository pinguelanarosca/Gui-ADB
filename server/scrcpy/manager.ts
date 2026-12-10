import { ChildProcess, execFile, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { isValidDeviceSerial } from '../adb/safety';
import { ScrcpyCapabilities } from '../types';

const execFileAsync = promisify(execFile);

export interface ScrcpyOptions {
  serial: string;
  maxSize?: number;
  videoBitRateMbps?: number;
  maxFps?: number;
  stayAwake?: boolean;
  turnScreenOff?: boolean;
  showTouches?: boolean;
  noAudio?: boolean;
  borderless?: boolean;
  fullscreen?: boolean;
  noControl?: boolean;
  alwaysOnTop?: boolean;
  lockOrientation?: string;
  noClipboardAutosync?: boolean;
  recordFile?: string;
}

export interface ScrcpySessionInfo {
  id: string;
  serial: string;
  pid: number | undefined;
  startedAt: string;
  options: ScrcpyOptions;
  recordingPath?: string;
  logs: string[];
}

export function parseScrcpyCapabilities(versionOut: string, helpOut: string, available: boolean): ScrcpyCapabilities {
  const verMatch = versionOut.match(/scrcpy\s+([\d.]+)/i);
  const help = helpOut || '';
  return {
    available,
    version: verMatch ? verMatch[1] : null,
    supportsFullscreen: help.includes('--fullscreen'),
    supportsNoAudio: help.includes('--no-audio'),
    supportsNoControl: help.includes('--no-control'),
    supportsNoClipboardAutosync: help.includes('--no-clipboard-autosync'),
    orientationFlag: help.includes('--lock-video-orientation') || !help.includes('--orientation=') ? 'lock-video-orientation' : 'orientation',
  };
}

export class ScrcpyManager {
  private sessions = new Map<string, { proc: ChildProcess; info: ScrcpySessionInfo }>();
  private cachedCapabilities: ScrcpyCapabilities | null = null;

  getSessions(): ScrcpySessionInfo[] {
    return Array.from(this.sessions.values()).map((s) => s.info);
  }

  async detectCapabilities(): Promise<ScrcpyCapabilities> {
    if (this.cachedCapabilities) return this.cachedCapabilities;
    try {
      const [verRes, helpRes] = await Promise.all([
        execFileAsync('scrcpy', ['--version'], { timeout: 4000 }),
        execFileAsync('scrcpy', ['--help'], { timeout: 4000 }).catch(() => ({ stdout: '', stderr: '' })),
      ]);
      this.cachedCapabilities = parseScrcpyCapabilities(verRes.stdout || '', helpRes.stdout || '', true);
      return this.cachedCapabilities;
    } catch {
      const fallback = parseScrcpyCapabilities('', '', false);
      this.cachedCapabilities = fallback;
      return fallback;
    }
  }

  async startSession(opts: ScrcpyOptions, exportDir: string): Promise<ScrcpySessionInfo> {
    if (!isValidDeviceSerial(opts.serial)) {
      throw new Error('Serial do dispositivo inválido.');
    }

    if (this.sessions.has(opts.serial)) {
      this.stopSession(opts.serial);
    }

    const caps = await this.detectCapabilities();
    const args: string[] = ['--serial', opts.serial];

    if (opts.maxSize && Number.isFinite(opts.maxSize) && opts.maxSize >= 360 && opts.maxSize <= 2560) {
      args.push('--max-size', String(Math.round(opts.maxSize)));
    }
    if (opts.videoBitRateMbps && Number.isFinite(opts.videoBitRateMbps) && opts.videoBitRateMbps >= 1 && opts.videoBitRateMbps <= 50) {
      args.push('--video-bit-rate', `${Math.round(opts.videoBitRateMbps)}M`);
    }
    if (opts.maxFps && Number.isFinite(opts.maxFps) && opts.maxFps >= 15 && opts.maxFps <= 120) {
      args.push('--max-fps', String(Math.round(opts.maxFps)));
    }
    if (opts.stayAwake) args.push('--stay-awake');
    if (opts.turnScreenOff) args.push('--turn-screen-off');
    if (opts.showTouches) args.push('--show-touches');
    if (opts.noAudio) args.push('--no-audio');
    if (opts.borderless) args.push('--window-borderless');
    if (opts.fullscreen) args.push('--fullscreen');
    if (opts.noControl) args.push('--no-control');
    if (opts.alwaysOnTop) args.push('--always-on-top');
    if (opts.noClipboardAutosync) args.push('--no-clipboard-autosync');
    if (opts.lockOrientation && ['0', '1', '2', '3'].includes(String(opts.lockOrientation))) {
      args.push(
        caps.orientationFlag === 'orientation'
          ? `--orientation=${['0', '90', '180', '270'][Number(opts.lockOrientation)]}`
          : `--lock-video-orientation=${opts.lockOrientation}`,
      );
    }

    let recordingPath: string | undefined;
    if (opts.recordFile) {
      const safeName = path.basename(opts.recordFile).replace(/[^a-zA-Z0-9._-]/g, '_');
      const finalName = safeName.endsWith('.mp4') ? safeName : `${safeName}.mp4`;
      fs.mkdirSync(exportDir, { recursive: true });
      recordingPath = path.resolve(exportDir, finalName);
      if (!recordingPath.startsWith(path.resolve(exportDir) + path.sep)) {
        throw new Error('Caminho de gravação inválido.');
      }
      args.push('--record', recordingPath);
    }

    const proc = spawn('scrcpy', args, { shell: false });
    const info: ScrcpySessionInfo = {
      id: `scrcpy-${Date.now()}`,
      serial: opts.serial,
      pid: proc.pid,
      startedAt: new Date().toISOString(),
      options: opts,
      recordingPath,
      logs: [],
    };

    const appendLog = (chunk: Buffer) => {
      const lines = chunk.toString('utf-8').split(/\r?\n/).filter(Boolean);
      info.logs = [...info.logs, ...lines].slice(-50);
    };

    proc.stdout?.on('data', appendLog);
    proc.stderr?.on('data', appendLog);

    this.sessions.set(opts.serial, { proc, info });

    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(info);
        }
      }, 650);

      proc.on('error', (err) => {
        info.logs.push(`Erro ao iniciar scrcpy: ${err.message}`);
        this.sessions.delete(opts.serial);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Falha ao iniciar scrcpy: ${err.message}`));
        }
      });

      proc.on('exit', (code) => {
        info.logs.push(`scrcpy finalizado (código ${code ?? 0})`);
        this.sessions.delete(opts.serial);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (code === 0) {
            resolve(info);
          } else {
            const detail = info.logs.slice(-4).join(' | ');
            reject(new Error(`scrcpy encerrou prematuramente (código ${code ?? 1})${detail ? `: ${detail}` : ''}`));
          }
        }
      });
    });
  }

  stopSession(serial: string): boolean {
    const entry = this.sessions.get(serial);
    if (!entry) return false;
    entry.proc.kill('SIGTERM');
    this.sessions.delete(serial);
    return true;
  }

  stopAll(): void {
    for (const serial of this.sessions.keys()) {
      this.stopSession(serial);
    }
  }
}
