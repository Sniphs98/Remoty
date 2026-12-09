import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Client, type AnyAuthMethod, type ClientChannel, type ConnectConfig } from 'ssh2';

import type { Host } from './client.js';
import type { ExecResult } from '../automation/types.js';
import { normalizeShellCommand } from '../automation/shellCommand.js';
import { ConnectionPool, type Lease } from './connectionPool.js';
import { checkKnownHosts, hostPattern, learnKnownHost } from './knownHosts.js';
import { connectionSecurity, recordKex, recordServerInfo, serverInfoOf, type ConnectionSecurity, type ServerInfo } from './keyExchange.js';
import { connectReporter, reportConnectStage, withoutConnectProgress } from './connectProgress.js';
import { resolveChain, jumpValue } from './jump.js';
import { loadAllHosts } from '../config/hosts.js';
import {
  isSecretReference,
  onePasswordPromptAllowed,
  OnePasswordLockedError,
  readSecretCached,
  resolvePort,
  resolveReference
} from '../secrets/onePassword.js';

/**
 * SSH session management via `ssh2`. Ported from
 * crates/omnyssh-core/src/ssh/session.rs.
 *
 * Authentication is attempted in order: SSH agent → explicit identity file
 * → default key files → password, all on one connection via ssh2's
 * `authHandler` (see `authenticate` for the per-method fallback).
 *
 * A host with a ProxyJump is reached through its bastion chain: each hop is
 * connected and authenticated in turn, and the next hop rides a
 * `direct-tcpip` stream opened on the previous one (the `ssh -J` model).
 */

/** Per-hop budget for the TCP connect and SSH handshake. */
const CONNECT_TIMEOUT_MS = 10_000;
/** Command execution timeout. */
const EXEC_TIMEOUT_MS = 30_000;

export class SshCommandError extends Error {}
export class SshAuthError extends Error {}
/** The server's host key isn't the one `~/.ssh/known_hosts` has for it (or that file
 *  can't be read): the connection is refused before any password or key is offered. */
export class SshHostKeyError extends Error {}
/** The server couldn't be reached at all: refused, timed out, no such name. */
export class SshUnreachableError extends Error {}

/** What to tell the user when `host` can't be reached, from the socket's own error. */
export function unreachableMessage(host: Pick<Host, 'name' | 'hostname' | 'port'>, error?: string): string {
  const where = `${host.hostname}:${host.port}`;
  const why = error ?? '';
  if (/ECONNREFUSED/.test(why)) return `Could not reach ${host.name} (${where}): nothing is listening on that port — is SSH running there, and is the port right?`;
  if (/ENOTFOUND|EAI_AGAIN/.test(why)) return `Could not reach ${host.name}: there is no host called ${host.hostname}`;
  if (/timed out|ETIMEDOUT/i.test(why)) return `Could not reach ${host.name} (${where}): no answer — is it switched on, and is the address right?`;
  if (/EHOSTUNREACH|ENETUNREACH/.test(why)) return `Could not reach ${host.name} (${where}): there is no route to it from this network`;
  return `Could not reach ${host.name} (${where})${why ? `: ${why}` : ''}`;
}

/** What to tell the user when `host`'s key was refused — and what to do if the change is expected. */
export function hostKeyMessage(host: Pick<Host, 'name' | 'hostname' | 'port'>, verdict: 'key-changed' | 'unreadable'): string {
  if (verdict === 'unreadable') {
    return `Could not check the host key of ${host.name}: ~/.ssh/known_hosts can't be read`;
  }
  const pattern = hostPattern(host.hostname, host.port);
  return (
    `The host key of ${host.name} (${host.hostname}:${host.port}) has changed since the last connection. ` +
    `That can mean someone is in between — or that the server was reinstalled. If you expect the change, ` +
    `remove the old key with: ssh-keygen -R "${pattern}" — then connect again.`
  );
}

/** The command run (with a PTY attached) to open a terminal already inside a host's
 *  configured default path: `cd` there, then `exec` the user's shell as a login shell
 *  so it replaces the `cd` process rather than leaving it as a parent — indistinguishable
 *  from a plain `ssh -t host` shell once running. `cd` failing (a deleted/renamed
 *  directory) falls through to the login default instead of aborting the connection. */
