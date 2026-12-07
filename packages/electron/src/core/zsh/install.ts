import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SFTPWrapper } from 'ssh2';

import type { SshSession } from '../ssh/session.js';
import { shellQuote } from '../ssh/sftp.js';
import { fetchToCache, ZshInstallCanceled } from './download.js';
import { gitstatusdCacheName, gitstatusdFor, gitstatusdUrl, P10K_INSTALL_INFO, readTarGzEntry, sha256Of } from './gitstatus.js';

export { ZshInstallCanceled };
import {
  finalZshrc,
  listHomeFiles,
  loadZshProfile,
  parsePluginList,
  parsePluginSpec,
  pluginArchiveUrl,
  pluginCacheName,
  pluginLoader,
  promptFile,
  P10K_THEME,
  zshCacheDir,
  zshHomeDir,
  zshProfileDir,
  type PluginSpec
} from './profile.js';
import {
  installScript,
  isSafeHomePath,
  parseInstallOutput,
  parseProbe,
  PROBE_SCRIPT,
  stagingDir,
  zshBinAsset,
  zshBinUrl,
  type InstallOutcome
} from './script.js';

export type ZshInstallStep = 'probe' | 'download' | 'upload' | 'install';
export const ZSH_INSTALL_STEPS: ZshInstallStep[] = ['probe', 'download', 'upload', 'install'];

export function zshStepDescription(step: ZshInstallStep, detail?: string): string {
  switch (step) {
    case 'probe':
      return 'Checking the server';
    case 'download':
      return detail ? `Preparing ${detail}` : 'Preparing plugins';
    case 'upload':
      return detail ? `Copying ${detail}` : 'Copying files to the server';
    case 'install':
      return 'Installing';
  }
}

export interface ZshInstallOptions {
  setDefaultShell: boolean;
  profileDir?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export interface ZshInstallResult extends InstallOutcome {
  bundledZsh: boolean;
  offlineCopies: string[];
}

type Remote = Pick<SshSession, 'runShell' | 'openSftp'>;

const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

function sh(script: string): string {
  return `sh -c ${shellQuote(script)}`;
}

function put(sftp: SFTPWrapper, local: string, remote: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) =>
    sftp.fastPut(local, remote, (err) => {
      if (signal?.aborted) reject(new ZshInstallCanceled());
      else if (err) reject(new Error(`could not copy ${remote}: ${err.message}`));
      else resolve();
    })
  );
}

function checkCanceled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ZshInstallCanceled();
}

