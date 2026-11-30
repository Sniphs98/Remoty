import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SshSession } from '../ssh/session.js';
import { testTargetHost } from '../../testSupport/sshTestTarget.js';
import { installZsh } from './install.js';
import { saveZshProfile } from './profile.js';

/** A terminal tab as the app opens one: a pty, `xterm-256color`, the login shell. */
async function openTerminal(session: SshSession) {
  const channel = await session.openShell(120, 30);
  let output = '';
  channel.on('data', (d: Buffer) => {
    output += d.toString('utf-8');
  });
  return {
    get output() {
      return output;
    },
    type(text: string) {
      channel.write(text);
    },
    /** Resolves with everything printed so far once `pattern` shows up. */
    async waitFor(pattern: RegExp, timeoutMs = 15_000): Promise<string> {
      const start = Date.now();
      while (!pattern.test(output)) {
        if (Date.now() - start > timeoutMs) {
          throw new Error(`timed out waiting for ${pattern} — the terminal printed: ${JSON.stringify(output)}`);
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return output;
    },
    close() {
      channel.end();
    }
  };
}

describe('installZsh against the test target', () => {
  let session: SshSession;
  let profileDir: string;

  beforeAll(async () => {
    session = await SshSession.connect(testTargetHost());
    profileDir = await mkdtemp(join(tmpdir(), 'remoty-zsh-it-'));
    await session.runShell('rm -rf ~/.zsh ~/.zshrc ~/.zshrc.remoty-backup-*');
  });

  afterAll(async () => {
    await session.runShell('rm -rf ~/.zsh ~/.zshrc ~/.zshrc.remoty-backup-* ~/.remoty-zsh-staging');
    session.disconnect();
    await rm(profileDir, { recursive: true, force: true });
  });

  it('installs zsh with its plugins on a server that has neither', async () => {
    await saveZshProfile(
      {
        zshrc: 'PROMPT="%F{cyan}it>%f "\nsource ~/.zsh/plugins.zsh\n',
        plugins: 'zsh-users/zsh-autosuggestions\nzsh-users/zsh-syntax-highlighting\n',
        theme: ''
      },
      profileDir
    );

    const result = await installZsh(session, { setDefaultShell: false, profileDir }, () => undefined);

    expect(result.plugins).toEqual(['zsh-autosuggestions', 'zsh-syntax-highlighting']);
    expect(result.zshPath).toMatch(/\/zsh$/);
    expect(result.zshVersion).toMatch(/^5\./);

    const check = await session.runShell(
      `${result.zshPath} -ic 'print -r -- "$PROMPT"; (( $+functions[_zsh_autosuggest_start] )) && echo autosuggestions; (( $+functions[_zsh_highlight] )) && echo highlighting' </dev/null`,
      60_000
    );
    expect(check.stdout).toContain('it>');
    expect(check.stdout).toContain('autosuggestions');
    expect(check.stdout).toContain('highlighting');
  }, 120_000);

  // The checks above run zsh without a terminal, so they cannot see whether zsh found its
  // terminfo. Without it zsh cannot move the cursor back, and every key typed shows twice
  // (`ls` → `lls`). These run in a pty, the way a terminal tab does.
  it('a terminal tab lands in zsh, and zsh knows the terminal', async () => {
    const term = await openTerminal(session);
    try {
      await term.waitFor(/it>/);
      term.type('zmodload zsh/terminfo; print -r -- "Z=$ZSH_VERSION:${#terminfo[cub1]}:$terminfo[colors]:END"\r');
      // Digits only, so the echo of the typed line (`Z=$ZSH_VERSION:…`) does not match.
      const printed = /Z=([0-9.]+):([0-9]*):([0-9]*):END/;
      const [, version, cub1, colors] = printed.exec(await term.waitFor(printed)) ?? [];
      expect(version).toMatch(/^5\./);
      expect(Number(cub1)).toBeGreaterThan(0);
      expect(colors).toBe('256');
    } finally {
      term.close();
    }
  }, 30_000);

  it('a terminal tab shows the profile prompt in colour', async () => {
    const term = await openTerminal(session);
    try {
      // %F{cyan} becomes ESC[36m only when zsh has read the terminal's description.
      const out = await term.waitFor(/it>/);
      expect(out).toContain('\x1b[36mit>');
    } finally {
      term.close();
    }
  }, 30_000);
});