export function buildCdShellCommand(path: string): string {
  const escaped = path.replaceAll("'", "'\\''");
  return `cd '${escaped}' 2>/dev/null; exec "$SHELL" -l`;
}

/** An authenticated connection to one host, plus the jump-host connections
 *  it is tunnelled through (empty for a direct connection). The bastions
 *  are kept alive for the whole lifetime of the connection; disconnecting
 *  tears the target down first, then each bastion in turn. */
class SshConnection {
  constructor(
    public readonly client: Client,
    private readonly jumps: Client[],
    /** The jump hosts' names, in the same order as `jumps`. */
    private readonly jumpNames: string[] = []
  ) {}

  /** The key exchange this connection negotiated, and whether it is post-quantum. */
  security(): ConnectionSecurity {
    return connectionSecurity(
      this.client,
      this.jumps.map((client, i) => ({ name: this.jumpNames[i] ?? `jump ${i + 1}`, client }))
    );
  }

  disconnect(): void {
    this.client.end();
    for (const jump of this.jumps) jump.end();
  }

  onClose(cb: () => void): void {
    this.client.once('close', cb);
  }
}

/** The settings that decide what a connection to `host` authenticates as, so
 *  two hosts differing only in name, tags or notes share a connection, and an
 *  edited password or key never reuses one made with the old value. */
function connectionKey(host: Host): string {
  return JSON.stringify([host.hostname, host.port, host.user, host.identityFile, host.password, host.passwordRef, host.portRef, jumpValue(host)]);
}

const sharedConnections = new ConnectionPool<Host, SshConnection>(connectionKey, connectAndAuth);

/** The host list ProxyJump chains resolve against: the app's own, as of its last
 *  (re)load, so a connection doesn't re-read and re-parse `hosts.toml` and
 *  `~/.ssh/config`. Unset (tests, one-off tools), chains load it themselves. */
let knownHosts: Host[] | undefined;

/** The host configuration was (re)loaded: resolve jump chains against `hosts`
 *  from now on, and stop handing out the current shared connections — a
 *  reload can change a setting (a jump host's, say) their key can't see.
 *  Connections in use stay up until released. */
export function useHosts(hosts: Host[]): void {
  knownHosts = hosts;
  sharedConnections.invalidateAll();
}

/** Whether `err` is the server refusing to open a channel. */
function isChannelOpenFailure(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { reason?: unknown }).reason !== undefined;
}

export class SshSession {
  /** Set while this session switches from its shared connection to one of its own. */
  private goingDedicated: Promise<void> | undefined;

  private constructor(
    private connection: SshConnection,
    private lease?: Lease<SshConnection>,
    private readonly host?: Host
  ) {}

  /** A session over a connection of its own — for when the connection itself
   *  is the point, e.g. proving that a freshly installed key authenticates. */
  static async connect(host: Host): Promise<SshSession> {
    return new SshSession(await connectAndAuth(host));
  }

  /** A session of its own that signs in to `host` with the private key `key` and
   *  nothing else — no agent, no default key files, no password — so a success
   *  proves that key alone is accepted (the key upgrade relies on that). Jump
   *  hosts on the way sign in as usual. */
  static async connectWithOnlyKey(host: Host, key: Buffer): Promise<SshSession> {
    return new SshSession(await connectAndAuth(host, key));
  }

  /** A session over the connection shared by everything else talking to the
   *  same host (see `connectionPool.ts`), dialled only if there is none yet. */
  static async shared(host: Host): Promise<SshSession> {
    let lease: Lease<SshConnection>;
    try {
      lease = await sharedConnections.acquire(host);
    } catch (e) {
      // Joined a dial started where 1Password may not prompt (the dashboard's
      // poller) — that failure isn't ours: dial again, prompting this time.
      if (!(e instanceof OnePasswordLockedError) || !onePasswordPromptAllowed()) throw e;
      lease = await sharedConnections.acquire(host);
    }
    return new SshSession(lease.connection, lease, host);
  }

  /** Marks a shared connection as suspect, so the next `shared()` for this
   *  host dials afresh rather than reusing it. No-op for an own connection. */
  invalidate(): void {
    this.lease?.invalidate();
  }

  /** Runs a shell command and returns its stdout. stderr is discarded (to
   *  avoid corrupting stdout-only parser input) and the exit code is
   *  ignored — use `runCommandChecked` when it carries the result. */
  async runCommand(cmd: string): Promise<string> {
    return (await this.exec(cmd)).output;
  }

