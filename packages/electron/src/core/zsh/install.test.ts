import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { ExecResult } from '../automation/types.js';
import { installZsh, ZshInstallCanceled } from './install.js';
import { addCustomPrompt, saveZshProfile, STANDARD_P10K_FILE, zshHomeDir } from './profile.js';
import { gitstatusdFor, gitstatusdUrl, readTarGzEntry } from './gitstatus.js';
import { isSafeHomePath, parseInstallOutput, parseProbe, zshBinAsset, zshBinUrl } from './script.js';

const run = promisify(execFile);

describe('zshBinAsset', () => {
  it('maps uname to a zsh-bin release file', () => {
    expect(zshBinAsset('Linux', 'x86_64')).toBe('zsh-5.8-linux-x86_64.tar.gz');
    expect(zshBinAsset('Linux', 'arm64')).toBe('zsh-5.8-linux-aarch64.tar.gz');
    expect(zshBinAsset('Darwin', 'arm64')).toBe('zsh-5.8-darwin-arm64.tar.gz');
    expect(zshBinUrl('zsh-5.8-linux-x86_64.tar.gz')).toBe(
      'https://github.com/romkatv/zsh-bin/releases/download/v6.1.1/zsh-5.8-linux-x86_64.tar.gz'
    );
    expect(() => zshBinAsset('Linux', 'riscv64')).toThrow(/no ready-made zsh/);
  });
});

describe('parseProbe', () => {
  it('reads the facts, with Windows line endings too', () => {
    expect(parseProbe('os=Linux\r\narch=x86_64\r\nhome=/home/me\r\nzsh=\r\ntar=1\r\n')).toEqual({
      os: 'Linux',
      arch: 'x86_64',
      home: '/home/me',
      zsh: null,
      hasTar: true,
      hasGzip: false
    });
    expect(parseProbe('home=/root\nzsh=/usr/bin/zsh\n').zsh).toBe('/usr/bin/zsh');
    expect(() => parseProbe('home=\n')).toThrow(/home directory/);
  });
});

describe('parseInstallOutput', () => {
  it('collects what the script reported', () => {
    const out = parseInstallOutput(
      'noise\nREMOTY_PLUGIN=a\nREMOTY_PLUGIN=b\nREMOTY_BACKUP=/h/.zshrc.remoty-backup-1\nREMOTY_ZSH_PATH=/usr/bin/zsh\nREMOTY_ZSH_VERSION=5.9\nREMOTY_SHELL=changed\n'
    );
    expect(out).toEqual({
      zshPath: '/usr/bin/zsh',
      zshVersion: '5.9',
      shell: 'changed',
      plugins: ['a', 'b'],
      homeFiles: [],
      backups: ['/h/.zshrc.remoty-backup-1'],
      profileFile: null,
      gitstatusd: null,
      gitstatusOff: null
    });
    expect(() => parseInstallOutput('REMOTY_PLUGIN=a\n')).toThrow(/did not finish/);
  });
});

// Lines as powerlevel10k's gitstatus/install.info has them.
const INSTALL_INFO = `# 3
# Official gitstatusd binaries.
uname_s_glob="darwin";         uname_m_glob="arm64";   file="gitstatusd-\${uname_s}-\${uname_m}";     version="v1.5.4"; sha256="eae979e990ca37c56ee39fadd0c3f392cbbd0c6bdfb9a603010be60d9e48910a";
uname_s_glob="linux";          uname_m_glob="aarch64"; file="gitstatusd-\${uname_s}-\${uname_m}";     version="v1.5.4"; sha256="32b57eb28bf6d80b280e4020a0045184f8ca897b20b570c12948aa6838673225";
uname_s_glob="linux";          uname_m_glob="armv8l";  file="gitstatusd-\${uname_s}-aarch64";        version="v1.5.4"; sha256="32b57eb28bf6d80b280e4020a0045184f8ca897b20b570c12948aa6838673225";
uname_s_glob="linux";          uname_m_glob="x86_64";  file="gitstatusd-\${uname_s}-\${uname_m}";     version="v1.5.4"; sha256="9633816e7832109e530c9e2532b11a1edae08136d63aa7e40246c0339b7db304";

# Fallbacks to official gitstatusd binaries.
uname_s_glob="msys_nt-*";      uname_m_glob="x86_64";  file="gitstatusd-msys_nt-10.0-\${uname_m}";   version="v1.5.1"; sha256="5d3c626b5ee564dbc13ddba89752dc58b0efe925b26dbd8b2304849d9ba01732";
`;

