/**
 * DTOs crossing the IPC boundary. Ported from crates/omnyssh-gui/src/dto.rs.
 * Secret fields (`password`, key material) never appear on an outbound DTO.
 */

import type { Host, HostSource, MonitorMode } from './core/ssh/client.js';
import { normalizeMonitorMode } from './core/ssh/client.js';
import { jumpValue } from './core/ssh/jump.js';
import type { Snippet, NodeTarget, GitHubStep, IfBranch, IfCondition, Automation, AutomationCall, AutomationParam, AutomationParamKind, NodeResult, NodeStatus } from './core/automation/types.js';
import type { ImportResult } from './core/automation/bundle.js';
import type { ImportAction, ImportEntryPreview } from './core/config/sshHostBundle.js';
import { rdpSettingsFrom, type RdpSettings, type RemoteDesktopConnection, type RemoteDesktopProtocol } from './core/config/remoteDesktop.js';
import type { ConnectionStatus, Metrics } from './event.js';
import type { ProcessInfo } from './core/ssh/metrics.js';
import type { DetectedService, ServiceKind, ServiceMetric } from './core/ssh/services/types.js';

export type HostSourceDto = 'sshConfig' | 'manual';
export type MonitorModeDto = 'ssh' | 'tcpPort';

export interface HostDto {
  name: string;
  hostname: string;
  user: string;
  port: number;
  tags: string[];
  notes?: string;
  /** The dashboard folder; unset means none. */
  folder?: string;
  source: HostSourceDto;
  hasKey: boolean;
  passwordAuthDisabled?: boolean;
  monitoring: MonitorModeDto;
  monitorPort?: number;
  defaultPath?: string;
  startupCommand?: string;
  /** A 1Password reference — not a secret itself, so it travels both ways. */
  passwordRef?: string;
  /** The port's 1Password reference, likewise. */
  portRef?: string;
  /** The sudo password's 1Password reference, likewise. */
  sudoPasswordRef?: string;
  /** The jump host(s) it connects through (ProxyJump), if any. */
  proxyJump?: string;
}

/** Inbound host form payload for `save_host`. Always builds a manual `Host`:
 *  editing an SSH-config import saves a copy that shadows it. `password`/
 *  `identityFile` arrive here but never travel back out on `HostDto`. */
export interface HostInputDto {
  name: string;
  hostname: string;
  user: string;
  port: number;
  identityFile?: string;
  password?: string;
  proxyJump?: string;
  tags: string[];
  notes?: string;
  /** The dashboard folder; blank or unset means none. */
  folder?: string;
  monitoring?: MonitorModeDto;
  monitorPort?: number;
  defaultPath?: string;
  startupCommand?: string;
  /** A 1Password reference — not a secret itself, so it travels both ways. */
  passwordRef?: string;
  /** The port's 1Password reference, likewise. */
  portRef?: string;
  /** The sudo password's 1Password reference, likewise. */
  sudoPasswordRef?: string;
}

function sourceToDto(source: HostSource): HostSourceDto {
  return source === 'ssh_config' ? 'sshConfig' : 'manual';
}

function sourceFromDto(source: HostSourceDto): HostSource {
  return source === 'sshConfig' ? 'ssh_config' : 'manual';
}

export function monitorModeToDto(mode: MonitorMode): MonitorModeDto {
  return mode === 'tcp_port' ? 'tcpPort' : 'ssh';
}

export function monitorModeFromDto(mode: MonitorModeDto): MonitorMode {
  return normalizeMonitorMode(mode === 'tcpPort' ? 'tcp_port' : 'ssh');
}

/** Maps a full `Host` (secrets included) to the DTO the frontend sees. */
export function hostToDto(host: Host): HostDto {
  return {
    name: host.name,
    hostname: host.hostname,
    user: host.user,
    port: host.port,
    tags: host.tags,
    notes: host.notes,
    folder: host.folder,
    source: sourceToDto(host.source),
    hasKey: host.identityFile !== undefined,
    passwordAuthDisabled: host.passwordAuthDisabled,
    monitoring: monitorModeToDto(host.monitoring),
    monitorPort: host.monitorPort,
    defaultPath: host.defaultPath,
    startupCommand: host.startupCommand,
    passwordRef: host.passwordRef,
    portRef: host.portRef,
    sudoPasswordRef: host.sudoPasswordRef,
    proxyJump: jumpValue(host)
  };
}

/** Builds a brand-new manual `Host` from an inbound form payload (no prior
 *  record to preserve fields from — see `upsertHost` in ipc/hosts.ts for the
 *  edit-in-place path, which layers this over the existing record). */