  /** Like `runCommand`, but throws when the remote command exits non-zero.
   *  A missing exit code is treated as success (a leniency mirrored from
   *  the Rust source: failing a command that likely worked is worse than
   *  missing a rare edge case). */
  async runCommandChecked(cmd: string): Promise<string> {
    const { output, exitCode } = await this.exec(cmd);
    if (exitCode !== undefined && exitCode !== 0) {
      throw new SshCommandError(`remote command exited with status ${exitCode}`);
    }
    return output;
  }

  /** For a Snippet "remote" node (core/automation/engine.ts): runs `cmd` and
   *  resolves rather than throwing either way, with a caller-supplied timeout
   *  instead of the fixed 30s `EXEC_TIMEOUT_MS` `runCommand`/`runCommandChecked` use.
   *  Captures stdout+stderr combined — unlike those two, which discard stderr to keep
   *  metrics/probe parser input clean — so `{{nodes.<label>.output}}` sees a failed
   *  command's usual diagnostic (almost always on stderr), and so the shape matches
   *  `runLocalCommand`'s local-node output exactly regardless of node kind. A missing
   *  exit code is treated as success, same leniency as `runCommandChecked`. */
  async runShell(
    cmd: string,
    timeoutMs: number = EXEC_TIMEOUT_MS,
    signal?: AbortSignal,
    /** Written to the command's stdin, which is then closed — how a sudo password
     *  reaches `sudo -S` without ever being on the command line. */
    stdin?: string
  ): Promise<ExecResult> {
    const { channel, exitCode } = await this.execChannel(cmd);
    if (stdin !== undefined) {
      channel.write(stdin);
      channel.end();
    }

    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        channel.destroy();
      }, timeoutMs);
      // Canceled: ask the remote command to stop (servers that honour signal requests
      // pass it on), then close the channel either way.
      const onAbort = (): void => {
        try {
          channel.signal('TERM');
        } catch {
          // not supported on this channel — closing it is all there is
        }
        channel.close();
      };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, { once: true });
      const stopListening = (): void => signal?.removeEventListener('abort', onAbort);

      // Both streams as they came (`output`), and each on its own.
      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      const collect = (into: Buffer[]) => (data: Buffer): void => {
        chunks.push(data);
        into.push(data);
      };
      channel.on('data', collect(outChunks));
      channel.stderr.on('data', collect(errChunks));
      const streams = (): { output: string; stdout: string; stderr: string } => ({
        output: Buffer.concat(chunks).toString('utf-8'),
        stdout: Buffer.concat(outChunks).toString('utf-8'),
        stderr: Buffer.concat(errChunks).toString('utf-8')
      });
      channel.on('close', () => {
        clearTimeout(timer);
        stopListening();
        if (signal?.aborted) {
          resolve({ ...streams(), ok: false, error: 'canceled', exitCode: null });
          return;
        }
        if (timedOut) {
          resolve({ ...streams(), ok: false, error: `command timed out after ${Math.round(timeoutMs / 1000)}s`, exitCode: null, timedOut: true });
          return;
        }
        const code = exitCode();
        const ok = code === undefined || code === 0;
        resolve({ ...streams(), ok, ...(code !== undefined ? { exitCode: code } : {}), error: ok ? undefined : `remote command exited with status ${code}` });
      });
      channel.on('error', (err: Error) => {
        clearTimeout(timer);
        stopListening();
        resolve({ ...streams(), ok: false, error: err.message, exitCode: null });
      });
    });
  }

  /** Opens a channel with a remote PTY + shell (the `ssh -t` equivalent),
   *  for the terminal (pty.ts). `env` forwards the locale, mirroring an ssh
   *  client's default `SendEnv LANG LC_*` (best-effort — servers without
   *  `AcceptEnv` ignore it). A `cwd` (the host's configured default path)
   *  runs as an explicit `exec` command instead of a bare `shell` request —
   *  see `buildCdShellCommand` — so the terminal opens already there rather
   *  than landing on the login default and having a visible `cd` typed at it. */
  async openShell(cols: number, rows: number, env?: Record<string, string>, cwd?: string): Promise<ClientChannel> {
    const pty = { term: 'xterm-256color', cols, rows };
    return this.openChannel(
      (client) =>
        new Promise<ClientChannel>((resolve, reject) => {
          const done = (err: Error | undefined, channel: ClientChannel): void => {
            if (err) reject(err);
            else resolve(channel);
          };
          if (cwd === undefined || cwd.trim() === '') client.shell(pty, { env }, done);
          else client.exec(buildCdShellCommand(cwd), { pty, env }, done);
        })
    );
  }

  /** Opens the SFTP subsystem (Phase 3). */
  async openSftp(): Promise<import('ssh2').SFTPWrapper> {
    return this.openChannel(
      (client) =>
        new Promise((resolve, reject) => {
          client.sftp((err, sftp) => {
            if (err) reject(err);
            else resolve(sftp);
          });
        })
    );
  }

  /** Opens a `direct-tcpip` channel to `host:port` as the server sees it — what
   *  `ssh -L` does per connection. Not a session channel, so `MaxSessions` doesn't
   *  apply and there's nothing to fall back from. */
  forward(host: string, port: number): Promise<ClientChannel> {
    return new Promise((resolve, reject) => {
      this.connection.client.forwardOut('127.0.0.1', 0, host, port, (err, channel) => {
        if (err) reject(err);
        else resolve(channel);
      });
    });
  }

  /** The key exchange the connection under this session negotiated, and
   *  whether it is post-quantum (see `keyExchange.ts`). */
  security(): ConnectionSecurity {
    return this.connection.security();
  }

  /** What the host's SSH server said about itself: its version and which public
   *  key algorithms it accepts (see `keyExchange.ts`). */
  serverInfo(): ServerInfo {
    return serverInfoOf(this.connection.client);
  }

  /** Closes an own connection; gives a shared one back to the pool, which
   *  closes it once nothing else uses it. */
  disconnect(): void {
    if (this.lease !== undefined) this.lease.release();
    else this.connection.disconnect();
  }

  /**
   * Opens a channel via `open`. On a shared connection whose server refuses
   * the channel — a `MaxSessions` lower than sharing assumes — the session
   * moves to a connection of its own and tries once more there, so a
   * restrictive server costs the connection that sharing saved, never the
   * feature.
   */
  private async openChannel<T>(open: (client: Client) => Promise<T>): Promise<T> {
    try {
      return await open(this.connection.client);
    } catch (e) {
      if (this.lease === undefined || !isChannelOpenFailure(e)) throw e;
      this.goingDedicated ??= this.goDedicated().finally(() => (this.goingDedicated = undefined));
      await this.goingDedicated;
      return open(this.connection.client);
    }
  }

  private async goDedicated(): Promise<void> {
    const lease = this.lease;
    if (lease === undefined || this.host === undefined) return;
    this.connection = await connectAndAuth(this.host);
    this.lease = undefined;
    // That connection is full: later sessions should not queue up on it either.
    lease.invalidate();
    lease.release();
  }

  /** Starts `cmd` on an exec channel, listening for its exit status from the moment
   *  the channel exists: ssh2 can read the exit status in the same socket read as the
   *  exec reply and emit it before an `await` on the channel resumes, so a listener
   *  added after that misses it — and a failed command looked like a success.
   *  Every command run on the host comes through here — `runShell`, `runCommand`,
   *  `runCommandChecked` — so it gets Linux line ends here, once (normalizeShellCommand):
   *  the host's shell would read a Windows line end's `\r` as part of each line. */
  private execChannel(cmd: string): Promise<{ channel: ClientChannel; exitCode: () => number | undefined }> {
    return this.openChannel(
      (client) =>
        new Promise((resolve, reject) => {
          client.exec(normalizeShellCommand(cmd), (err, channel) => {
            if (err) {
              reject(err);
              return;
            }
            let code: number | undefined;
            channel.on('exit', (c: number | null) => {
              if (c !== null) code = c;
            });
            resolve({ channel, exitCode: () => code });
          });
        })
    );
  }

  private async exec(cmd: string): Promise<{ output: string; exitCode: number | undefined }> {
    const { channel, exitCode } = await this.execChannel(cmd);

    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      const timer = setTimeout(() => {
        channel.destroy();
        reject(new SshCommandError(`command timed out (30 s): ${cmd}`));
      }, EXEC_TIMEOUT_MS);

      channel.on('data', (data: Buffer) => chunks.push(data));
      channel.stderr.on('data', () => {
        // Discarded — stdout-only parser input, matching the Rust behaviour.
      });
      channel.on('close', () => {
        clearTimeout(timer);
        const raw = Buffer.concat(chunks).toString('utf-8');
        // `.lines()` semantics: normalise \r\n → \n for cross-platform safety.
        const normalised = raw
          .split(/\r\n|\r|\n/)
          .map((l) => `${l}\n`)
          .join('');
        resolve({ output: normalised, exitCode: exitCode() });
      });
      channel.on('error', (err: Error) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }
}

