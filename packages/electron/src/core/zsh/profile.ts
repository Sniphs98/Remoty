import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';

import { appConfigDir } from '../config/platform.js';

export interface ZshProfile {
  zshrc: string;
  plugins: string;
  theme: string;
  /**
   * Which powerlevel10k look a server gets: `standard` (the one built into the app, so
   * everyone using it installs the same), `custom:<name>` (one added to the profile), or
   * `none` (no preset: the .zshrc and theme as written, p10k's wizard if the theme is p10k).
   */
  prompt: string;
}

export const STANDARD_PROMPT = 'standard';
export const NO_PROMPT = 'none';
const CUSTOM = 'custom:';

/** The powerlevel10k theme a prompt preset needs. */
export const P10K_THEME = 'romkatv/powerlevel10k';

/** The built-in preset, shipped in the app (see electron-builder.yml `files`). */
export const STANDARD_P10K_FILE = join(__dirname, '..', '..', '..', 'assets', 'zsh', 'p10k-standard.zsh');

export interface PluginSpec {
  owner: string;
  repo: string;
  ref: string;
  name: string;
}

export const DEFAULT_ZSHRC = `HISTFILE=~/.zsh_history
HISTSIZE=50000
SAVEHIST=50000
setopt share_history hist_ignore_dups hist_ignore_space auto_cd interactive_comments

bindkey -e

autoload -Uz colors && colors
PROMPT='%F{cyan}%n@%m%f %F{yellow}%~%f %# '

alias ll='ls -lah'
alias la='ls -A'

source ~/.zsh/plugins.zsh

# Up/Down search the history for what is typed so far, anywhere in the line, as fish does.
if (( $+functions[history-substring-search-up] )); then
  bindkey '^[[A' history-substring-search-up
  bindkey '^[[B' history-substring-search-down
  bindkey '^[OA' history-substring-search-up
  bindkey '^[OB' history-substring-search-down
fi
`;

// zsh-history-substring-search has to come after zsh-syntax-highlighting (its README says so).
export const DEFAULT_PLUGINS = `zsh-users/zsh-completions
zsh-users/zsh-autosuggestions
zsh-users/zsh-syntax-highlighting
zsh-users/zsh-history-substring-search
agkozak/zsh-z
`;

export const DEFAULT_PROFILE: ZshProfile = { zshrc: DEFAULT_ZSHRC, plugins: DEFAULT_PLUGINS, theme: '', prompt: STANDARD_PROMPT };

export function zshProfileDir(): string {
  return join(appConfigDir(), 'zsh');
}

export function zshCacheDir(dir: string = zshProfileDir()): string {
  return join(dir, 'cache');
}

export function zshHomeDir(dir: string = zshProfileDir()): string {
  return join(dir, 'home');
}

/** Where presets added to the profile are kept, one `<name>.p10k.zsh` each. */
export function zshPromptsDir(dir: string = zshProfileDir()): string {
  return join(dir, 'prompts');
}

/** Turns off p10k's git status, which needs gitstatusd (see gitstatus.ts). */
export const GITSTATUS_OFF_LINE = 'typeset -g POWERLEVEL9K_DISABLE_GITSTATUS=true';

const FILES = { zshrc: 'zshrc', plugins: 'plugins.txt', theme: 'theme.txt', prompt: 'prompt.txt' } as const;
const PROMPT_EXT = '.p10k.zsh';

async function readOr(path: string, fallback: string): Promise<string> {
  return existsSync(path) ? readFile(path, 'utf-8') : fallback;
}

export async function loadZshProfile(dir: string = zshProfileDir()): Promise<ZshProfile> {
  return {
    zshrc: await readOr(join(dir, FILES.zshrc), DEFAULT_PROFILE.zshrc),
    plugins: await readOr(join(dir, FILES.plugins), DEFAULT_PROFILE.plugins),
    theme: (await readOr(join(dir, FILES.theme), DEFAULT_PROFILE.theme)).trim(),
    prompt: (await readOr(join(dir, FILES.prompt), DEFAULT_PROFILE.prompt)).trim() || DEFAULT_PROFILE.prompt
  };
}

