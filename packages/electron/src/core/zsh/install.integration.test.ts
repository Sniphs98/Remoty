import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SshSession } from '../ssh/session.js';
import { testTargetHost } from '../../testSupport/sshTestTarget.js';
import { installZsh } from './install.js';
import { DEFAULT_PROFILE, saveZshProfile } from './profile.js';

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

const RESET =
  'if sudo -n true 2>/dev/null; then sudo -n chsh -s /bin/bash "$(id -un)" >/dev/null 2>&1 || sudo -n usermod -s /bin/bash "$(id -un)" >/dev/null 2>&1 || true; fi; ' +
  "for f in ~/.profile ~/.bash_profile ~/.bash_login; do [ -f \"$f\" ] && sed -i '/# >>> remoty zsh >>>/,/# <<< remoty zsh <<</d' \"$f\"; done; " +
  'rm -rf ~/.zsh ~/.zshrc ~/.zshrc.remoty-backup-* ~/.remoty-zsh-staging; true';

describe('installZsh against the test target', () => {
  let session: SshSession;
  let profileDir: string;

  beforeAll(async () => {
    session = await SshSession.connect(testTargetHost());
    profileDir = await mkdtemp(join(tmpdir(), 'remoty-zsh-it-'));
    await session.runShell(RESET);
  });

  afterAll(async () => {
    await session.runShell(RESET);
    session.disconnect();
    await rm(profileDir, { recursive: true, force: true });
  });

  it('installs zsh with its plugins on a server that has neither', async () => {
    await saveZshProfile(
      {
        zshrc: 'PROMPT="%F{cyan}it>%f "\nsource ~/.zsh/plugins.zsh\n',
        plugins: 'zsh-users/zsh-autosuggestions\nzsh-users/zsh-syntax-highlighting\n',
        theme: '',
        prompt: 'none'
      },
      profileDir
    );

    const result = await installZsh(session, { setDefaultShell: true, profileDir }, () => undefined);

    expect(['changed', 'profile']).toContain(result.shell);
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

  describe('with the default profile', () => {
    beforeAll(async () => {
      // The default plugins and key bindings, with a prompt the test can wait for.
      await saveZshProfile({ ...DEFAULT_PROFILE, prompt: 'none', zshrc: `${DEFAULT_PROFILE.zshrc}\nPROMPT='it> '\n` }, profileDir);
      await installZsh(session, { setDefaultShell: false, profileDir }, () => undefined);
    }, 120_000);

    it('Up finds an earlier command from text in the middle of it, as fish does', async () => {
      const term = await openTerminal(session);
      try {
        await term.waitFor(/it> /);
        term.type('echo alpha-$((40+2))\r');
        await term.waitFor(/alpha-42\r\n[\s\S]*it> /);
        term.type('echo beta\r');
        await term.waitFor(/beta\r\n[\s\S]*it> /);
        // "ha-" sits in the middle of the first command only; Up must bring that one back.
        const before = term.output.length;
        term.type('ha-');
        await new Promise((r) => setTimeout(r, 300));
        term.type('\x1b[A');
        await new Promise((r) => setTimeout(r, 300));
        term.type('\r');
        // The command ran again: its output, not just its echo, shows up after the search.
        await term.waitFor(/alpha-42\r\n[\s\S]*alpha-42\r\n/);
        expect(term.output.slice(before)).toMatch(/alpha-42\r\n/);
      } finally {
        term.close();
      }
    }, 30_000);

    it('z jumps to a folder visited before', async () => {
      const term = await openTerminal(session);
      try {
        await term.waitFor(/it> /);
        // zsh-z records the folder a prompt is shown in, so each step gets its own line.
        term.type('mkdir -p ~/zit/deep/target-folder && cd ~/zit/deep/target-folder\r');
        await term.waitFor(/target-folder[\s\S]*it> /);
        term.type('cd ~\r');
        await new Promise((r) => setTimeout(r, 300));
        term.type('z target; print -r -- "PWD=$PWD"\r');
        await term.waitFor(/PWD=\/\S*target-folder/);
      } finally {
        term.type('rm -rf ~/zit ~/.z\r');
        term.close();
      }
    }, 30_000);
  });

  describe('with the standard prompt style', () => {
    beforeAll(async () => {
      await saveZshProfile({ ...DEFAULT_PROFILE, prompt: 'standard' }, profileDir);
      await installZsh(session, { setDefaultShell: false, profileDir }, () => undefined);
    }, 180_000);

    it('a terminal tab shows the powerlevel10k prompt, without its setup wizard', async () => {
      const term = await openTerminal(session);
      try {
        // The lean style's prompt character, on the same line as the path (one-line prompt).
        const first = await term.waitFor(/❯/, 30_000);
        const promptLine = first.split('\n').find((l) => l.includes('❯')) ?? '';
        expect(promptLine).toContain('~');
        term.type('print -r -- "P10K=${+functions[p10k]}:$POWERLEVEL9K_MODE:END"\r');
        const printed = /P10K=([0-9]+):([a-z0-9-]+):END/;
        const [, loaded, mode] = printed.exec(await term.waitFor(printed)) ?? [];
        expect(loaded).toBe('1');
        expect(mode).toMatch(/^nerdfont/);
        expect(term.output).not.toMatch(/configuration wizard/i);
      } finally {
        term.close();
      }
    }, 60_000);
  });
});