// ---------------------------------------------------------------------------
// Connection + authentication
// ---------------------------------------------------------------------------

/** Wall-clock budget one `SshSession.connect()` needs for `host`: the
 *  per-hop connect timeout once for every bastion in its ProxyJump chain,
 *  plus the target. A chain that fails to resolve costs nothing to
 *  connect; the caller's own attempt reports why. */
export async function connectBudgetMs(host: Host): Promise<number> {
  const hops = await jumpChain(host).then((c) => c.length).catch(() => 0);
  return CONNECT_TIMEOUT_MS * (hops + 1);
}

async function jumpChain(host: Host): Promise<Host[]> {
  if (jumpValue(host) === undefined) return [];
  return resolveChain(host, knownHosts ?? (await loadAllHosts()));
}

async function connectAndAuth(host: Host, onlyKey?: Buffer): Promise<SshConnection> {
  const chain = await jumpChain(host);

  const jumps: Client[] = [];
  for (const hop of chain) {
    reportConnectStage({ stage: 'jump', host: hop.name });
    try {
      const client = await withoutConnectProgress(() =>
        jumps.length === 0 ? connectDirect(hop) : connectTunnelled(jumps[jumps.length - 1], hop)
      );
      jumps.push(client);
    } catch (e) {
      for (const j of jumps) j.end();
      if (e instanceof OnePasswordLockedError) throw e;
      throw new SshAuthError(`ProxyJump via '${hop.name}' failed: ${(e as Error).message}`);
    }
  }

  let target: Client;
  try {
    target = jumps.length === 0 ? await connectDirect(host, onlyKey) : await connectTunnelled(jumps[jumps.length - 1], host, onlyKey);
  } catch (e) {
    for (const j of jumps) j.end();
    if (e instanceof OnePasswordLockedError) throw e;
    const via = chain.length > 0 ? chain[chain.length - 1].name : undefined;
    throw new SshAuthError(via !== undefined ? `connecting via '${via}' failed: ${(e as Error).message}` : (e as Error).message);
  }

  return new SshConnection(target, jumps, chain.map((hop) => hop.name));
}

