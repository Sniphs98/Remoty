// Thin typed wrappers over the generated command bindings (tech-gui.md §3.5).
// Components call these, never `invoke` directly.

import { commands, type Channel } from '$lib/bindings';
import type {
  AiChatgptAccountDto,
  AiCliProviderDto,
  AiCliStatusDto,
  AiCommandReportDto,
  AiProblemDetailDto,
  AiProblemDto,
  AiProblemStatusDto,
  AiProviderDto,
  AiSettingsDto,
  AiSettingsInputDto,
  AiAutoApproveDto,
  AiShellContextDto,
  SnippetDto,
  TerminalProfileDto,
  ConnectionSecurityDto,
  KeyUpgradeCheckDto,
  GitHubSettingsDto,
  GitHubSettingsInputDto,
  GitHubTestDto,
  GitHubWorkflowDto,
  GitHubWorkflowInputDto,
  FileEntryDto,
  SudoInfoDto,
  SudoOpDto,
  SudoResultDto,
  AutomationDto,
  ConnectionImportDecisionsDto,
  ConnectionImportPreviewDto,
  ConnectionImportResultDto,
  HostDto,
  HostInputDto,
  ImportResultDto,
  OnePasswordStatusDto,
  RdpCredentialsDto,
  RdpEmbeddedOpenDto,
  RdpEmbeddedStatusDto,
  RdpLaunchResultDto,
  RemoteDesktopConnectionDto,
  RemoteDesktopConnectionInputDto,
  VncEmbeddedSessionDto,
  VncEmbeddedStatusDto,
  ZshProfileDto,
  ZshProfileInputDto,
  VncLaunchResultDto,
  TerminalBytes,
  UpdateConfigDto,
  UpdateInfoDto
} from '$lib/bindings';

