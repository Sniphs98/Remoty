import { get } from 'svelte/store';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ZshInstallResultDto } from '$lib/bindings';
import { applyZshInstallComplete, applyZshInstallFailed, applyZshInstallProgress } from '$lib/ipc/router';
import { beginZshInstall, cancelRunningZshInstall, dismissZshInstall, shellOutcome, zshInstall } from './zshInstall';

const result: ZshInstallResultDto = {
  zshPath: '/home/me/.zsh/zsh-bin/bin/zsh',
  zshVersion: '5.8',
  shell: 'profile',
  plugins: ['zsh-autosuggestions'],
  homeFiles: [],
  backups: [],
  profileFile: '/home/me/.profile',
  gitstatusd: null,
  gitstatusOff: null,
  bundledZsh: true,
  offlineCopies: []
};

const step = { index: 2, total: 4, description: 'Preparing zsh' };

beforeEach(() => dismissZshInstall());

describe('zsh install run', () => {
  it('advances only the host it is for, and only while running', () => {
    beginZshInstall('web-1', true);
    applyZshInstallProgress({ hostName: 'db-1', step });
    expect(get(zshInstall)?.phase).toEqual({ kind: 'running', step: null });
    applyZshInstallProgress({ hostName: 'web-1', step });
    expect(get(zshInstall)).toEqual({ hostName: 'web-1', setDefaultShell: true, phase: { kind: 'running', step } });
    applyZshInstallComplete({ hostName: 'web-1', result });
    applyZshInstallProgress({ hostName: 'web-1', step });
    expect(get(zshInstall)).toEqual({ hostName: 'web-1', setDefaultShell: true, phase: { kind: 'complete', result } });
  });

  it('shows an outcome even after the panel was dismissed', () => {
    beginZshInstall('web-1', false);
    dismissZshInstall();
    applyZshInstallFailed({ hostName: 'web-1', error: 'no tar' });
    expect(get(zshInstall)).toEqual({ hostName: 'web-1', setDefaultShell: false, phase: { kind: 'failed', error: 'no tar' } });
  });

  it('a canceled run closes the panel instead of showing an error', () => {
    beginZshInstall('web-1', true);
    applyZshInstallFailed({ hostName: 'web-1', error: 'canceled', canceled: true });
    expect(get(zshInstall)).toBeNull();
    beginZshInstall('web-1', true);
    applyZshInstallFailed({ hostName: 'db-1', error: 'canceled', canceled: true });
    expect(get(zshInstall)?.hostName).toBe('web-1');
  });

  it('closing a running panel cancels the install; closing a finished one does not', async () => {
    const canceled: string[] = [];
    const cancel = async (host: string) => {
      canceled.push(host);
    };
    beginZshInstall('web-1', true);
    cancelRunningZshInstall(get(zshInstall), cancel);
    expect(get(zshInstall)).toBeNull();
    applyZshInstallComplete({ hostName: 'web-1', result });
    cancelRunningZshInstall(get(zshInstall), cancel);
    expect(canceled).toEqual(['web-1']);
    expect(get(zshInstall)).toBeNull();
  });

  it('says what happened to the login shell', () => {
    expect(shellOutcome(result)).toContain('/home/me/.profile');
    expect(shellOutcome({ ...result, shell: 'changed' })).toContain('login shell');
    expect(shellOutcome({ ...result, shell: 'unchanged' })).toContain(result.zshPath);
  });
});