/** Throws unless `prompt` is `standard`, `none` or `custom:<a valid name>`. */
export function checkPrompt(prompt: string): void {
  if (prompt === STANDARD_PROMPT || prompt === NO_PROMPT) return;
  if (prompt.startsWith(CUSTOM) && NAME.test(prompt.slice(CUSTOM.length))) return;
  throw new Error(`"${prompt}" is not a prompt style`);
}

export function customPrompt(name: string): string {
  return `${CUSTOM}${name}`;
}

/** The names of the presets added to the profile, sorted. */
export async function listCustomPrompts(dir: string = zshProfileDir()): Promise<string[]> {
  const folder = zshPromptsDir(dir);
  if (!existsSync(folder)) return [];
  return (await readdir(folder))
    .filter((f) => f.endsWith(PROMPT_EXT))
    .map((f) => f.slice(0, -PROMPT_EXT.length))
    .filter((n) => NAME.test(n))
    .sort();
}

/**
 * Copies a powerlevel10k config (what `p10k configure` writes to ~/.p10k.zsh) into the
 * profile as a preset. The name comes from the file name unless given; returns it.
 */
export async function addCustomPrompt(source: string, name?: string, dir: string = zshProfileDir()): Promise<string> {
  const text = await readFile(source, 'utf-8');
  if (!/POWERLEVEL9K_/.test(text)) throw new Error(`${basename(source)} is not a powerlevel10k config (a .p10k.zsh file)`);
  const raw = name ?? basename(source).replace(/\.p10k\.zsh$|\.zsh$/, '').replace(/^\.+/, '');
  const clean = raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'p10k';
  if (!NAME.test(clean)) throw new Error(`"${raw}" cannot be used as a name`);
  await mkdir(zshPromptsDir(dir), { recursive: true });
  await copyFile(source, join(zshPromptsDir(dir), `${clean}${PROMPT_EXT}`));
  return clean;
}

export async function removeCustomPrompt(name: string, dir: string = zshProfileDir()): Promise<void> {
  if (!NAME.test(name)) throw new Error(`"${name}" is not a prompt name`);
  await rm(join(zshPromptsDir(dir), `${name}${PROMPT_EXT}`), { force: true });
  const current = await readOr(join(dir, FILES.prompt), DEFAULT_PROFILE.prompt);
  if (current.trim() === customPrompt(name)) await writeAtomic(join(dir, FILES.prompt), `${STANDARD_PROMPT}\n`);
}

/** The .p10k.zsh a profile's prompt style puts on the server, or undefined for `none`. */
export function promptFile(prompt: string, dir: string = zshProfileDir()): string | undefined {
  checkPrompt(prompt);
  if (prompt === NO_PROMPT) return undefined;
  if (prompt === STANDARD_PROMPT) return STANDARD_P10K_FILE;
  const file = join(zshPromptsDir(dir), `${prompt.slice(CUSTOM.length)}${PROMPT_EXT}`);
  if (!existsSync(file)) throw new Error(`the prompt style "${prompt.slice(CUSTOM.length)}" is gone — pick another one in Settings → Zsh`);
  return file;
}

async function writeAtomic(path: string, content: string): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, content, 'utf-8');
  await rename(tmp, path);
}

export async function saveZshProfile(profile: ZshProfile, dir: string = zshProfileDir()): Promise<void> {
  parsePluginList(profile.plugins);
  if (profile.theme.trim()) parsePluginSpec(profile.theme);
  const prompt = profile.prompt.trim();
  promptFile(prompt, dir);
  await mkdir(dir, { recursive: true });
  await mkdir(zshHomeDir(dir), { recursive: true });
  await writeAtomic(join(dir, FILES.zshrc), profile.zshrc.replace(/\r\n/g, '\n'));
  await writeAtomic(join(dir, FILES.plugins), profile.plugins.replace(/\r\n/g, '\n'));
  await writeAtomic(join(dir, FILES.theme), `${profile.theme.trim()}\n`);
  await writeAtomic(join(dir, FILES.prompt), `${prompt}\n`);
}

const NAME = /^[A-Za-z0-9._-]+$/;
const REF = /^[A-Za-z0-9._\/-]+$/;