/** `host` with its address and user read from 1Password where they are references
 *  (`op://…` in the field itself), and its port where it has a `portRef`. Done per
 *  hop, before dialling it. */
export async function resolveHostAddress(host: Host): Promise<Host> {
  if ([host.hostname, host.user].some(isSecretReference) || host.portRef !== undefined || host.passwordRef !== undefined) {
    reportConnectStage({ stage: 'onePassword' });
  }
  const hostname = await resolveReference(host.hostname);
  const port = await resolvePort(host.portRef, host.port);
  const user = await resolveReference(host.user);
  if (hostname === host.hostname && port === host.port && user === host.user) return host;
  return { ...host, hostname, port, user };
}

/** Opens a TCP connection to `host` and authenticates. */
async function connectDirect(host: Host, onlyKey?: Buffer): Promise<Client> {
  return authenticate(await resolveHostAddress(host), {}, onlyKey);
}

/** Reaches `host` through the already-connected bastion `via`: a
 *  `direct-tcpip` channel on the bastion carries a second SSH session to
 *  the target, which is verified and authenticated in its own right. */
async function connectTunnelled(via: Client, saved: Host, onlyKey?: Buffer): Promise<Client> {
  const host = await resolveHostAddress(saved);
  const stream = await new Promise<import('ssh2').ClientChannel>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SSH connection timed out (10 s)')), CONNECT_TIMEOUT_MS);
    // The originator address is informational; servers only log it.
    via.forwardOut('127.0.0.1', 0, host.hostname, host.port, (err, channel) => {
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(channel);
    });
  });
  return authenticate(host, { sock: stream }, onlyKey);
}

/** The password for `host`: resolved from its 1Password reference if it has one,
 *  else the stored one. Resolved before connecting — a Windows Hello or Touch ID
 *  prompt can take longer than the connect timeout allows mid-handshake. */