export function hostFromInputDto(input: HostInputDto): Host {
  return {
    name: input.name,
    hostname: input.hostname,
    user: input.user,
    port: input.port,
    identityFile: input.identityFile,
    password: input.password,
    proxyJump: input.proxyJump,
    tags: input.tags,
    notes: input.notes,
    folder: input.folder?.trim() || undefined,
    source: 'manual',
    monitoring: input.monitoring !== undefined ? monitorModeFromDto(input.monitoring) : 'ssh',
    monitorPort: input.monitorPort,
    defaultPath: input.defaultPath,
    startupCommand: input.startupCommand,
    passwordRef: input.passwordRef,
    portRef: input.portRef || undefined,
    sudoPasswordRef: input.sudoPasswordRef || undefined
  };
}

export type NodeTargetDto = NodeTarget;

export interface SnippetDto {
  id: string;
  name: string;
  command: string;
  timeoutSecs: number;
  /** Where the Snippets screen lists it; `'SFTP menu'` also puts it in
   *  the SFTP browser's right-click menu. Absent: uncategorized. */
  category?: string;
  /** In the SFTP menu category: the submenu it's under there (`Docker ▸`). */
  submenu?: string;
}

export function snippetToDto(snippet: Snippet): SnippetDto {
  return snippet;
}

export function snippetFromDto(dto: SnippetDto): Snippet {
  return dto;
}

export interface AutomationNodeDto {
  id: string;
  /** `''` for an upload node. */
  snippetId: string;
  /** Set for an upload node: a local file — or, with `source: 'wsl'`, a file inside WSL —
   *  to copy to the automation's host. */
  upload?: { from: string; to: string; source?: 'wsl'; wslDistro?: string };
  /** Set for a GitHub node: a workflow to run, or a release file to download. */
  github?: GitHubStep;
  /** Set for an If node: what it asks. */
  condition?: IfCondition;
  /** Set for a "run automation" node: which automation, and the values for its parameters. */
  call?: AutomationCall;
  /** For a `'wsl'` node: the WSL distribution; unset means the default one. */
  wslDistro?: string;
  label: string;
  continueOnError: boolean;
  target: NodeTargetDto;
  position?: { x: number; y: number };
}

export interface AutomationEdgeDto {
  from: string;
  to: string;
  /** Out of an If node: which way. */
  branch?: IfBranch;
}

export type AutomationParamKindDto = AutomationParamKind;

export interface AutomationParamDto {
  name: string;
  kind: AutomationParamKindDto;
  label?: string;
  default?: string;
  /** For a `'choice'` param: what its drop-down offers. */
  options?: string[];
}

export function automationParamToDto(param: AutomationParam): AutomationParamDto {
  return param;
}

export function automationParamFromDto(dto: AutomationParamDto): AutomationParam {
  return dto;
}

export interface AutomationDto {
  name: string;
  params: AutomationParamDto[];
  nodes: AutomationNodeDto[];
  edges: AutomationEdgeDto[];
  startLinks?: string[];
  /** How many nodes may run at once; unset or 1 is one after the other. */
  maxParallel?: number;
}

export function automationToDto(automation: Automation): AutomationDto {
  return automation;
}

export function automationFromDto(dto: AutomationDto): Automation {
  return dto;
}

export type NodeStatusDto = NodeStatus;

export interface NodeResultDto {
  nodeId: string;
  label: string;
  status: NodeStatusDto;
  output: string;
  error?: string;
  durationMs: number;
}

export function nodeResultToDto(result: NodeResult): NodeResultDto {
  return result;
}

/** What `import_bundle` resolves with — `null` when the user canceled the file picker,
 *  otherwise which kind of thing landed in the library and under what name (an Automation's
 *  may differ from the file's own, if it collided with one already there — see
 *  `mergeAutomationBundle`), so the renderer can say what happened rather than just refresh
 *  silently. */
export type ImportResultDto = ImportResult;

/** One entry of an SSH-host or RDP-profile file, as the import dialog lists it. */
export type ConnectionImportEntryDto = ImportEntryPreview;

/** What `preview_ssh_hosts_import` / `preview_rdp_profiles_import` resolve with — `null`
 *  when the file picker was canceled. `token` names the file for
 *  `apply_connection_import`. For an RDP file, `hosts` are the SSH hosts its profiles
 *  tunnel through. */
export interface ConnectionImportPreviewDto {
  token: string;
  fileName: string;
  hosts: ConnectionImportEntryDto[];
  profiles: ConnectionImportEntryDto[];
  /** Tunnel hosts the profiles name that neither the file nor this machine has. */
  missingTunnelHosts: string[];
}

export type ConnectionImportActionDto = ImportAction;