describe('gitstatusdFor', () => {
  it('picks the gitstatusd p10k would download, from its install.info', () => {
    const linux = gitstatusdFor(INSTALL_INFO, 'Linux', 'x86_64');
    expect(linux).toEqual({
      file: 'gitstatusd-linux-x86_64',
      version: 'v1.5.4',
      sha256: '9633816e7832109e530c9e2532b11a1edae08136d63aa7e40246c0339b7db304'
    });
    expect(gitstatusdUrl(linux!)).toBe('https://github.com/romkatv/gitstatus/releases/download/v1.5.4/gitstatusd-linux-x86_64.tar.gz');
    expect(gitstatusdFor(INSTALL_INFO, 'Linux', 'aarch64')?.file).toBe('gitstatusd-linux-aarch64');
    expect(gitstatusdFor(INSTALL_INFO, 'Linux', 'armv8l')?.file).toBe('gitstatusd-linux-aarch64');
    expect(gitstatusdFor(INSTALL_INFO, 'MSYS_NT-10.0-19045', 'x86_64')?.file).toBe('gitstatusd-msys_nt-10.0-x86_64');
    expect(gitstatusdFor(INSTALL_INFO, 'Linux', 'riscv64')).toBeUndefined();
    expect(gitstatusdFor(INSTALL_INFO, '', '')).toBeUndefined();
  });
});