async function hostPassword(host: Host): Promise<string | undefined> {
  if (host.passwordRef === undefined) return host.password;
  return readSecretCached(host.passwordRef);
}

/** The auth methods to offer `host`, in priority order: agent → explicit
 *  identity file → default key files → password. Unreadable key files are
 *  left out; an unparseable (e.g. passphrase-protected) one is skipped by
 *  `ssh2` itself. A 1Password reference that can't be read drops the password
 *  and says why in `problems`, so the keys still get their turn. */
async function authMethods(
  host: Host,
  problems: string[],
  locked: OnePasswordLockedError[]
): Promise<AnyAuthMethod[]> {
  const username = host.user;
  const methods: AnyAuthMethod[] = [];

  const agentPath = defaultAgentPath();
  if (agentPath !== undefined) methods.push({ type: 'agent', username, agent: agentPath });

  // Read side by side and off the main thread; a missing file just drops out.
  const keyPaths = [...(host.identityFile !== undefined ? [expandTilde(host.identityFile)] : []), ...defaultKeyPaths()];
  const keys = await Promise.all(keyPaths.map(tryReadKey));
  for (const key of keys) if (key !== undefined) methods.push({ type: 'publickey', username, key });

  let password: string | undefined;
  try {
    password = await hostPassword(host);
  } catch (e) {
    if (e instanceof OnePasswordLockedError) locked.push(e);
    problems.push((e as Error).message);
  }
  if (password !== undefined) methods.push({ type: 'password', username, password });
  return methods;
}

/** Authenticates against `host` over a connection carrying `extra` (either
 *  nothing, for a direct dial, or a tunnel `sock`).
 *
 *  Every method is tried in turn on a single connection, so a host that only
 *  accepts the last method (typically the password) costs one TCP connect and
 *  one key exchange rather than one per method. A server with a low
 *  `MaxAuthTries` can drop that connection before the list is exhausted
 *  ("Too many authentication failures"); only then does it fall back to a
 *  fresh connection per method, so every method still gets its turn. */
async function authenticate(host: Host, extra: Partial<ConnectConfig>, onlyKey?: Buffer): Promise<Client> {
  /** Set when the host key was refused: no point trying another method then. */
  let refusedKey: 'key-changed' | 'unreadable' | undefined;
  /** Set once the server presented its key — it was reached. */
  let reached = false;
  // Captured here: the host-key check runs from socket events, outside this context.
  const report = connectReporter();
  const base: ConnectConfig = {
    host: host.hostname,
    port: host.port,
    username: host.user,
    readyTimeout: CONNECT_TIMEOUT_MS,
    keepaliveInterval: 15_000,
    keepaliveCountMax: 3,
    hostVerifier: makeHostVerifier(
      host.hostname,
      host.port,
      (verdict) => (refusedKey = verdict),
      (stage) => {
        if (stage.stage === 'hostKey') reached = true;
        report(stage);
      }
    ),
    ...extra
  };

  const problems: string[] = [];
  const locked: OnePasswordLockedError[] = [];
  const methods: AnyAuthMethod[] = onlyKey
    ? [{ type: 'publickey', username: host.user, key: onlyKey }]
    : await authMethods(host, problems, locked);
  report({ stage: 'reach' });
  if (methods.length > 0) {
    const attempt = await tryConnect({ ...base, authHandler: methods });
    if (attempt.client) return attempt.client;
    if (refusedKey) throw new SshHostKeyError(hostKeyMessage(host, refusedKey));
    // Never got as far as the server's key: it isn't reachable — not a sign-in problem.
    if (!reached) throw new SshUnreachableError(unreachableMessage(host, attempt.error));

    // A tunnel `sock` is consumed by its first connection, so a per-method
    // retry can't reuse it — and there is nothing left to retry when the
    // server rejected every method, or never got as far as asking.
    if (attempt.handshake && !attempt.exhausted && extra.sock === undefined && methods.length > 1) {
      for (const method of methods) {
        const retry = await tryConnect({ ...base, authHandler: [method] });
        if (retry.client) return retry.client;
      }
    }
  }

  // The keys didn't do it and the password is still in 1Password: not a sign-in
  // failure, the password just wasn't read (no prompt allowed here).
  if (locked.length > 0) throw locked[0];
  const why = problems.length > 0 ? ` (${problems.join('; ')})` : '';
  throw new SshAuthError(`SSH authentication failed for ${host.name}${why}`);
}

