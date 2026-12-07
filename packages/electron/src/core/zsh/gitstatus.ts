import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

/**
 * powerlevel10k shows the git status with gitstatusd, a small program it downloads on the
 * first start (`[powerlevel10k] fetching gitstatusd ..`). A server without internet hangs
 * there, so the install brings the right gitstatusd along. Which one p10k wants is written
 * in its own `gitstatus/install.info`, so the version always fits the p10k that is copied.
 */

export interface GitstatusdRelease {
  /** The file name p10k looks for, e.g. `gitstatusd-linux-x86_64`. */
  file: string;
  version: string;
  sha256: string;
}

/** Where p10k's install.info sits in a powerlevel10k archive, below its top folder. */
export const P10K_INSTALL_INFO = 'gitstatus/install.info';

/**
 * Reads one file out of a .tar.gz, found by the end of its path (GitHub archives put
 * everything below a `<repo>-<ref>/` folder). Returns undefined when it is not there.
 */
export function readTarGzEntry(gz: Buffer, pathSuffix: string): Buffer | undefined {
  const tar = gunzipSync(gz);
  let longName: string | undefined;
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const field = (start: number, len: number): string => {
      const raw = header.subarray(start, start + len);
      const end = raw.indexOf(0);
      return raw.subarray(0, end < 0 ? len : end).toString('utf-8');
    };
    const size = parseInt(field(124, 12).trim() || '0', 8);
    const type = field(156, 1);
    const body = tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      // A pax header: its `path` replaces the name of the entry that follows.
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf-8'));
      longName = m?.[1];
      continue;
    }
    if (type === 'L') {
      longName = body.toString('utf-8').replace(/\0+$/, '');
      continue;
    }
    if (type === 'g') continue;
    const prefix = field(345, 155);
    const name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    longName = undefined;
    if ((type === '0' || type === '') && (name === pathSuffix || name.endsWith(`/${pathSuffix}`))) return Buffer.from(body);
  }
  return undefined;
}

/** sh-style glob, as install.info uses them (`*`, `?`, literal text). */
function globMatch(glob: string, text: string): boolean {
  const re = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${re}$`).test(text);
}

/**
 * The gitstatusd p10k downloads for a server, read from install.info the way p10k's own
 * `gitstatus/install` reads it: the first line whose globs match the lowercase
 * `uname -s` and `uname -m`. Undefined when there is no ready-made one for that server.
 */
export function gitstatusdFor(installInfo: string, os: string, arch: string): GitstatusdRelease | undefined {
  const unameS = os.trim().toLowerCase();
  const unameM = arch.trim().toLowerCase();
  if (!unameS || !unameM) return undefined;
  for (const raw of installInfo.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const values = new Map<string, string>();
    for (const m of line.matchAll(/(\w+)="([^"]*)"/g)) values.set(m[1], m[2]);
    const sGlob = values.get('uname_s_glob');
    const mGlob = values.get('uname_m_glob');
    const file = values.get('file');
    const version = values.get('version');
    const sha256 = values.get('sha256');
    if (!sGlob || !mGlob || !file || !version || !sha256) continue;
    if (!globMatch(sGlob, unameS) || !globMatch(mGlob, unameM)) continue;
    const name = file.replace(/\$\{uname_s\}/g, unameS).replace(/\$\{uname_m\}/g, unameM);
    if (!/^gitstatusd-[A-Za-z0-9._-]+$/.test(name) || !/^v[0-9.]+$/.test(version) || !/^[0-9a-f]{64}$/.test(sha256)) return undefined;
    return { file: name, version, sha256 };
  }
  return undefined;
}

export function gitstatusdUrl(release: GitstatusdRelease): string {
  return `https://github.com/romkatv/gitstatus/releases/download/${release.version}/${release.file}.tar.gz`;
}

export function gitstatusdCacheName(release: GitstatusdRelease): string {
  return `${release.version}/${release.file}.tar.gz`;
}

export async function sha256Of(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}