export async function installZsh(
  session: Remote,
  options: ZshInstallOptions,
  report: (step: ZshInstallStep, detail?: string) => void
): Promise<ZshInstallResult> {
  const dir = options.profileDir ?? zshProfileDir();
  const profile = await loadZshProfile(dir);
  const plugins = parsePluginList(profile.plugins);
  // A prompt preset is a powerlevel10k config, so it brings p10k as the theme.
  const p10kConfig = promptFile(profile.prompt, dir);
  const themeSpec = p10kConfig ? P10K_THEME : profile.theme;
  const theme = themeSpec ? parsePluginSpec(themeSpec) : undefined;
  const all: PluginSpec[] = theme ? [theme, ...plugins.filter((p) => p.name !== theme.name)] : plugins;
  // Home files to copy: relative path on the server → file on this computer. The preset
  // wins over a .p10k.zsh in the profile's home folder.
  const homeSources = new Map<string, string>();
  for (const f of (await listHomeFiles(zshHomeDir(dir))).filter(isSafeHomePath)) {
    homeSources.set(f, join(zshHomeDir(dir), ...f.split('/')));
  }
  if (p10kConfig) homeSources.set('.p10k.zsh', p10kConfig);
  const homeFiles = [...homeSources.keys()].sort();
  const signal = options.signal;

  checkCanceled(signal);
  report('probe');
  const probe = await session.runShell(sh(PROBE_SCRIPT), undefined, signal);
  checkCanceled(signal);
  if (!probe.ok) throw new Error(`could not check the server: ${probe.error ?? 'unknown error'}`);
  const facts = parseProbe(probe.stdout ?? probe.output);
  if (!facts.hasTar) throw new Error('the server has no tar, which is needed to unpack the plugins');
  if (!facts.hasGzip && all.length > 0) throw new Error('the server has no gzip, which is needed to unpack the plugins');

  const cache = zshCacheDir(dir);
  const offlineCopies: string[] = [];
  const archives: { spec: PluginSpec; path: string }[] = [];
  for (const spec of all) {
    checkCanceled(signal);
    report('download', spec.name);
    const file = await fetchToCache(
      pluginArchiveUrl(spec),
      join(cache, 'plugins', pluginCacheName(spec)),
      { refresh: true, label: `${spec.owner}/${spec.repo}`, signal },
      options.fetchImpl
    );
    if (file.fromCache) offlineCopies.push(spec.name);
    archives.push({ spec, path: file.path });
  }

  let zshArchive: string | undefined;
  if (facts.zsh === null) {
    const asset = zshBinAsset(facts.os, facts.arch);
    checkCanceled(signal);
    report('download', 'zsh');
    const file = await fetchToCache(zshBinUrl(asset), join(cache, 'zsh', asset), { refresh: false, label: 'zsh', signal }, options.fetchImpl);
    zshArchive = file.path;
  }

  // powerlevel10k downloads gitstatusd on its first start, which hangs on a server without
  // internet. The one it would download is brought along; if there is none, its git
  // status is switched off instead.
  let gitstatusd: { path: string; plugin: string; file: string } | undefined;
  let gitstatusOff: string | null = null;
  const p10k = archives.find((a) => a.spec.repo.toLowerCase() === 'powerlevel10k');
  if (p10k) {
    checkCanceled(signal);
    report('download', 'gitstatusd');
    try {
      const info = readTarGzEntry(await readFile(p10k.path), P10K_INSTALL_INFO);
      if (!info) throw new Error(`${p10k.spec.owner}/${p10k.spec.repo} has no ${P10K_INSTALL_INFO}`);
      const release = gitstatusdFor(info.toString('utf-8'), facts.os, facts.arch);
      if (!release) throw new Error(`there is no ready-made gitstatusd for ${facts.os} ${facts.arch}`);
      const dest = join(cache, 'gitstatusd', ...gitstatusdCacheName(release).split('/'));
      const file = await fetchToCache(gitstatusdUrl(release), dest, { refresh: false, label: 'gitstatusd', signal }, options.fetchImpl);
      if ((await sha256Of(file.path)) !== release.sha256) {
        await rm(file.path, { force: true });
        throw new Error('the gitstatusd download does not match the checksum powerlevel10k expects');
      }
      gitstatusd = { path: file.path, plugin: p10k.spec.name, file: release.file };
    } catch (err) {
      if (signal?.aborted) throw new ZshInstallCanceled();
      gitstatusOff = (err as Error).message;
    }
  }

  checkCanceled(signal);
  const local = await mkdtemp(join(tmpdir(), 'remoty-zsh-'));
  let staged: string | undefined;
  try {
    if (p10kConfig) {
      // A style edited or checked out on Windows may have CRLF, which zsh cannot read.
      const lf = join(local, 'p10k.zsh');
      await writeFile(lf, (await readFile(p10kConfig, 'utf-8')).replace(/\r\n/g, '\n'));
      homeSources.set('.p10k.zsh', lf);
    }
    const staging = stagingDir(facts.home);
    await writeFile(join(local, 'zshrc'), finalZshrc(profile.zshrc, p10kConfig !== undefined, gitstatusOff !== null));
    await writeFile(join(local, 'plugins.zsh'), pluginLoader(plugins, theme));
    await writeFile(
      join(local, 'install.sh'),
      installScript({
        staging,
        bundledZsh: zshArchive !== undefined,
        setDefaultShell: options.setDefaultShell,
        homeFiles,
        gitstatusd: gitstatusd && { plugin: gitstatusd.plugin, file: gitstatusd.file }
      })
    );

    report('upload');
    const homeDirs = new Set<string>();
    for (const f of homeFiles) {
      const parts = f.split('/').slice(0, -1);
      for (let i = 1; i <= parts.length; i++) homeDirs.add(parts.slice(0, i).join('/'));
    }
    const mk = [`${staging}/plugins`, `${staging}/home`, ...[...homeDirs].map((d) => `${staging}/home/${d}`)]
      .map(shellQuote)
      .join(' ');
    staged = staging;
    const prep = await session.runShell(sh(`rm -rf ${shellQuote(staging)} && mkdir -p ${mk} && chmod 700 ${shellQuote(staging)}`), undefined, signal);
    checkCanceled(signal);
    if (!prep.ok) throw new Error(`could not prepare a folder on the server: ${(prep.stderr ?? prep.output).trim() || prep.error}`);

    const sftp = await session.openSftp();
    const stopUpload = (): void => sftp.end();
    signal?.addEventListener('abort', stopUpload, { once: true });
    try {
      for (const name of ['zshrc', 'plugins.zsh', 'install.sh']) await put(sftp, join(local, name), `${staging}/${name}`, signal);
      for (const { spec, path } of archives) {
        report('upload', spec.name);
        await put(sftp, path, `${staging}/plugins/${spec.name}.tar.gz`, signal);
      }
      if (zshArchive) {
        report('upload', 'zsh');
        await put(sftp, zshArchive, `${staging}/zsh.tar.gz`, signal);
      }
      if (gitstatusd) {
        report('upload', 'gitstatusd');
        await put(sftp, gitstatusd.path, `${staging}/gitstatusd.tar.gz`, signal);
      }
      for (const f of homeFiles) await put(sftp, homeSources.get(f)!, `${staging}/home/${f}`, signal);
    } finally {
      signal?.removeEventListener('abort', stopUpload);
      sftp.end();
    }

    checkCanceled(signal);
    report('install');
    const run = await session.runShell(sh(`sh ${shellQuote(`${staging}/install.sh`)}`), INSTALL_TIMEOUT_MS, signal);
    checkCanceled(signal);
    if (!run.ok) {
      const why = (run.stderr ?? run.output).trim().split('\n').slice(-3).join(' ') || run.error || 'unknown error';
      await session.runShell(sh(`rm -rf ${shellQuote(staging)}`)).catch(() => undefined);
      throw new Error(`installing failed on the server: ${why}`);
    }
    staged = undefined;
    const outcome = parseInstallOutput(run.stdout ?? run.output);
    return { ...outcome, gitstatusOff: outcome.gitstatusOff ?? gitstatusOff, bundledZsh: zshArchive !== undefined, offlineCopies };
  } catch (err) {
    if (staged !== undefined && signal?.aborted) {
      await session.runShell(sh(`rm -rf ${shellQuote(staged)}`)).catch(() => undefined);
    }
    throw err;
  } finally {
    await rm(local, { recursive: true, force: true });
  }
}