/** The user's choice for each conflicting entry, keyed by the entry's `key`. */
export interface ConnectionImportDecisionsDto {
  hosts?: Record<string, ConnectionImportActionDto>;
  profiles?: Record<string, ConnectionImportActionDto>;
}

/** How many entries `apply_connection_import` brought in. */
export interface ConnectionImportResultDto {
  hosts: number;
  profiles: number;
}

/** Whether the 1Password CLI is installed (`onepassword_status`), and how to get it. */
export interface OnePasswordStatusDto {
  installed: boolean;
  version?: string;
  command?: string;
  docsUrl: string;
}

export interface CommandError {
  message: string;
}

/** What an IPC handler throws. An `Error`, not a plain `{ message }`: Electron hands a
 *  rejected `invoke` only the thrown value's `toString()`, so a plain object reached the
 *  renderer as "[object Object]" and every error message was lost in the real app. The
 *  renderer (`bindings.ts` → `call`) strips Electron's "Error invoking remote method"
 *  wrapping again. */
export function toCommandError(err: unknown): CommandError & Error {
  return new Error(err instanceof Error ? err.message : String(err));
}

export type RemoteDesktopProtocolDto = RemoteDesktopProtocol;

/** A saved RDP/VNC connection profile as the frontend sees it — password omitted,
 *  `hasPassword` tells the editor whether one is stored (mirrors `HostDto.hasKey`). */
export interface RemoteDesktopConnectionDto extends RdpSettings {
  id: string;
  name: string;
  protocol: RemoteDesktopProtocolDto;
  hostname: string;
  port: number;
  username?: string;
  hasPassword: boolean;
  domain?: string;
  viewOnly?: boolean;
  /** SSH host the connection is tunnelled through. */
  viaHost?: string;
  /** A 1Password reference — not a secret itself, so it travels both ways. */
  passwordRef?: string;
  /** The port's 1Password reference, likewise. */
  portRef?: string;
  /** The Remote Desktop screen's folder; unset means none. */
  folder?: string;
}

/** Inbound form payload for `save_remote_desktop_connection`. `password` arrives here
 *  but never travels back out on `RemoteDesktopConnectionDto`; omitted means "keep the
 *  stored value" on an edit (see `upsertRemoteDesktopConnection`). */
export interface RemoteDesktopConnectionInputDto extends RdpSettings {
  id: string;
  name: string;
  protocol: RemoteDesktopProtocolDto;
  hostname: string;
  port: number;
  username?: string;
  password?: string;
  domain?: string;
  viewOnly?: boolean;
  /** SSH host the connection is tunnelled through. */
  viaHost?: string;
  /** A 1Password reference — not a secret itself, so it travels both ways. */
  passwordRef?: string;
  /** The port's 1Password reference, likewise. */
  portRef?: string;
  /** The Remote Desktop screen's folder; blank or unset means none. */
  folder?: string;
}

/** Credentials typed in the embedded viewer for a profile that doesn't store them;
 *  used for that one connection, never saved. */
export interface RdpCredentialsDto {
  username: string;
  password: string;
  domain?: string;
}

/** A step of connecting an embedded RDP session: reading 1Password, opening the SSH
 *  tunnel, reaching the server, securing the connection (TLS, certificate), signing in. */
export type RdpConnectStageDto = 'onePassword' | 'tunnel' | 'reach' | 'secure' | 'signin';

/** `rdp-connect-progress`: the step a tab's connection has reached (`key` names the tab). */
export interface RdpConnectProgressDto {
  key: string;
  stage: RdpConnectStageDto;
}

/** What `rdp_embedded_open` answers: ready to connect, or first ask for credentials
 *  the profile doesn't store (the username/domain it has are there to prefill). */
export type RdpEmbeddedOpenDto =
  | ({ kind: 'ready' } & RdpEmbeddedSessionDto)
  | {
      kind: 'credentials';
      username?: string;
      domain?: string;
      /** Why it asks: 1Password couldn't give the sign-in (otherwise none is saved). */
      reason?: string;
    };

/** What the renderer's embedded RDP client needs to connect (`rdp_embedded_open`). */
export interface RdpEmbeddedSessionDto {
  /** One-time token: the client's RDCleanPath "proxy auth". */
  token: string;
  /** The local gateway's WebSocket URL. */
  proxyUrl: string;
  destination: string;
  username: string;
  /** Needed by the client itself for CredSSP (NLA). */
  password: string;
  domain?: string;
}

/** What happened in an embedded session's handshake (`rdp_embedded_status`). */
export interface RdpEmbeddedStatusDto {
  failure?: string;
  notice?: string;
}