export function parsePluginSpec(raw: string): PluginSpec {
  const line = raw.trim();
  const match = /^(?:https?:\/\/github\.com\/)?([^/@\s]+)\/([^/@\s]+?)(?:\.git)?\/?(?:@(\S+))?$/.exec(line);
  if (!match) throw new Error(`"${line}" is not a GitHub plugin — write it as owner/repo or owner/repo@branch`);
  const [, owner, repo, ref] = match;
  if (!NAME.test(owner) || !NAME.test(repo) || repo === '.' || repo === '..') {
    throw new Error(`"${line}" is not a valid GitHub repository name`);
  }
  if (ref !== undefined && (!REF.test(ref) || ref.includes('..'))) throw new Error(`"${ref}" is not a valid branch or tag`);
  return { owner, repo, ref: ref ?? 'HEAD', name: repo };
}

export function parsePluginList(text: string): PluginSpec[] {
  const specs: PluginSpec[] = [];
  const seen = new Set<string>();
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const spec = parsePluginSpec(line);
    if (seen.has(spec.name)) throw new Error(`two plugins are named "${spec.name}" — keep only one of them`);
    seen.add(spec.name);
    specs.push(spec);
  }
  return specs;
}

export function pluginArchiveUrl(spec: PluginSpec): string {
  return `https://github.com/${spec.owner}/${spec.repo}/archive/${spec.ref}.tar.gz`;
}

export function pluginCacheName(spec: PluginSpec): string {
  return `${spec.owner}__${spec.repo}__${spec.ref.replace(/\//g, '_')}.tar.gz`;
}

export function pluginLoader(plugins: PluginSpec[], theme: PluginSpec | undefined): string {
  const all = theme ? [theme, ...plugins.filter((p) => p.name !== theme.name)] : plugins;
  const names = all.map((p) => `  ${p.name}`).join('\n');
  return `_remoty_zsh_plugins=(
${names}
)

for _remoty_p in $_remoty_zsh_plugins; do
  _remoty_d="$HOME/.zsh/plugins/$_remoty_p"
  [[ -d $_remoty_d/src ]] && fpath+=("$_remoty_d/src")
  [[ -d $_remoty_d/functions ]] && fpath+=("$_remoty_d/functions")
  fpath+=("$_remoty_d")
done

if (( ! $+functions[compdef] )); then
  autoload -Uz compinit && compinit -i
fi

for _remoty_p in $_remoty_zsh_plugins; do
  _remoty_d="$HOME/.zsh/plugins/$_remoty_p"
  for _remoty_f in "$_remoty_d/$_remoty_p.plugin.zsh" "$_remoty_d/$_remoty_p.zsh-theme" "$_remoty_d/$_remoty_p.zsh" \\
    "$_remoty_d"/*.plugin.zsh(N) "$_remoty_d"/*.zsh-theme(N) "$_remoty_d/init.zsh"; do
    if [[ -r $_remoty_f ]]; then
      source "$_remoty_f"
      break
    fi
  done
done

unset _remoty_p _remoty_d _remoty_f _remoty_zsh_plugins
`;
}

/**
 * The .zshrc as it goes on the server. With a prompt preset, powerlevel10k's wizard is
 * switched off before the theme loads, and ~/.p10k.zsh is read last, as p10k expects.
 */
export function finalZshrc(zshrc: string, withPromptPreset = false, gitstatusOff = false): string {
  const text = zshrc.replace(/\r\n/g, '\n');
  const body = text.endsWith('\n') || text === '' ? text : `${text}\n`;
  const full = /\.zsh\/plugins\.zsh/.test(body) ? body : `${body}\nsource ~/.zsh/plugins.zsh\n`;
  // Last, because ~/.p10k.zsh starts by unsetting every POWERLEVEL9K_* setting. p10k reads
  // it on the first prompt, after the whole .zshrc ran.
  const off = gitstatusOff
    ? `\n# There is no gitstatusd for this server, and without internet p10k would hang fetching one.\n${GITSTATUS_OFF_LINE}\n`
    : '';
  if (!withPromptPreset) return full + off;
  return (
    `# The prompt style comes from Remoty (Settings → Zsh), so p10k's wizard stays off.\n` +
    `typeset -g POWERLEVEL9K_DISABLE_CONFIGURATION_WIZARD=true\n\n` +
    full +
    `\n[[ -r ~/.p10k.zsh ]] && source ~/.p10k.zsh\n` +
    off
  );
}

export async function listHomeFiles(dir: string = zshHomeDir()): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
    .sort();
}