interface ConnectAttempt {
  client?: Client;
  /** The key exchange completed, so the failure happened during auth. */
  handshake: boolean;
  /** The server rejected every offered method (as opposed to hanging up early). */
  exhausted: boolean;
  /** What went wrong, as ssh2 or the socket said it. */
  error?: string;
}

async function tryConnect(config: ConnectConfig): Promise<ConnectAttempt> {
  return new Promise((resolve) => {
    const client = new Client();
    let settled = false;
    let handshake = false;
    let error: string | undefined;
    const fail = (exhausted: boolean): void => {
      if (settled) return;
      settled = true;
      resolve({ handshake, exhausted, error });
    };
    client.on('connect', () => client.setNoDelay(true));
    client.on('handshake', (negotiated?: { kex?: string }) => {
      handshake = true;
      if (typeof negotiated?.kex === 'string') recordKex(client, negotiated.kex);
    });
    client.on('ready', () => {
      recordServerInfo(client);
      if (settled) return;
      settled = true;
      resolve({ client, handshake: true, exhausted: false });
    });
    client.on('error', (err: Error & { level?: string }) => {
      // An unreachable agent (no agent running) is reported as an error, but
      // `ssh2` carries on with the next method on the same connection.
      if (err.level === 'agent') return;
      error ??= err.message;
      fail(err.level === 'client-authentication');
    });
    client.on('close', () => fail(false));
    try {
      client.connect(config);
    } catch {
      fail(false);
    }
  });
}

/** The host-key verifier for `host`. `ssh2` hands the raw SSH wire-format
 *  public key to the callback (no `hostHash` option set). */
function makeHostVerifier(
  hostname: string,
  port: number,
  onRefused: (verdict: 'key-changed' | 'unreadable') => void,
  report: (stage: { stage: 'hostKey' } | { stage: 'signIn' }) => void
): NonNullable<ConnectConfig['hostVerifier']> {
  return (keyBlob: Buffer, callback: (valid: boolean) => void): void => {
    // Reached the server: it presented its key. Accepted, sign-in comes next.
    report({ stage: 'hostKey' });
    const accept = (): void => {
      report({ stage: 'signIn' });
      callback(true);
    };
    checkKnownHosts(hostname, port, keyBlob)
      .then(async (verdict) => {
        switch (verdict) {
          case 'known-match':
            accept();
            return;
          case 'unknown':
            // Trust On First Use: accept, and record best-effort. Recording
            // failure must never fail the connection it accepted.
            await learnKnownHost(hostname, port, keyBlob);
            accept();
            return;
          case 'key-changed':
          case 'unreadable':
            onRefused(verdict);
            callback(false);
        }
      })
      .catch(() => {
        onRefused('unreadable');
        callback(false);
      });
  };
}

/** The SSH agent to ask for keys. On Windows that is the OpenSSH agent pipe,
 *  which is also where 1Password's SSH agent listens once enabled. Elsewhere
 *  `SSH_AUTH_SOCK`; failing that — a GUI app on macOS usually doesn't get it
 *  from a shell profile — 1Password's own agent socket, if it is running. */
function defaultAgentPath(): string | undefined {
  if (process.platform === 'win32') return '\\\\.\\pipe\\openssh-ssh-agent';
  if (process.env.SSH_AUTH_SOCK) return process.env.SSH_AUTH_SOCK;
  const onePasswordSockets =
    process.platform === 'darwin'
      ? [join(homedir(), 'Library', 'Group Containers', '2BUA8C4S2C.com.1password', 't', 'agent.sock')]
      : [join(homedir(), '.1password', 'agent.sock')];
  return onePasswordSockets.find((p) => existsSync(p));
}

/** Returns the standard default SSH private key paths, in priority order. */
function defaultKeyPaths(): string[] {
  const ssh = join(homedir(), '.ssh');
  return ['id_ed25519', 'id_rsa', 'id_ecdsa', 'id_ecdsa_sk', 'id_ed25519_sk'].map((name) => join(ssh, name));
}

async function tryReadKey(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch {
    return undefined;
  }
}

export function expandTilde(path: string): string {
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return join(homedir(), path.slice(2));
  return path;
}