/** What the renderer's embedded VNC client (noVNC) connects with (`vnc_embedded_open`). */
export interface VncEmbeddedSessionDto {
  token: string;
  /** The local gateway's WebSocket URL for this session. */
  url: string;
  /** Handed to noVNC so it signs in by itself; left out, it asks when the server wants them. */
  username?: string;
  password?: string;
  /** 1Password couldn't give the sign-in: why, for the tab's own sign-in prompt. */
  signInProblem?: string;
}

/** Why an embedded VNC session couldn't connect (`vnc_embedded_status`). */
export interface VncEmbeddedStatusDto {
  failure?: string;
}

/** What `vnc_launch` resolves with once the external viewer has been asked to open. */
export interface VncLaunchResultDto {
  notice?: string;
}

/** What `rdp_launch` resolves with once the native client is running. */
export interface RdpLaunchResultDto {
  /** Something the user should know about how it was launched. */
  notice?: string;
}

export function remoteDesktopConnectionToDto(connection: RemoteDesktopConnection): RemoteDesktopConnectionDto {
  return {
    id: connection.id,
    name: connection.name,
    protocol: connection.protocol,
    hostname: connection.hostname,
    port: connection.port,
    username: connection.username,
    hasPassword: connection.password !== undefined,
    domain: connection.domain,
    viewOnly: connection.viewOnly,
    viaHost: connection.viaHost,
    passwordRef: connection.passwordRef,
    portRef: connection.portRef,
    folder: connection.folder,
    ...rdpSettingsFrom(connection as unknown as Record<string, unknown>)
  };
}

/** Builds a `RemoteDesktopConnection` from an inbound form payload. No prior record to
 *  preserve fields from — see `upsertRemoteDesktopConnection` in
 *  `ipc/remoteDesktop.ts` for the edit-in-place path. */
export function remoteDesktopConnectionFromInputDto(input: RemoteDesktopConnectionInputDto): RemoteDesktopConnection {
  return {
    id: input.id,
    name: input.name,
    protocol: input.protocol,
    hostname: input.hostname,
    port: input.port,
    username: input.username,
    password: input.password,
    domain: input.domain,
    viewOnly: input.viewOnly,
    viaHost: input.viaHost,
    passwordRef: input.passwordRef || undefined,
    portRef: input.portRef || undefined,
    folder: input.folder?.trim() || undefined,
    ...rdpSettingsFrom(input as unknown as Record<string, unknown>)
  };
}

// ---------------------------------------------------------------------------
// Connection status / metrics / services (Phase 2)
// ---------------------------------------------------------------------------

export type ConnectionStatusDto = { kind: 'unknown' } | { kind: 'connecting' } | { kind: 'connected' } | { kind: 'failed'; message: string }
  /** Waiting for 1Password: the dashboard doesn't prompt on its own (see `PollManager.unlock`). */
  | { kind: 'locked'; message: string };

export function connectionStatusToDto(status: ConnectionStatus): ConnectionStatusDto {
  return status;
}

export interface ProcessDto {
  name: string;
  cpuPercent: number;
  memPercent: number;
}

function processToDto(p: ProcessInfo): ProcessDto {
  return { name: p.name, cpuPercent: p.cpuPercent, memPercent: p.memPercent };
}

export interface MetricsDto {
  cpuPercent?: number;
  ramPercent?: number;
  diskPercent?: number;
  uptime?: string;
  loadAvg?: string;
  osInfo?: string;
  topProcesses: ProcessDto[];
  ageSeconds: number;
}

/** Flattens `Metrics.lastUpdated` (an epoch-ms timestamp) to `ageSeconds`,
 *  mirroring the Rust DTO's `Instant.elapsed()` flattening at emit time. */
export function metricsToDto(metrics: Metrics): MetricsDto {
  return {
    cpuPercent: metrics.cpuPercent,
    ramPercent: metrics.ramPercent,
    diskPercent: metrics.diskPercent,
    uptime: metrics.uptime,
    loadAvg: metrics.loadAvg,
    osInfo: metrics.osInfo,
    topProcesses: (metrics.topProcesses ?? []).map(processToDto),
    ageSeconds: Math.max(0, Math.round((Date.now() - metrics.lastUpdated) / 1000))
  };
}

export type ServiceKindDto = ServiceKind;

export interface ServiceMetricDto {
  name: string;
  value: number;
}

function serviceMetricToDto(m: ServiceMetric): ServiceMetricDto {
  return m;
}

export interface ServiceDto {
  kind: ServiceKindDto;
  metrics: ServiceMetricDto[];
}

export function serviceToDto(service: DetectedService): ServiceDto {
  return { kind: service.kind, metrics: service.metrics.map(serviceMetricToDto) };
}