describe.skipIf(process.platform === 'win32')('readTarGzEntry', () => {
  it('finds a file below the top folder, also behind a long-name header', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'remoty-tar-'));
    try {
      const top = `powerlevel10k-${'a'.repeat(120)}`;
      await mkdir(join(dir, 'src', top, 'gitstatus'), { recursive: true });
      await writeFile(join(dir, 'src', top, 'gitstatus', 'install.info'), 'info\n');
      await writeFile(join(dir, 'src', top, 'README.md'), 'readme\n');
      await run('tar', ['-czf', join(dir, 'a.tar.gz'), '-C', join(dir, 'src'), '.']);
      const gz = await readFile(join(dir, 'a.tar.gz'));
      expect(readTarGzEntry(gz, 'gitstatus/install.info')?.toString()).toBe('info\n');
      expect(readTarGzEntry(gz, 'gitstatus/missing')).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('isSafeHomePath', () => {
  it('keeps files inside the home folder', () => {
    expect(isSafeHomePath('.p10k.zsh')).toBe(true);
    expect(isSafeHomePath('.config/a/b')).toBe(true);
    expect(isSafeHomePath('../etc/passwd')).toBe(false);
    expect(isSafeHomePath('/etc/passwd')).toBe(false);
    expect(isSafeHomePath('a//b')).toBe(false);
    expect(isSafeHomePath('a\\b')).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('installZsh on a local stand-in server', () => {
  let root: string;
  let home: string;
  let bin: string;
  let profileDir: string;
  let archives: Map<string, Buffer>;
  let system: string;

  beforeAll(async () => {
    system = await mkdtemp(join(tmpdir(), 'remoty-zsh-path-'));
    for (const dir of ['/usr/bin', '/bin']) {
      if (!existsSync(dir)) continue;
      for (const name of await readdir(dir)) {
        if (name.startsWith('zsh') || existsSync(join(system, name))) continue;
        await symlink(join(dir, name), join(system, name)).catch(() => undefined);
      }
    }
  });

  afterAll(async () => {
    await rm(system, { recursive: true, force: true });
  });

  async function tarball(name: string, files: Record<string, string>, top?: string): Promise<Buffer> {
    const src = join(root, 'src', name);
    const base = top ? join(src, top) : src;
    for (const [path, content] of Object.entries(files)) {
      await mkdir(join(base, path, '..'), { recursive: true });
      await writeFile(join(base, path), content, { mode: 0o755 });
    }
    const out = join(root, `${name}.tar.gz`);
    await run('tar', ['-czf', out, '-C', src, '.']);
    return readFile(out);
  }

  const fakeZsh = `#!/bin/sh
if [ "$2" = 'echo $ZSH_VERSION' ]; then echo 5.8; fi
exit 0
`;

  async function shim(name: string, body: string): Promise<void> {
    await writeFile(join(bin, name), `#!/bin/sh\n${body}\n`);
    await chmod(join(bin, name), 0o755);
  }

  const fetchImpl = (async (url: string) => {
    const hit = [...archives.entries()].find(([key]) => String(url).includes(key));
    if (!hit) return new Response('not found', { status: 404 });
    return new Response(new Uint8Array(hit[1]), { status: 200 });
  }) as typeof fetch;

  const session = {
    async runShell(cmd: string): Promise<ExecResult> {
      try {
        const { stdout, stderr } = await run('sh', ['-c', cmd], {
          env: { HOME: home, PATH: `${bin}:${system}` },
          cwd: home
        });
        return { ok: true, output: stdout + stderr, stdout, stderr, exitCode: 0 };
      } catch (e) {
        const err = e as { stdout?: string; stderr?: string; code?: number };
        return {
          ok: false,
          output: `${err.stdout ?? ''}${err.stderr ?? ''}`,
          stdout: err.stdout ?? '',
          stderr: err.stderr ?? '',
          exitCode: err.code ?? 1,
          error: `exited with ${err.code}`
        };
      }
    },
    async openSftp() {
      return {
        fastPut(local: string, remote: string, cb: (err?: Error) => void) {
          copyFile(local, remote).then(() => cb(), cb);
        },
        end() {}
      } as never;
    }
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'remoty-zsh-install-'));
    home = join(root, 'home');
    bin = join(root, 'bin');
    profileDir = join(root, 'profile');
    await mkdir(home, { recursive: true });
    await mkdir(bin, { recursive: true });
    await shim('uname', 'case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; esac');
    await shim('id', 'case "$1" in -u) echo 1000 ;; -un) echo tester ;; esac');
    await shim('sudo', 'exit 1');
    archives = new Map([
      ['zsh-users/zsh-autosuggestions', await tarball('as', { 'zsh-autosuggestions.plugin.zsh': '# as\n' }, 'zsh-autosuggestions-abc')],
      ['zsh-users/zsh-syntax-highlighting', await tarball('sh', { 'zsh-syntax-highlighting.zsh': '# sh\n' }, 'zsh-syntax-highlighting-def')],
      [
        'zsh-5.8-linux-x86_64',
        await tarball('zsh', {
          'bin/zsh': fakeZsh,
          'share/zsh/5.8/scripts/relocate': '#!/bin/sh\nexit 0\n',
          // zsh-bin ships its terminfo dirs with a `.zsh-bin` suffix; ncurses looks them up as `78/`.
          'share/terminfo/78.zsh-bin/xterm-256color': 'ti\n'
        })
      ]
    ]);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('brings its own zsh, unpacks the plugins and backs up the old .zshrc', async () => {
    await saveZshProfile(
      { zshrc: 'PROMPT="> "\n', plugins: 'zsh-users/zsh-autosuggestions\nzsh-users/zsh-syntax-highlighting\n', theme: '', prompt: 'none' },
      profileDir
    );
    await mkdir(join(zshHomeDir(profileDir), '.config', 'demo'), { recursive: true });
    await writeFile(join(zshHomeDir(profileDir), '.config', 'demo', 'it.conf'), 'demo\n');
    await writeFile(join(home, '.zshrc'), 'old\n');

    const steps: string[] = [];
    const result = await installZsh(session, { setDefaultShell: false, profileDir, fetchImpl }, (s, d) => steps.push(d ? `${s}:${d}` : s));

    expect(result.bundledZsh).toBe(true);
    expect(result.zshPath).toBe(join(home, '.zsh', 'zsh-bin', 'bin', 'zsh'));
    expect(result.zshVersion).toBe('5.8');
    expect(existsSync(join(home, '.zsh', 'zsh-bin', 'share', 'terminfo', '78', 'xterm-256color'))).toBe(true);
    expect(existsSync(join(home, '.zsh', 'zsh-bin', 'share', 'terminfo', '78.zsh-bin'))).toBe(false);
    expect(result.shell).toBe('unchanged');
    expect(result.plugins).toEqual(['zsh-autosuggestions', 'zsh-syntax-highlighting']);
    expect(result.homeFiles).toEqual(['.config/demo/it.conf']);
    expect(result.backups).toHaveLength(1);
    expect(steps[0]).toBe('probe');
    expect(steps).toContain('download:zsh');
    expect(steps.at(-1)).toBe('install');

    expect(await readFile(join(home, '.zshrc'), 'utf-8')).toBe('PROMPT="> "\n\nsource ~/.zsh/plugins.zsh\n');
    expect(await readFile(result.backups[0], 'utf-8')).toBe('old\n');
    expect(existsSync(join(home, '.zsh', 'plugins', 'zsh-autosuggestions', 'zsh-autosuggestions.plugin.zsh'))).toBe(true);
    expect(existsSync(join(home, '.zsh', 'plugins', 'zsh-syntax-highlighting', 'zsh-syntax-highlighting.zsh'))).toBe(true);
    expect(await readFile(join(home, '.zsh', 'plugins.zsh'), 'utf-8')).toContain('zsh-syntax-highlighting');
    expect(await readFile(join(home, '.config', 'demo', 'it.conf'), 'utf-8')).toBe('demo\n');
    expect(existsSync(join(home, '.remoty-zsh-staging'))).toBe(false);
  });

  it('uses the zsh that is there, works from the kept copies when offline, and falls back to the login profile', async () => {
    await shim('zsh', fakeZsh.replace('#!/bin/sh\n', ''));
    await saveZshProfile({ zshrc: 'source ~/.zsh/plugins.zsh\n', plugins: 'zsh-users/zsh-autosuggestions\n', theme: '', prompt: 'none' }, profileDir);
    await installZsh(session, { setDefaultShell: false, profileDir, fetchImpl }, () => undefined);
    await writeFile(join(home, '.bash_profile'), '# mine\n');

    const offline = (async () => {
      throw new Error('getaddrinfo ENOTFOUND github.com');
    }) as typeof fetch;
    const result = await installZsh(session, { setDefaultShell: true, profileDir, fetchImpl: offline }, () => undefined);

    expect(result.bundledZsh).toBe(false);
    expect(result.zshPath).toBe(join(bin, 'zsh'));
    expect(result.offlineCopies).toEqual(['zsh-users/zsh-autosuggestions'.split('/')[1]]);
    expect(result.backups).toEqual([]);
    expect(result.shell).toBe('profile');
    expect(result.profileFile).toBe(join(home, '.bash_profile'));
    const profile = await readFile(join(home, '.bash_profile'), 'utf-8');
    expect(profile.startsWith('# mine\n')).toBe(true);
    expect(profile).toContain(`exec "$SHELL" -l`);
    expect(profile).toContain(join(bin, 'zsh'));

    await installZsh(session, { setDefaultShell: true, profileDir, fetchImpl: offline }, () => undefined);
    const again = await readFile(join(home, '.bash_profile'), 'utf-8');
    expect(again.split('# >>> remoty zsh >>>').length).toBe(2);
    expect(await readdir(join(home, '.zsh', 'plugins'))).toEqual(['zsh-autosuggestions']);
  });

  it('with a prompt style, brings powerlevel10k and that style as ~/.p10k.zsh', async () => {
    archives.set('romkatv/powerlevel10k', await tarball('p10k', { 'powerlevel10k.zsh-theme': '# p10k\n' }, 'powerlevel10k-main'));
    await saveZshProfile({ zshrc: 'source ~/.zsh/plugins.zsh\n', plugins: 'zsh-users/zsh-autosuggestions\n', theme: '', prompt: 'standard' }, profileDir);
    // A .p10k.zsh in the profile's home folder gives way to the chosen style.
    await mkdir(zshHomeDir(profileDir), { recursive: true });
    await writeFile(join(zshHomeDir(profileDir), '.p10k.zsh'), '# not this one\n');

    const result = await installZsh(session, { setDefaultShell: false, profileDir, fetchImpl }, () => undefined);

    expect(result.plugins).toEqual(['powerlevel10k', 'zsh-autosuggestions']);
    expect(await readFile(join(home, '.p10k.zsh'), 'utf-8')).toBe((await readFile(STANDARD_P10K_FILE, 'utf-8')).replace(/\r\n/g, '\n'));
    const zshrc = await readFile(join(home, '.zshrc'), 'utf-8');
    expect(zshrc).toContain('POWERLEVEL9K_DISABLE_CONFIGURATION_WIZARD=true');
    expect(zshrc).toContain('source ~/.p10k.zsh');
    expect(await readFile(join(home, '.zsh', 'plugins.zsh'), 'utf-8')).toMatch(/\(\n  powerlevel10k\n  zsh-autosuggestions\n\)/);
  });

  it('puts an own style on the server with LF line endings, even if it was saved with CRLF', async () => {
    archives.set('romkatv/powerlevel10k', await tarball('p10k', { 'powerlevel10k.zsh-theme': '# p10k\n' }, 'powerlevel10k-main'));
    const src = join(root, 'team.p10k.zsh');
    await writeFile(src, '# mine\r\ntypeset -g POWERLEVEL9K_MODE=nerdfont-v3\r\n');
    const name = await addCustomPrompt(src, undefined, profileDir);
    await saveZshProfile({ zshrc: '', plugins: '', theme: '', prompt: `custom:${name}` }, profileDir);

    await installZsh(session, { setDefaultShell: false, profileDir, fetchImpl }, () => undefined);

    expect(await readFile(join(home, '.p10k.zsh'), 'utf-8')).toBe('# mine\ntypeset -g POWERLEVEL9K_MODE=nerdfont-v3\n');
  });

  it('says what is missing when this computer has never been online', async () => {
    await saveZshProfile({ zshrc: '', plugins: 'zsh-users/zsh-autosuggestions\n', theme: '', prompt: 'none' }, profileDir);
    const offline = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    await expect(installZsh(session, { setDefaultShell: false, profileDir, fetchImpl: offline }, () => undefined)).rejects.toThrow(
      /could not download zsh-users\/zsh-autosuggestions/
    );
  });

  it('stops a slow download when canceled, even with a copy kept from before', async () => {
    await saveZshProfile({ zshrc: '', plugins: 'zsh-users/zsh-autosuggestions\n', theme: '', prompt: 'none' }, profileDir);
    await installZsh(session, { setDefaultShell: false, profileDir, fetchImpl }, () => undefined);
    const controller = new AbortController();
    const slow = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        controller.abort();
      })) as typeof fetch;
    await expect(
      installZsh(session, { setDefaultShell: false, profileDir, fetchImpl: slow, signal: controller.signal }, () => undefined)
    ).rejects.toBeInstanceOf(ZshInstallCanceled);
  });

  it('leaves nothing on the server when canceled during the upload', async () => {
    await saveZshProfile({ zshrc: 'echo new\n', plugins: 'zsh-users/zsh-autosuggestions\n', theme: '', prompt: 'none' }, profileDir);
    await writeFile(join(home, '.zshrc'), 'old\n');
    const controller = new AbortController();
    await expect(
      installZsh(session, { setDefaultShell: false, profileDir, fetchImpl, signal: controller.signal }, (step) => {
        if (step === 'upload') controller.abort();
      })
    ).rejects.toBeInstanceOf(ZshInstallCanceled);
    expect(existsSync(join(home, '.remoty-zsh-staging'))).toBe(false);
    expect(existsSync(join(home, '.zsh'))).toBe(false);
    expect(await readFile(join(home, '.zshrc'), 'utf-8')).toBe('old\n');

    const again = await installZsh(session, { setDefaultShell: false, profileDir, fetchImpl }, () => undefined);
    expect(again.plugins).toEqual(['zsh-autosuggestions']);
  });
  async function p10kWithGitstatus(daemon: string): Promise<void> {
    const gitstatusd = await tarball('gsd', { 'gitstatusd-linux-x86_64': daemon });
    const sha = createHash('sha256').update(gitstatusd).digest('hex');
    const info = `# 3\nuname_s_glob="linux"; uname_m_glob="x86_64"; file="gitstatusd-\${uname_s}-\${uname_m}"; version="v1.5.4"; sha256="${sha}";\n`;
    archives.set('gitstatus/releases/download/v1.5.4/gitstatusd-linux-x86_64.tar.gz', gitstatusd);
    archives.set(
      'romkatv/powerlevel10k',
      await tarball('p10k', { 'powerlevel10k.zsh-theme': '# p10k\n', 'gitstatus/install.info': info }, 'powerlevel10k-main')
    );
  }

  const daemonPath = (): string => join(home, '.zsh', 'plugins', 'powerlevel10k', 'gitstatus', 'usrbin', 'gitstatusd-linux-x86_64');

  it('brings gitstatusd along where powerlevel10k looks for it, so it downloads nothing on the server', async () => {
    await p10kWithGitstatus('#!/bin/sh\necho v1.5.4\n');
    await saveZshProfile({ zshrc: '', plugins: '', theme: '', prompt: 'standard' }, profileDir);

    const steps: string[] = [];
    const result = await installZsh(session, { setDefaultShell: false, profileDir, fetchImpl }, (s, d) => steps.push(d ? `${s}:${d}` : s));

    expect(steps).toContain('download:gitstatusd');
    expect(steps).toContain('upload:gitstatusd');
    expect(result.gitstatusd).toBe(daemonPath());
    expect(result.gitstatusOff).toBeNull();
    expect(existsSync(daemonPath())).toBe(true);
    expect(await readFile(join(home, '.zshrc'), 'utf-8')).not.toContain('POWERLEVEL9K_DISABLE_GITSTATUS');

    // Offline later, the kept copy is used again.
    const offline = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    archives.clear();
    const again = await installZsh(session, { setDefaultShell: false, profileDir, fetchImpl: offline }, () => undefined);
    expect(again.gitstatusd).toBe(daemonPath());
  });

  it('switches the git status off instead of hanging when there is no gitstatusd to bring', async () => {
    await p10kWithGitstatus('#!/bin/sh\necho v1.5.4\n');
    archives.delete('gitstatus/releases/download/v1.5.4/gitstatusd-linux-x86_64.tar.gz');
    await saveZshProfile({ zshrc: '', plugins: '', theme: '', prompt: 'standard' }, profileDir);

    const result = await installZsh(session, { setDefaultShell: false, profileDir, fetchImpl }, () => undefined);

    expect(result.gitstatusd).toBeNull();
    expect(result.gitstatusOff).toMatch(/could not download gitstatusd/);
    const zshrc = await readFile(join(home, '.zshrc'), 'utf-8');
    // After ~/.p10k.zsh, which unsets every POWERLEVEL9K_* setting first.
    expect(zshrc.indexOf('POWERLEVEL9K_DISABLE_GITSTATUS=true')).toBeGreaterThan(zshrc.indexOf('source ~/.p10k.zsh'));
  });

  it('switches the git status off when the server has a CPU with no ready-made gitstatusd', async () => {
    await shim('uname', 'case "$1" in -s) echo Linux ;; -m) echo riscv64 ;; esac');
    await shim('zsh', fakeZsh.replace('#!/bin/sh\n', ''));
    await p10kWithGitstatus('#!/bin/sh\necho v1.5.4\n');
    await saveZshProfile({ zshrc: '', plugins: '', theme: '', prompt: 'standard' }, profileDir);

    const result = await installZsh(session, { setDefaultShell: false, profileDir, fetchImpl }, () => undefined);

    expect(result.gitstatusOff).toMatch(/no ready-made gitstatusd for Linux riscv64/);
    expect(await readFile(join(home, '.zshrc'), 'utf-8')).toContain('POWERLEVEL9K_DISABLE_GITSTATUS=true');
  });

  it('switches the git status off when the gitstatusd brought along does not run on the server', async () => {
    await p10kWithGitstatus('#!/bin/sh\nexit 1\n');
    await saveZshProfile({ zshrc: '', plugins: '', theme: '', prompt: 'standard' }, profileDir);

    const result = await installZsh(session, { setDefaultShell: false, profileDir, fetchImpl }, () => undefined);

    expect(result.gitstatusd).toBeNull();
    expect(result.gitstatusOff).toMatch(/does not run on this server/);
    expect(existsSync(daemonPath())).toBe(false);
    expect(await readFile(join(home, '.zshrc'), 'utf-8')).toMatch(/source ~\/\.p10k\.zsh\n[\s\S]*POWERLEVEL9K_DISABLE_GITSTATUS=true\n$/);
  });
});