export async function listHosts(): Promise<HostDto[]> {
  const res = await commands.listHosts();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Reload hosts from disk and (re)start the pollers; broadcasts `hosts-loaded`. */
export async function reloadHosts(): Promise<void> {
  const res = await commands.reloadHosts();
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Add or edit a manual host in `hosts.toml`. Call `reloadHosts` after to refresh. */
export async function saveHost(input: HostInputDto): Promise<void> {
  const res = await commands.saveHost(input);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Delete a manual host by name. A missing / SSH-config name is a no-op success. */
export async function deleteHost(name: string): Promise<void> {
  const res = await commands.deleteHost(name);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Open a terminal for `hostName`, streaming raw output into `onOutput`; returns the
 *  public session id used by the write/resize/close wrappers (tech-gui.md §3.3/§4.2). */
/** The shells a local terminal tab can open here. */
export async function terminalProfiles(): Promise<TerminalProfileDto[]> {
  const res = await commands.terminalProfiles();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function terminalOpenLocal(
  profileId: string,
  cols: number,
  rows: number,
  onOutput: Channel<TerminalBytes>
): Promise<number> {
  const res = await commands.terminalOpenLocal(profileId, cols, rows, onOutput);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function terminalOpen(
  hostName: string,
  cols: number,
  rows: number,
  onOutput: Channel<TerminalBytes>,
  progressKey?: string,
  oneTimePassword?: string
): Promise<number> {
  const res = await commands.terminalOpen(hostName, cols, rows, onOutput, progressKey, oneTimePassword);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Send keystrokes (UTF-8 bytes) to a terminal. */
export async function terminalWrite(sessionId: number, data: Uint8Array): Promise<void> {
  const res = await commands.terminalWrite(sessionId, data);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Reflow a terminal to `cols` x `rows`. */
export async function terminalResize(sessionId: number, cols: number, rows: number): Promise<void> {
  const res = await commands.terminalResize(sessionId, cols, rows);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Close a terminal and its connection. Idempotent for an already-closed id. */
/** The key exchange an SSH tab's connection negotiated; null for an unknown session. */
export async function terminalSecurity(sessionId: number): Promise<ConnectionSecurityDto | null> {
  const res = await commands.terminalSecurity(sessionId);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function terminalClose(sessionId: number): Promise<void> {
  const res = await commands.terminalClose(sessionId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Open an SFTP session for `hostName`; returns the public session id the sftp_*
 *  wrappers use, and the tab's `sftp-*` events carry (tech-gui.md §3.4/§4.2). */
export async function sftpOpen(hostName: string): Promise<number> {
  const res = await commands.sftpOpen(hostName);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** List a remote directory; the result arrives as `sftp-dir-listed`. */
/** The host's default path, read from 1Password when it is a reference; null if none. */
export async function sftpDefaultPath(hostName: string): Promise<string | null> {
  const res = await commands.sftpDefaultPath(hostName);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function sftpList(sessionId: number, path: string): Promise<void> {
  const res = await commands.sftpList(sessionId, path);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** A remote folder's entries, returned rather than shown in a pane. */
export async function sftpListEntries(sessionId: number, path: string): Promise<FileEntryDto[]> {
  const res = await commands.sftpListEntries(sessionId, path);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

// The mutating sftp_* commands take the op id their `sftp-op-done` (and, for a transfer,
// `transfer-progress`) events echo back, so an event is tied to its op by id rather than
// by arrival order — ops of a batch run side by side (stores/sftpQueue.ts).

/** Upload a local file to a remote path; progress arrives as `transfer-progress`. */
export async function sftpUpload(sessionId: number, local: string, remote: string, opId?: number): Promise<void> {
  const res = await commands.sftpUpload(sessionId, local, remote, opId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Download a remote file to a local path; progress arrives as `transfer-progress`. */
export async function sftpDownload(
  sessionId: number,
  local: string,
  remote: string,
  opId?: number
): Promise<void> {
  const res = await commands.sftpDownload(sessionId, local, remote, opId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Download a remote folder with everything below it into a local folder; progress
 *  (across the whole folder) arrives as `transfer-progress`. */
export async function sftpDownloadDir(sessionId: number, local: string, remote: string, opId?: number): Promise<void> {
  const res = await commands.sftpDownloadDir(sessionId, local, remote, opId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Create a remote directory; completion arrives as `sftp-op-done`. */
export async function sftpMkdir(sessionId: number, path: string, opId?: number): Promise<void> {
  const res = await commands.sftpMkdir(sessionId, path, opId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Rename / move a remote path; completion arrives as `sftp-op-done`. */
export async function sftpRename(sessionId: number, from: string, to: string, opId?: number): Promise<void> {
  const res = await commands.sftpRename(sessionId, from, to, opId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Copy a remote file or folder to another path on the same host (a `cp` there, the
 *  data never leaves the server); completion arrives as `sftp-op-done`. */
export async function sftpCopy(sessionId: number, from: string, to: string, opId?: number): Promise<void> {
  const res = await commands.sftpCopy(sessionId, from, to, opId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Delete a remote file (or empty directory); completion arrives as `sftp-op-done`. */
export async function sftpDelete(sessionId: number, path: string, opId?: number): Promise<void> {
  const res = await commands.sftpDelete(sessionId, path, opId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Stop running transfers; each still ends with its `sftp-op-done` (`canceled`). */
export async function sftpCancel(sessionId: number, opIds: number[]): Promise<void> {
  const res = await commands.sftpCancel(sessionId, opIds);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Create an empty remote file (never over one); completion arrives as `sftp-op-done`. */
export async function sftpCreateFile(sessionId: number, path: string, opId?: number): Promise<void> {
  const res = await commands.sftpCreateFile(sessionId, path, opId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Set a remote entry's permission bits; completion arrives as `sftp-op-done`. */
export async function sftpChmod(sessionId: number, path: string, mode: number, opId?: number): Promise<void> {
  const res = await commands.sftpChmod(sessionId, path, mode, opId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Pack `names` in the remote folder `dir` into a new .tar.gz; `sftp-op-done` when done. */
export async function sftpCompress(sessionId: number, dir: string, names: string[], archive: string, opId?: number): Promise<void> {
  const res = await commands.sftpCompress(sessionId, dir, names, archive, opId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Unpack a remote archive into the new folder `dest`; `sftp-op-done` when done. */
export async function sftpExtract(sessionId: number, archive: string, dest: string, opId?: number): Promise<void> {
  const res = await commands.sftpExtract(sessionId, archive, dest, opId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Create a folder on this computer. */
export async function localMkdir(path: string): Promise<void> {
  const res = await commands.localMkdir(path);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Create an empty file on this computer (never over one). */
export async function localCreateFile(path: string): Promise<void> {
  const res = await commands.localCreateFile(path);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Rename a file or folder on this computer (never over one). */
export async function localRename(from: string, to: string): Promise<void> {
  const res = await commands.localRename(from, to);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Move a file or folder on this computer to the system's trash. */
export async function localTrash(path: string): Promise<void> {
  const res = await commands.localTrash(path);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Request a remote file preview; the bytes arrive as `file-preview`. */
export async function sftpPreview(sessionId: number, path: string): Promise<void> {
  const res = await commands.sftpPreview(sessionId, path);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Read a remote file's full content for the editor (unlike `sftpPreview`, not
 *  truncated) — returns directly rather than riding an event. */
export async function sftpReadFile(sessionId: number, path: string): Promise<string> {
  const res = await commands.sftpReadFile(sessionId, path);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Overwrite a remote file's full content from the editor. */
export async function sftpWriteFile(sessionId: number, path: string, content: string): Promise<void> {
  const res = await commands.sftpWriteFile(sessionId, path, content);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** What a sudo prompt for `hostName` can use without asking: a password remembered
 *  for the host, or its 1Password reference. */
export async function sudoInfo(hostName: string): Promise<SudoInfoDto> {
  const res = await commands.sudoInfo(hostName);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Drop the sudo password remembered for `hostName`. */
export async function sudoForget(hostName: string): Promise<void> {
  const res = await commands.sudoForget(hostName);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Run `script` as root on `hostName` (`sh -c <script> sh <args…>` under sudo; values
 *  go in `args` as `"$1"`…, never into the script). `password` null means use the
 *  remembered one, the host's 1Password reference, or none (`sudo -n`). */
export async function sudoRun(
  hostName: string,
  script: string,
  args: string[],
  password: string | null,
  remember: boolean
): Promise<SudoResultDto> {
  const res = await commands.sudoRun(hostName, script, args, password, remember);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Run an SFTP action the server refused again as root, through sudo. `password` null
 *  means use the remembered one, the host's 1Password reference, or none (`sudo -n`). */
export async function sftpSudo(
  sessionId: number,
  hostName: string,
  op: SudoOpDto,
  password: string | null,
  remember: boolean
): Promise<SudoResultDto> {
  const res = await commands.sftpSudo(sessionId, hostName, op, password, remember);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Close an SFTP session and its connection. Idempotent for an already-closed id. */
export async function sftpClose(sessionId: number): Promise<void> {
  const res = await commands.sftpClose(sessionId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** List a local directory (returns directly — no event). */
export async function listLocalDir(path: string): Promise<FileEntryDto[]> {
  const res = await commands.listLocalDir(path);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Read up to 4 KiB of a local file as UTF-8 for preview. */
export async function previewLocalFile(path: string): Promise<string> {
  const res = await commands.previewLocalFile(path);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Read a local file's full content for the editor (unlike `previewLocalFile`, not
 *  truncated). */
export async function readLocalFile(path: string): Promise<string> {
  const res = await commands.readLocalFile(path);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Overwrite a local file's full content from the editor. */
export async function writeLocalFile(path: string, content: string): Promise<void> {
  const res = await commands.writeLocalFile(path, content);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Start auto SSH-key setup for a host; progress + the outcome arrive as `key-setup-*`
 *  events (tech-gui.md §4.2). `disablePasswordAuth` is the user's choice, made in the
 *  confirm dialog before this fires — false stops the automation right after key auth is
 *  verified and never touches sshd_config. Fire-and-forget — only an unknown host
 *  rejects here. */
export async function startKeySetup(hostName: string, disablePasswordAuth: boolean): Promise<void> {
  const res = await commands.startKeySetup(hostName, disablePasswordAuth);
  if (res.status === 'error') throw new Error(res.error.message);
}

export async function hostKeyTypes(): Promise<Record<string, string | null>> {
  const res = await commands.hostKeyTypes();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function keyUpgradeCheck(hostName: string): Promise<KeyUpgradeCheckDto> {
  const res = await commands.keyUpgradeCheck(hostName);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function startKeyUpgrade(hostName: string, removeOldKey: boolean): Promise<void> {
  const res = await commands.startKeyUpgrade(hostName, removeOldKey);
  if (res.status === 'error') throw new Error(res.error.message);
}

export async function zshProfileLoad(): Promise<ZshProfileDto> {
  const res = await commands.zshProfileLoad();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function zshProfileSave(profile: ZshProfileInputDto): Promise<void> {
  const res = await commands.zshProfileSave(profile);
  if (res.status === 'error') throw new Error(res.error.message);
}

export async function zshProfileOpenFolder(): Promise<void> {
  const res = await commands.zshProfileOpenFolder();
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Picks a .p10k.zsh and keeps it as a prompt preset; its name, or null if cancelled. */
export async function zshPromptAdd(): Promise<string | null> {
  const res = await commands.zshPromptAdd();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function zshPromptRemove(name: string): Promise<void> {
  const res = await commands.zshPromptRemove(name);
  if (res.status === 'error') throw new Error(res.error.message);
}

export async function cancelZshInstall(hostName: string): Promise<void> {
  const res = await commands.cancelZshInstall(hostName);
  if (res.status === 'error') throw new Error(res.error.message);
}

export async function startZshInstall(hostName: string, setDefaultShell: boolean): Promise<void> {
  const res = await commands.startZshInstall(hostName, setDefaultShell);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Force an immediate metric poll of every host (tech-gui.md §4.2). */
export async function refreshMetrics(): Promise<void> {
  const res = await commands.refreshMetrics();
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Let a host waiting on 1Password read its secrets now — brings up the 1Password
 *  prompt the dashboard otherwise never shows on its own. */
export async function unlockHost(hostName: string): Promise<void> {
  const res = await commands.unlockHost(hostName);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Check GitHub for a newer release; `null` means up to date (tech-gui.md §4.2). */
export async function checkUpdate(): Promise<UpdateInfoDto | null> {
  const res = await commands.checkUpdate();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Download the latest release for installing in place. Progress arrives as
 *  `update-download-progress`, completion as `update-downloaded`; only offered when the
 *  update's `canSelfUpdate` is true (rejects otherwise, and on any download failure). */
export async function installUpdate(): Promise<void> {
  const res = await commands.installUpdate();
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Quit and install the downloaded update; the app restarts on the new version. */
export async function restartToUpdate(): Promise<void> {
  const res = await commands.restartToUpdate();
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Read the update-checker preferences from the shared config (tech-gui.md §4.3). */
export async function loadUpdateConfig(): Promise<UpdateConfigDto> {
  const res = await commands.loadUpdateConfig();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Persist the update-checker preferences to the shared config (tech-gui.md §4.3). */
export async function saveUpdateConfig(config: UpdateConfigDto): Promise<void> {
  const res = await commands.saveUpdateConfig(config);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Read the reusable Snippet library. */
export async function listSnippets(): Promise<SnippetDto[]> {
  const res = await commands.listSnippets();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Upsert one Snippet by id and persist the whole library. */
export async function saveSnippet(snippet: SnippetDto): Promise<void> {
  const res = await commands.saveSnippet(snippet);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Delete the snippet named `id`. Rejects if any Automation still references it. */
export async function deleteSnippet(id: string): Promise<void> {
  const res = await commands.deleteSnippet(id);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Read the saved Automations. */
async function unwrap<T>(p: Promise<{ status: 'ok'; data: T } | { status: 'error'; error: { message: string } }>): Promise<T> {
  const res = await p;
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export const aiSettings = (): Promise<AiSettingsDto> => unwrap(commands.aiSettings());
export const aiSaveSettings = (input: AiSettingsInputDto): Promise<null> => unwrap(commands.aiSaveSettings(input));
export const aiTranscribe = (audio: Uint8Array, mimeType: string, language: string, context = '', keywords: string[] = []): Promise<string> =>
  unwrap(commands.aiTranscribe(audio, mimeType, language, context, keywords));
export const aiPolishDictation = (text: string, context: string, terms: string[] = []): Promise<string> =>
  unwrap(commands.aiPolishDictation(text, context, terms));
export const aiSetAutoApprove = (mode: AiAutoApproveDto): Promise<null> => unwrap(commands.aiSetAutoApprove(mode));
export const aiSetProvider = (provider: AiProviderDto): Promise<null> => unwrap(commands.aiSetProvider(provider));
export const aiTest = (provider?: AiProviderDto): Promise<string> => unwrap(commands.aiTest(provider));
export const aiChatgptLogin = (): Promise<AiChatgptAccountDto> => unwrap(commands.aiChatgptLogin());
export const aiChatgptCancelLogin = (): Promise<null> => unwrap(commands.aiChatgptCancelLogin());
export const aiChatgptLogout = (): Promise<null> => unwrap(commands.aiChatgptLogout());
export const aiCliStatus = (provider: AiCliProviderDto): Promise<AiCliStatusDto> => unwrap(commands.aiCliStatus(provider));
export const aiProblems = (hostKey?: string): Promise<AiProblemDto[]> => unwrap(commands.aiProblems(hostKey));
export const aiProblem = (id: string): Promise<AiProblemDetailDto> => unwrap(commands.aiProblem(id));
export const aiProblemCreate = (hostKey: string, shell: AiShellContextDto): Promise<AiProblemDto> =>
  unwrap(commands.aiProblemCreate(hostKey, shell));
export const aiProblemUpdate = (id: string, patch: { title?: string; status?: AiProblemStatusDto }): Promise<null> =>
  unwrap(commands.aiProblemUpdate(id, patch));
export const aiProblemDelete = (id: string): Promise<null> => unwrap(commands.aiProblemDelete(id));
export const aiSend = (id: string, input: { text: string; context?: string; sessionKey?: string }): Promise<null> =>
  unwrap(commands.aiSend(id, input));
export const aiReport = (id: string, commandId: string, report: AiCommandReportDto): Promise<null> =>
  unwrap(commands.aiReport(id, commandId, report));
export const aiContinue = (id: string): Promise<null> => unwrap(commands.aiContinue(id));
export const aiCancel = (id: string): Promise<null> => unwrap(commands.aiCancel(id));
export const githubSettings = (): Promise<GitHubSettingsDto> => unwrap(commands.githubSettings());
export const githubSaveSettings = (input: GitHubSettingsInputDto): Promise<null> => unwrap(commands.githubSaveSettings(input));
export const githubTest = (repo?: string): Promise<GitHubTestDto> => unwrap(commands.githubTest(repo));
export const githubRepositories = (): Promise<string[]> => unwrap(commands.githubRepositories());
export const githubWorkflows = (repo: string): Promise<GitHubWorkflowDto[]> => unwrap(commands.githubWorkflows(repo));
export const githubBranches = (repo: string): Promise<string[]> => unwrap(commands.githubBranches(repo));
export const githubWorkflowInputs = (repo: string, workflow: string, ref?: string): Promise<GitHubWorkflowInputDto[]> =>
  unwrap(commands.githubWorkflowInputs(repo, workflow, ref));

/** The WSL distributions on this machine; [] off Windows or without WSL. */
export async function wslDistros(): Promise<string[]> {
  const res = await commands.wslDistros();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function listAutomations(): Promise<AutomationDto[]> {
  const res = await commands.listAutomations();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Save one Automation and persist. `previousName` is the name it was opened under (a rename
 *  replaces that one and repoints its callers), or `null` for a new one. Rejects with the validation problem(s) if the
 *  graph is structurally invalid (unknown snippet, a cycle, a template reference
 *  that isn't a direct dependency, …). */
export async function saveAutomation(automation: AutomationDto, previousName: string | null): Promise<void> {
  const res = await commands.saveAutomation(automation, previousName);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Delete the automation named `name`. */
export async function deleteAutomation(name: string): Promise<void> {
  const res = await commands.deleteAutomation(name);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Run an Automation; progress and the outcome arrive as `automation-*` events.
 *  `paramValues` is whatever the "run this automation" prompt collected — a value for every
 *  `AutomationParam` the automation declares, keyed by name (empty object for an automation with none).
 *  Fire-and-forget — only an unknown/already-running automation rejects here; a missing
 *  param value surfaces as `automation-failed`, not a rejection. */
export async function runAutomation(name: string, paramValues: Record<string, string>): Promise<void> {
  const res = await commands.runAutomation(name, paramValues);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Stops `name`'s running run: the step running now is stopped and fails as
 *  "canceled", the rest are skipped, and `automation-completed` follows as usual. */
export async function cancelAutomation(name: string): Promise<void> {
  const res = await commands.cancelAutomation(name);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Prompts a native save dialog and writes the snippet to a portable JSON file, for
 *  sharing it with someone else or another machine. Resolves the chosen path, or `null`
 *  if the dialog was canceled. */
export async function exportSnippet(id: string): Promise<string | null> {
  const res = await commands.exportSnippet(id);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Same as `exportSnippet`, but for an Automation — the file also bundles every Snippet
 *  the automation's nodes reference, so it's self-contained on a machine that's never seen
 *  them. */
export async function exportAutomation(name: string): Promise<string | null> {
  const res = await commands.exportAutomation(name);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Every automation and the whole snippet library in one file (a save dialog) — to move
 *  a whole setup to another machine or person. Resolves the chosen path, or `null` if
 *  the dialog was canceled. */
export async function exportAllAutomations(): Promise<string | null> {
  const res = await commands.exportAllAutomations();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Prompts a native open dialog for an exported `.json` file and merges it into the
 *  local library (a fresh id for every imported Snippet; an imported Automation is renamed
 *  on a name collision rather than overwriting the existing one). Resolves what was
 *  added, or `null` if the dialog was canceled. */
export async function importBundle(): Promise<ImportResultDto | null> {
  const res = await commands.importBundle();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Saves the named hosts — and the jump hosts they go through — to a file the user
 *  picks, without passwords or key paths (1Password references stay). `label` names
 *  the file by default. Resolves the chosen path, or `null` if the dialog was canceled. */
export async function exportSshHosts(names: string[], label?: string): Promise<string | null> {
  const res = await commands.exportSshHosts(names, label);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Same as `exportSshHosts`, for RDP profiles (by id), with the SSH hosts they tunnel
 *  through. */
export async function exportRdpProfiles(ids: string[], label?: string): Promise<string | null> {
  const res = await commands.exportRdpProfiles(ids, label);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Asks for an SSH hosts file and reads it, nothing written yet: what it holds, and
 *  which names are taken here. `null` if the dialog was canceled. */
export async function previewSshHostsImport(): Promise<ConnectionImportPreviewDto | null> {
  const res = await commands.previewSshHostsImport();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Same as `previewSshHostsImport`, for an RDP profiles file. */
export async function previewRdpProfilesImport(): Promise<ConnectionImportPreviewDto | null> {
  const res = await commands.previewRdpProfilesImport();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Imports a previewed file with the user's overwrite/rename choices. */
export async function applyConnectionImport(
  token: string,
  decisions: ConnectionImportDecisionsDto
): Promise<ConnectionImportResultDto> {
  const res = await commands.applyConnectionImport(token, decisions);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Drops a previewed file the user decided not to import. */
export async function discardConnectionImport(token: string): Promise<void> {
  await commands.discardConnectionImport(token);
}

/** Read the saved RDP/VNC connection profiles. */
export async function listRemoteDesktopConnections(): Promise<RemoteDesktopConnectionDto[]> {
  const res = await commands.listRemoteDesktopConnections();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Upsert one connection by id and persist the whole list. */
export async function saveRemoteDesktopConnection(input: RemoteDesktopConnectionInputDto): Promise<void> {
  const res = await commands.saveRemoteDesktopConnection(input);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Delete the connection with this id. */
export async function deleteRemoteDesktopConnection(id: string): Promise<void> {
  const res = await commands.deleteRemoteDesktopConnection(id);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Launches the connection's native RDP client (mstsc/xfreerdp/the OS's registered
 *  .rdp handler) as its own external window. Resolves once it is running — with a
 *  notice to show, if there is one — and throws if it couldn't be started. */
export async function rdpLaunch(connectionId: string): Promise<RdpLaunchResultDto> {
  const res = await commands.rdpLaunch(connectionId);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Registers an embedded RDP session with the local gateway and returns what the
 *  in-app client connects with. */
export async function rdpEmbeddedOpen(
  connectionId: string,
  credentials?: RdpCredentialsDto,
  progressKey?: string
): Promise<RdpEmbeddedOpenDto> {
  const res = await commands.rdpEmbeddedOpen(connectionId, credentials, progressKey);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function rdpEmbeddedStatus(token: string): Promise<RdpEmbeddedStatusDto> {
  const res = await commands.rdpEmbeddedStatus(token);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function rdpEmbeddedClose(token: string): Promise<void> {
  const res = await commands.rdpEmbeddedClose(token);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Registers an embedded VNC session with the local gateway and returns what noVNC
 *  connects with. */
export async function vncEmbeddedOpen(connectionId: string, progressKey?: string): Promise<VncEmbeddedSessionDto> {
  const res = await commands.vncEmbeddedOpen(connectionId, progressKey);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function vncEmbeddedStatus(token: string): Promise<VncEmbeddedStatusDto> {
  const res = await commands.vncEmbeddedStatus(token);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function vncEmbeddedClose(token: string): Promise<void> {
  const res = await commands.vncEmbeddedClose(token);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Opens the connection in the OS's VNC viewer (a `vnc://` address). */
export async function vncLaunch(connectionId: string): Promise<VncLaunchResultDto> {
  const res = await commands.vncLaunch(connectionId);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Asks where to save files copied on a remote desktop; null if cancelled. */
export async function rdpPickSaveFolder(): Promise<string | null> {
  const res = await commands.rdpPickSaveFolder();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Saves one file received from a remote desktop into a folder picked with
 *  `rdpPickSaveFolder`; returns where it went (never over an existing file). */
export async function rdpSaveFile(folder: string, relativePath: string | undefined, name: string, bytes: Uint8Array): Promise<string> {
  const res = await commands.rdpSaveFile(folder, relativePath, name, bytes);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function rdpShowSaved(path: string): Promise<void> {
  const res = await commands.rdpShowSaved(path);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Whether the 1Password CLI is installed, and how to install it if not. */
export async function onePasswordStatus(): Promise<OnePasswordStatusDto> {
  const res = await commands.onePasswordStatus();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Forgets the remembered certificate of a connection's server (trust on first use). */
export async function rdpForgetCertificate(connectionId: string): Promise<void> {
  const res = await commands.rdpForgetCertificate(connectionId);
  if (res.status === 'error') throw new Error(res.error.message);
}
