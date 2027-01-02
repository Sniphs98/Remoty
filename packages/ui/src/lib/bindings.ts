import type { RemotyBridge } from './electron';

// Hand-written replacement for the tauri-specta-generated bindings.ts. Keeps
// the exact same exported shape (command signatures, `Result<T, E>` wrapper,
// per-event `.listen()`/`.once()`, and DTO types) so `ipc/commands.ts`,
// `ipc/subscribe.ts`, `ipc/router.ts`, and every store/screen that imports
// from here needs no changes beyond the IPC transport swapped in below.

/** user-defined commands **/

export const commands = {
  async listHosts(): Promise<Result<HostDto[], CommandError>> {
    return call('list_hosts');
  },
  async reloadHosts(): Promise<Result<null, CommandError>> {
    return call('reload_hosts');
  },
  async saveHost(input: HostInputDto): Promise<Result<null, CommandError>> {
    return call('save_host', input);
  },
  async deleteHost(name: string): Promise<Result<null, CommandError>> {
    return call('delete_host', name);
  },
  async terminalOpen(
    hostName: string,
    cols: number,
    rows: number,
    onOutput: Channel<TerminalBytes>,
    progressKey?: string,
    oneTimePassword?: string
  ): Promise<Result<number, CommandError>> {
    try {
      const sessionId = (await invoke('terminal_open', hostName, cols, rows, progressKey, oneTimePassword)) as number;
      onOutput.attach(`terminal-output-${sessionId}`);
      return { status: 'ok', data: sessionId };
    } catch (e) {
      if (e instanceof Error) throw e;
      return { status: 'error', error: e as CommandError };
    }
  },
  /** The shells a local terminal tab can open on this machine. */
  async terminalProfiles(): Promise<Result<TerminalProfileDto[], CommandError>> {
    return call('terminal_profiles');
  },
  /** Opens a local terminal (profile `profileId`); output streams like an SSH tab's. */
  async terminalOpenLocal(
    profileId: string,
    cols: number,
    rows: number,
    onOutput: Channel<TerminalBytes>
  ): Promise<Result<number, CommandError>> {
    const res = await call<number>('terminal_open_local', profileId, cols, rows);
    if (res.status === 'ok') onOutput.attach(`terminal-output-${res.data}`);
    return res;
  },
  async terminalWrite(sessionId: number, data: Uint8Array): Promise<Result<null, CommandError>> {
    return call('terminal_write', sessionId, data);
  },
  async terminalResize(sessionId: number, cols: number, rows: number): Promise<Result<null, CommandError>> {
    return call('terminal_resize', sessionId, cols, rows);
  },
  /** The key exchange an SSH tab's connection negotiated (null: no such SSH session). */
  async terminalSecurity(sessionId: number): Promise<Result<ConnectionSecurityDto | null, CommandError>> {
    return call('terminal_security', sessionId);
  },
  async terminalClose(sessionId: number): Promise<Result<null, CommandError>> {
    return call('terminal_close', sessionId);
  },
  async sftpOpen(hostName: string): Promise<Result<number, CommandError>> {
    return call('sftp_open', hostName);
  },
  async sftpDefaultPath(hostName: string): Promise<Result<string | null, CommandError>> {
    return call('sftp_default_path', hostName);
  },
  async sftpList(sessionId: number, path: string): Promise<Result<null, CommandError>> {
    return call('sftp_list', sessionId, path);
  },
  async sftpListEntries(sessionId: number, path: string): Promise<Result<FileEntryDto[], CommandError>> {
    return call('sftp_list_entries', sessionId, path);
  },
  async sftpUpload(sessionId: number, local: string, remote: string, opId?: number): Promise<Result<null, CommandError>> {
    return call('sftp_upload', sessionId, local, remote, opId);
  },
  async sftpDownload(sessionId: number, local: string, remote: string, opId?: number): Promise<Result<null, CommandError>> {
    return call('sftp_download', sessionId, local, remote, opId);
  },
  async sftpDownloadDir(sessionId: number, local: string, remote: string, opId?: number): Promise<Result<null, CommandError>> {
    return call('sftp_download_dir', sessionId, local, remote, opId);
  },
  async sftpMkdir(sessionId: number, path: string, opId?: number): Promise<Result<null, CommandError>> {
    return call('sftp_mkdir', sessionId, path, opId);
  },
  async sftpRename(sessionId: number, from: string, to: string, opId?: number): Promise<Result<null, CommandError>> {
    return call('sftp_rename', sessionId, from, to, opId);
  },
  async sftpCopy(sessionId: number, from: string, to: string, opId?: number): Promise<Result<null, CommandError>> {
    return call('sftp_copy', sessionId, from, to, opId);
  },
  async sftpDelete(sessionId: number, path: string, opId?: number): Promise<Result<null, CommandError>> {
    return call('sftp_delete', sessionId, path, opId);
  },
  async sftpCancel(sessionId: number, opIds: number[]): Promise<Result<null, CommandError>> {
    return call('sftp_cancel', sessionId, opIds);
  },
  async sftpCreateFile(sessionId: number, path: string, opId?: number): Promise<Result<null, CommandError>> {
    return call('sftp_create_file', sessionId, path, opId);
  },
  async sftpChmod(sessionId: number, path: string, mode: number, opId?: number): Promise<Result<null, CommandError>> {
    return call('sftp_chmod', sessionId, path, mode, opId);
  },
  async sftpCompress(sessionId: number, dir: string, names: string[], archive: string, opId?: number): Promise<Result<null, CommandError>> {
    return call('sftp_compress', sessionId, dir, names, archive, opId);
  },
  async sftpExtract(sessionId: number, archive: string, dest: string, opId?: number): Promise<Result<null, CommandError>> {
    return call('sftp_extract', sessionId, archive, dest, opId);
  },
  async localMkdir(path: string): Promise<Result<null, CommandError>> {
    return call('local_mkdir', path);
  },
  async localCreateFile(path: string): Promise<Result<null, CommandError>> {
    return call('local_create_file', path);
  },
  async localRename(from: string, to: string): Promise<Result<null, CommandError>> {
    return call('local_rename', from, to);
  },
  async localTrash(path: string): Promise<Result<null, CommandError>> {
    return call('local_trash', path);
  },
  async sftpPreview(sessionId: number, path: string): Promise<Result<null, CommandError>> {
    return call('sftp_preview', sessionId, path);
  },
  async sftpReadFile(sessionId: number, path: string): Promise<Result<string, CommandError>> {
    return call('sftp_read_file', sessionId, path);
  },
  async sftpWriteFile(sessionId: number, path: string, content: string): Promise<Result<null, CommandError>> {
    return call('sftp_write_file', sessionId, path, content);
  },
  async sudoInfo(hostName: string): Promise<Result<SudoInfoDto, CommandError>> {
    return call('sudo_info', hostName);
  },
  async sudoForget(hostName: string): Promise<Result<null, CommandError>> {
    return call('sudo_forget', hostName);
  },
  async sudoRun(
    hostName: string,
    script: string,
    args: string[],
    password: string | null,
    remember: boolean
  ): Promise<Result<SudoResultDto, CommandError>> {
    return call('sudo_run', hostName, script, args, password, remember);
  },
  async sftpSudo(
    sessionId: number,
    hostName: string,
    op: SudoOpDto,
    password: string | null,
    remember: boolean
  ): Promise<Result<SudoResultDto, CommandError>> {
    return call('sftp_sudo', sessionId, hostName, op, password, remember);
  },
  async sftpClose(sessionId: number): Promise<Result<null, CommandError>> {
    return call('sftp_close', sessionId);
  },
  async listLocalDir(path: string): Promise<Result<FileEntryDto[], CommandError>> {
    return call('list_local_dir', path);
  },
  async previewLocalFile(path: string): Promise<Result<string, CommandError>> {
    return call('preview_local_file', path);
  },
  async readLocalFile(path: string): Promise<Result<string, CommandError>> {
    return call('read_local_file', path);
  },
  async writeLocalFile(path: string, content: string): Promise<Result<null, CommandError>> {
    return call('write_local_file', path, content);
  },
  async startKeySetup(hostName: string, disablePasswordAuth: boolean): Promise<Result<null, CommandError>> {
    return call('start_key_setup', hostName, disablePasswordAuth);
  },
  /** The type of each host's key file, by host name (hosts with a key file only). */
  async hostKeyTypes(): Promise<Result<Record<string, string | null>, CommandError>> {
    return call('host_key_types');
  },
  /** Whether a host's server takes a post-quantum key (signs in to find out). */
  async keyUpgradeCheck(hostName: string): Promise<Result<KeyUpgradeCheckDto, CommandError>> {
    return call('key_upgrade_check', hostName);
  },
  /** Replace a host's key with an ML-DSA-44 + Ed25519 one; reports via `key-setup-*` events. */
  async startKeyUpgrade(hostName: string, removeOldKey: boolean): Promise<Result<null, CommandError>> {
    return call('start_key_upgrade', hostName, removeOldKey);
  },
  async zshProfileLoad(): Promise<Result<ZshProfileDto, CommandError>> {
    return call('zsh_profile_load');
  },
  async zshProfileSave(profile: ZshProfileInputDto): Promise<Result<null, CommandError>> {
    return call('zsh_profile_save', profile);
  },
  async zshProfileOpenFolder(): Promise<Result<null, CommandError>> {
    return call('zsh_profile_open_folder');
  },
  async zshPromptAdd(): Promise<Result<string | null, CommandError>> {
    return call('zsh_prompt_add');
  },
  async zshPromptRemove(name: string): Promise<Result<null, CommandError>> {
    return call('zsh_prompt_remove', name);
  },
  async cancelZshInstall(hostName: string): Promise<Result<null, CommandError>> {
    return call('cancel_zsh_install', hostName);
  },
  async startZshInstall(hostName: string, setDefaultShell: boolean): Promise<Result<null, CommandError>> {
    return call('start_zsh_install', hostName, setDefaultShell);
  },
  async refreshMetrics(): Promise<Result<null, CommandError>> {
    return call('refresh_metrics');
  },
  async unlockHost(hostName: string): Promise<Result<null, CommandError>> {
    return call('unlock_host', hostName);
  },
  async checkUpdate(): Promise<Result<UpdateInfoDto | null, CommandError>> {
    return call('check_update');
  },
  async installUpdate(): Promise<Result<null, CommandError>> {
    return call('install_update');
  },
  async restartToUpdate(): Promise<Result<null, CommandError>> {
    return call('restart_to_update');
  },
  async loadUpdateConfig(): Promise<Result<UpdateConfigDto, CommandError>> {
    return call('load_update_config');
  },
  async saveUpdateConfig(config: UpdateConfigDto): Promise<Result<null, CommandError>> {
    return call('save_update_config', config);
  },
  async listSnippets(): Promise<Result<SnippetDto[], CommandError>> {
    return call('list_snippets');
  },
  async saveSnippet(snippet: SnippetDto): Promise<Result<null, CommandError>> {
    return call('save_snippet', snippet);
  },
  async deleteSnippet(id: string): Promise<Result<null, CommandError>> {
    return call('delete_snippet', id);
  },
  async githubSettings(): Promise<Result<GitHubSettingsDto, CommandError>> {
    return call('github_settings');
  },
  async githubSaveSettings(input: GitHubSettingsInputDto): Promise<Result<null, CommandError>> {
    return call('github_save_settings', input);
  },
  async githubTest(repo?: string): Promise<Result<GitHubTestDto, CommandError>> {
    return call('github_test', repo);
  },
  async githubRepositories(): Promise<Result<string[], CommandError>> {
    return call('github_repositories');
  },
  async githubWorkflows(repo: string): Promise<Result<GitHubWorkflowDto[], CommandError>> {
    return call('github_workflows', repo);
  },
  async githubBranches(repo: string): Promise<Result<string[], CommandError>> {
    return call('github_branches', repo);
  },
  async githubWorkflowInputs(repo: string, workflow: string, ref?: string): Promise<Result<GitHubWorkflowInputDto[], CommandError>> {
    return call('github_workflow_inputs', repo, workflow, ref);
  },
  async aiSettings(): Promise<Result<AiSettingsDto, CommandError>> {
    return call('ai_settings');
  },
  async aiSaveSettings(input: AiSettingsInputDto): Promise<Result<null, CommandError>> {
    return call('ai_save_settings', input);
  },
  /** Dictation through OpenAI's speech-to-text: the recording, its type, and the
   *  spoken language ('' lets OpenAI detect it); resolves to the text. */
  async aiTranscribe(audio: Uint8Array, mimeType: string, language: string, context = '', keywords: string[] = []): Promise<Result<string, CommandError>> {
    return call('ai_transcribe', audio, mimeType, language, context, keywords);
  },
  /** Dictation clean-up: the chat's AI corrects the recognized text, with `context`
   *  (what the chat is about); resolves to the corrected text. */
  async aiPolishDictation(text: string, context: string, terms: string[] = []): Promise<Result<string, CommandError>> {
    return call('ai_polish_dictation', text, context, terms);
  },
  /** The AI panel's switch: which proposed commands run without a click. */
  async aiSetAutoApprove(mode: AiAutoApproveDto): Promise<Result<null, CommandError>> {
    return call('ai_set_auto_approve', mode);
  },
  /** The AI panel's model chip: which provider answers from the next message on. */
  async aiSetProvider(provider: AiProviderDto): Promise<Result<null, CommandError>> {
    return call('ai_set_provider', provider);
  },
  /** Checks the provider's key and model (a CLI: that it is signed in); resolves to the
   *  model's name. */
  async aiTest(provider?: AiProviderDto): Promise<Result<string, CommandError>> {
    return call('ai_test', provider);
  },
  /** Signs in to ChatGPT in the browser (experimental); resolves once it comes back. */
  async aiChatgptLogin(): Promise<Result<AiChatgptAccountDto, CommandError>> {
    return call('ai_chatgpt_login');
  },
  async aiChatgptCancelLogin(): Promise<Result<null, CommandError>> {
    return call('ai_chatgpt_cancel_login');
  },
  async aiChatgptLogout(): Promise<Result<null, CommandError>> {
    return call('ai_chatgpt_logout');
  },
  /** Whether Claude Code or the Codex CLI is installed and signed in. */
  async aiCliStatus(provider: AiCliProviderDto): Promise<Result<AiCliStatusDto, CommandError>> {
    return call('ai_cli_status', provider);
  },
  /** The problems kept for a host (all hosts when omitted), most recent first. */
  async aiProblems(hostKey?: string): Promise<Result<AiProblemDto[], CommandError>> {
    return call('ai_problems', hostKey);
  },
  async aiProblem(id: string): Promise<Result<AiProblemDetailDto, CommandError>> {
    return call('ai_problem', id);
  },
  async aiProblemCreate(hostKey: string, shell: AiShellContextDto): Promise<Result<AiProblemDto, CommandError>> {
    return call('ai_problem_create', hostKey, shell);
  },
  async aiProblemUpdate(id: string, patch: { title?: string; status?: AiProblemStatusDto }): Promise<Result<null, CommandError>> {
    return call('ai_problem_update', id, patch);
  },
  async aiProblemDelete(id: string): Promise<Result<null, CommandError>> {
    return call('ai_problem_delete', id);
  },
  /** Stores the message and starts the answer, which streams as `ai-event`s. */
  async aiSend(id: string, input: { text: string; context?: string; sessionKey?: string }): Promise<Result<null, CommandError>> {
    return call('ai_send', id, input);
  },
  /** The user ran (with its captured output) or skipped a proposed command. */
  async aiReport(id: string, commandId: string, report: AiCommandReportDto): Promise<Result<null, CommandError>> {
    return call('ai_report', id, commandId, report);
  },
  async aiContinue(id: string): Promise<Result<null, CommandError>> {
    return call('ai_continue', id);
  },
  async aiCancel(id: string): Promise<Result<null, CommandError>> {
    return call('ai_cancel', id);
  },
  async wslDistros(): Promise<Result<string[], CommandError>> {
    return call('wsl_distros');
  },
  async listAutomations(): Promise<Result<AutomationDto[], CommandError>> {
    return call('list_automations');
  },
  /** `previousName`: the name it was opened under, or `null` for a new automation. */
  async saveAutomation(automation: AutomationDto, previousName: string | null): Promise<Result<null, CommandError>> {
    return call('save_automation', automation, previousName);
  },
  async deleteAutomation(name: string): Promise<Result<null, CommandError>> {
    return call('delete_automation', name);
  },
  async runAutomation(name: string, paramValues: Record<string, string>): Promise<Result<null, CommandError>> {
    return call('run_automation', name, paramValues);
  },
  async cancelAutomation(name: string): Promise<Result<null, CommandError>> {
    return call('cancel_automation', name);
  },
  async exportSnippet(id: string): Promise<Result<string | null, CommandError>> {
    return call('export_snippet', id);
  },
  async exportAutomation(name: string): Promise<Result<string | null, CommandError>> {
    return call('export_automation', name);
  },
  async exportAllAutomations(): Promise<Result<string | null, CommandError>> {
    return call('export_all_automations');
  },
  async importBundle(): Promise<Result<ImportResultDto | null, CommandError>> {
    return call('import_bundle');
  },
  async exportSshHosts(names: string[], label?: string): Promise<Result<string | null, CommandError>> {
    return call('export_ssh_hosts', names, label);
  },
  async exportRdpProfiles(ids: string[], label?: string): Promise<Result<string | null, CommandError>> {
    return call('export_rdp_profiles', ids, label);
  },
  async previewSshHostsImport(): Promise<Result<ConnectionImportPreviewDto | null, CommandError>> {
    return call('preview_ssh_hosts_import');
  },
  async previewRdpProfilesImport(): Promise<Result<ConnectionImportPreviewDto | null, CommandError>> {
    return call('preview_rdp_profiles_import');
  },
  async applyConnectionImport(
    token: string,
    decisions: ConnectionImportDecisionsDto
  ): Promise<Result<ConnectionImportResultDto, CommandError>> {
    return call('apply_connection_import', token, decisions);
  },
  async discardConnectionImport(token: string): Promise<Result<null, CommandError>> {
    return call('discard_connection_import', token);
  },
  async listRemoteDesktopConnections(): Promise<Result<RemoteDesktopConnectionDto[], CommandError>> {
    return call('list_remote_desktop_connections');
  },
  async saveRemoteDesktopConnection(input: RemoteDesktopConnectionInputDto): Promise<Result<null, CommandError>> {
    return call('save_remote_desktop_connection', input);
  },
  async deleteRemoteDesktopConnection(id: string): Promise<Result<null, CommandError>> {
    return call('delete_remote_desktop_connection', id);
  },
  async rdpLaunch(connectionId: string): Promise<Result<RdpLaunchResultDto, CommandError>> {
    return call('rdp_launch', connectionId);
  },
  async rdpEmbeddedOpen(
    connectionId: string,
    credentials?: RdpCredentialsDto,
    progressKey?: string
  ): Promise<Result<RdpEmbeddedOpenDto, CommandError>> {
    return call('rdp_embedded_open', connectionId, credentials, progressKey);
  },
  async rdpEmbeddedStatus(token: string): Promise<Result<RdpEmbeddedStatusDto, CommandError>> {
    return call('rdp_embedded_status', token);
  },
  async rdpEmbeddedClose(token: string): Promise<Result<null, CommandError>> {
    return call('rdp_embedded_close', token);
  },
  async vncEmbeddedOpen(connectionId: string, progressKey?: string): Promise<Result<VncEmbeddedSessionDto, CommandError>> {
    return call('vnc_embedded_open', connectionId, progressKey);
  },
  async vncEmbeddedStatus(token: string): Promise<Result<VncEmbeddedStatusDto, CommandError>> {
    return call('vnc_embedded_status', token);
  },
  async vncEmbeddedClose(token: string): Promise<Result<null, CommandError>> {
    return call('vnc_embedded_close', token);
  },
  async vncLaunch(connectionId: string): Promise<Result<VncLaunchResultDto, CommandError>> {
    return call('vnc_launch', connectionId);
  },
  async onePasswordStatus(): Promise<Result<OnePasswordStatusDto, CommandError>> {
    return call('onepassword_status');
  },
  /** Opens the Settings window, or brings it to the front. */
  async openSettingsWindow(): Promise<Result<null, CommandError>> {
    return call('open_settings_window');
  },
  async rdpForgetCertificate(connectionId: string): Promise<Result<null, CommandError>> {
    return call('rdp_forget_certificate', connectionId);
  },
  async rdpPickSaveFolder(): Promise<Result<string | null, CommandError>> {
    return call('rdp_pick_save_folder');
  },
  async rdpSaveFile(
    folder: string,
    relativePath: string | undefined,
    name: string,
    bytes: Uint8Array
  ): Promise<Result<string, CommandError>> {
    return call('rdp_save_file', folder, relativePath, name, bytes);
  },
  async rdpShowSaved(path: string): Promise<Result<null, CommandError>> {
    return call('rdp_show_saved', path);
  }
};

/** user-defined events **/

const EVENT_CHANNELS = {
  aiEvent: 'ai-event',
  automationStarted: 'automation-started',
  automationNodeStarted: 'automation-node-started',
  automationNodeProgress: 'automation-node-progress',
  automationNodeResult: 'automation-node-result',
  automationCompleted: 'automation-completed',
  automationFailed: 'automation-failed',
  error: 'error',
  filePreview: 'file-preview',
  hostStatusChanged: 'host-status-changed',
  hostsLoaded: 'hosts-loaded',
  keySetupComplete: 'key-setup-complete',
  keySetupFailed: 'key-setup-failed',
  keySetupProgress: 'key-setup-progress',
  keySetupRollback: 'key-setup-rollback',
  metricsUpdated: 'metrics-updated',
  sshConnectProgress: 'ssh-connect-progress',
  rdpConnectProgress: 'rdp-connect-progress',
  servicesDetected: 'services-detected',
  servicesFailed: 'services-failed',
  sftpConnected: 'sftp-connected',
  sftpDirListed: 'sftp-dir-listed',
  sftpDisconnected: 'sftp-disconnected',
  sftpOpDone: 'sftp-op-done',
  terminalExited: 'terminal-exited',
  transferProgress: 'transfer-progress',
  updateAvailable: 'update-available',
  updateDownloadProgress: 'update-download-progress',
  updateDownloaded: 'update-downloaded',
  zshInstallComplete: 'zsh-install-complete',
  zshInstallFailed: 'zsh-install-failed',
  zshInstallProgress: 'zsh-install-progress'
} as const;

type EventMap = {
  automationStarted: AutomationStarted;
  aiEvent: AiEvent;
  automationNodeStarted: AutomationNodeStarted;
  automationNodeProgress: AutomationNodeProgress;
  automationNodeResult: AutomationNodeResult;
  automationCompleted: AutomationCompleted;
  automationFailed: AutomationFailed;
  error: Error;
  filePreview: FilePreview;
  hostStatusChanged: HostStatusChanged;
  hostsLoaded: HostsLoaded;
  keySetupComplete: KeySetupComplete;
  keySetupFailed: KeySetupFailed;
  keySetupProgress: KeySetupProgress;
  keySetupRollback: KeySetupRollback;
  metricsUpdated: MetricsUpdated;
  sshConnectProgress: SshConnectProgress;
  rdpConnectProgress: RdpConnectProgress;
  servicesDetected: ServicesDetected;
  servicesFailed: ServicesFailed;
  sftpConnected: SftpConnected;
  sftpDirListed: SftpDirListed;
  sftpDisconnected: SftpDisconnected;
  sftpOpDone: SftpOpDone;
  terminalExited: TerminalExited;
  transferProgress: TransferProgress;
  updateAvailable: UpdateAvailable;
  updateDownloadProgress: UpdateDownloadProgress;
  updateDownloaded: UpdateDownloaded;
  zshInstallComplete: ZshInstallComplete;
  zshInstallFailed: ZshInstallFailed;
  zshInstallProgress: ZshInstallProgress;
};

type EventCallback<T> = (event: { payload: T }) => void;
type UnlistenFn = () => void;

interface EventObj<T> {
  listen: (cb: EventCallback<T>) => Promise<UnlistenFn>;
  once: (cb: EventCallback<T>) => Promise<UnlistenFn>;
}

function makeEvents<T extends Record<string, unknown>>(channels: Record<keyof T, string>): {
  [K in keyof T]: EventObj<T[K]>;
} {
  return new Proxy({} as { [K in keyof T]: EventObj<T[K]> }, {
    get: (_target, prop: string) => {
      const channel = channels[prop as keyof T];
      return {
        listen: async (cb: EventCallback<unknown>): Promise<UnlistenFn> => bridge().on(channel, (payload) => cb({ payload })),
        once: async (cb: EventCallback<unknown>): Promise<UnlistenFn> => {
          const off = bridge().on(channel, (payload) => {
            off();
            cb({ payload });
          });
          return off;
        }
      };
    }
  });
}

export const events = makeEvents<EventMap>(EVENT_CHANNELS);

/** user-defined types **/
/** A reusable, named shell-command building block for Snippets — local (on the
 *  Remoty host machine) or against one specific remote host. */
export type SnippetDto = {
  id: string;
  name: string;
  command: string;
  timeoutSecs: number;
  /** Where the Snippets screen lists it; `'SFTP menu'` also puts it in the SFTP
   *  browser's right-click menu. Absent: uncategorized. */
  category?: string;
  /** In the SFTP menu category: the submenu it's under there. */
  submenu?: string;
};
/** Every node in a completed automation run has settled (success, failed, or skipped). */
export type AutomationCompleted = { automationName: string; results: NodeResultDto[] };
/** An engine-level failure (e.g. the automation no longer exists) — not a node failing,
 *  which instead shows up as a `'failed'` result inside `AutomationCompleted`. */
export type AutomationFailed = { automationName: string; error: string };
/** An automation run started. */
export type AutomationStarted = { automationName: string };
/** Where a node's snippet runs: on this machine, or on the host the automation's
 *  `'host'` param resolves at run time. */
/** Where a node runs: this machine, a WSL distribution on it, or the automation's host. */
export type NodeTargetDto = 'local' | 'wsl' | 'remote';
/** One node's result within a running automation. */
export type AutomationNodeResult = NodeResultDto & { automationName: string };
/** A node started executing. */
export type AutomationNodeStarted = { automationName: string; nodeId: string; label: string };
/** A line of news from a long-running node — a GitHub run's progress or its link. */
/** A step of connecting an embedded RDP session, as the main process reaches it. */
export type RdpConnectStageDto = 'onePassword' | 'tunnel' | 'reach' | 'secure' | 'signin';
/** `rdp-connect-progress`: the step a tab's connection has reached (`key` names the tab). */
export type RdpConnectProgress = { key: string; stage: RdpConnectStageDto };
/** A step of opening an SSH connection, as the main process reaches it. */
export type SshConnectStageDto = 'onePassword' | 'jump' | 'reach' | 'hostKey' | 'signIn' | 'shell';
/** `ssh-connect-progress`: the step a terminal tab's connection has reached (`key` names the tab). */
export type SshConnectProgress = { key: string; stage: SshConnectStageDto; host?: string };
export type AutomationNodeProgress = { automationName: string; nodeId: string; message: string };
export type CommandError = { message: string };
/** Whether the 1Password CLI is installed, and how to get it. */
export type OnePasswordStatusDto = { installed: boolean; version?: string | null; command?: string | null; docsUrl: string };
/** Live connection state for a host. Internally tagged so the frontend
 *  consumes a discriminated union keyed on `kind`. */
export type ConnectionStatusDto =
  | { kind: 'unknown' }
  | { kind: 'connecting' }
  | { kind: 'connected' }
  | { kind: 'failed'; message: string }
  /** Waiting for 1Password — the dashboard never prompts on its own; `unlockHost` asks. */
  | { kind: 'locked'; message: string };
/** A background error surfaced to the user. */
export type Error = { message: string };
/** A file or directory in an SFTP panel listing. */
/** `mtime`: ms since the epoch; `mode`: permission bits; `owner`: user name (remote only). */
export type FileEntryDto = { name: string; path: string; size: number; isDir: boolean; mtime?: number; mode?: number; owner?: string };
/** Preview bytes for a remote file. Stamped with `sessionId`. */
export type FilePreview = { sessionId: number; path: string; content: string };
/** A graph of Snippets wired together with dependency edges, plus the parameters
 *  (at most one `'host'`-kind) it asks for right before it runs. */
export type AutomationDto = {
  name: string;
  params: AutomationParamDto[];
  nodes: AutomationNodeDto[];
  edges: AutomationEdgeDto[];
  /** Node ids the canvas draws a decorative line from the Start node to — never a real
   *  dependency edge (every param is already visible to every node regardless of
   *  edges), round-tripped purely so the line is still there next time the automation opens. */
  startLinks?: string[] | null;
  /** How many nodes may run at once; unset or 1 is one after the other. */
  maxParallel?: number | null;
};
/** `to` depends on `from` — `from` must complete before `to` can start. */
export type AutomationEdgeDto = { from: string; to: string; /** Out of an If node: which way. */ branch?: IfBranchDto | null };
/** Which of an If node's two ways out an edge is. */
export type IfBranchDto = 'yes' | 'no';
export type IfOperatorDto = 'equals' | 'notEquals' | 'contains' | 'notContains' | 'isEmpty' | 'notEmpty';
/** An If node's question: compare texts, or whether a command succeeds (where the node runs) —
 *  exit code 0 is yes, any other no; what it prints shows in the run's progress. */
export type IfConditionDto =
  | { kind: 'compare'; left: string; op: IfOperatorDto; right: string }
  | {
      kind: 'command';
      command: string;
      timeoutSecs: number;
      /** Also show the command as it ran, where, its exit code, and stdout/stderr apart. */
      debug?: boolean | null;
    };
/** One placement of a reusable Snippet into an Automation — or a built-in upload step. */
/** Runs another automation as a whole; `params` are the values its run asks for, by name. */
export type AutomationCallDto = { automation: string; params: Record<string, string> };
export type AutomationNodeDto = {
  id: string;
  /** `''` for an upload step. */
  snippetId: string;
  /** Set for an upload step: a file on this machine — or, with `source: 'wsl'`, inside
   *  WSL — copied to the automation's host. */
  upload?: { from: string; to: string; source?: 'wsl' | null; wslDistro?: string | null } | null;
  /** For a `'wsl'` node: the WSL distribution; unset means the default one. */
  wslDistro?: string | null;
  /** Set for a GitHub step: a workflow to run, or a release file to download. */
  github?: GitHubStepDto | null;
  /** Set for an If node: what it asks; its output is `yes` or `no`. */
  condition?: IfConditionDto | null;
  /** Set for a "run automation" node: which automation, and the values for what it asks. */
  call?: AutomationCallDto | null;
  label: string;
  continueOnError: boolean;
  target: NodeTargetDto;
  position?: { x: number; y: number } | null;
};
/** A value collected from the "run this automation" prompt rather than baked into any node
 *  — `'host'` supplies the target for every remote node in the automation, `'text'` is a
 *  free-form value substituted via `{{params.<name>}}`, `'fixed'` a variable set in the
 *  automation itself (`default` is its value) and never asked for, `'choice'` one picked
 *  from a drop-down of its `options` when it runs. An automation may declare at most one
 *  `'host'` param. */
export type AutomationParamDto = {
  name: string;
  kind: AutomationParamKindDto;
  label?: string | null;
  default?: string | null;
  /** For a `'choice'` param: what its drop-down offers. */
  options?: string[] | null;
};
export type AutomationParamKindDto = 'text' | 'host' | 'fixed' | 'choice';
/** A host as the frontend sees it — password and private-key material omitted. */
export type HostDto = {
  name: string;
  hostname: string;
  user: string;
  port: number;
  tags: string[];
  notes?: string | null;
  /** The dashboard folder the card sits in; unset means none. */
  folder?: string | null;
  source: HostSourceDto;
  hasKey: boolean;
  passwordAuthDisabled?: boolean | null;
  monitoring: MonitorModeDto;
  monitorPort?: number | null;
  defaultPath?: string | null;
  startupCommand?: string | null;
  /** A 1Password secret reference the password is read from at connect time. */
  passwordRef?: string | null;
  /** A 1Password reference the port is read from at connect time. */
  portRef?: string | null;
  /** A 1Password reference to the sudo password, for SFTP actions retried as root. */
  sudoPasswordRef?: string | null;
  /** The jump host(s) it connects through (ProxyJump), if any. */
  proxyJump?: string | null;
};
/** Inbound host form payload for `save_host`. */
export type HostInputDto = {
  name: string;
  hostname: string;
  user: string;
  port: number;
  identityFile?: string | null;
  password?: string | null;
  proxyJump?: string | null;
  tags: string[];
  notes?: string | null;
  /** The dashboard folder the card sits in; unset means none. */
  folder?: string | null;
  monitoring?: MonitorModeDto | null;
  monitorPort?: number | null;
  defaultPath?: string | null;
  startupCommand?: string | null;
  /** A 1Password secret reference the password is read from at connect time. */
  passwordRef?: string | null;
  /** A 1Password reference the port is read from at connect time. */
  portRef?: string | null;
  /** A 1Password reference to the sudo password, for SFTP actions retried as root. */
  sudoPasswordRef?: string | null;
};
/** Host origin. */
export type HostSourceDto = 'sshConfig' | 'manual';
/** A host's connection status changed. */
export type HostStatusChanged = { hostName: string; status: ConnectionStatusDto };
/** Full host list broadcast, emitted by `reload_hosts`. */
export type HostsLoaded = HostDto[];
/** What `import_bundle` resolves with — `null` when the file picker was canceled,
 *  otherwise which kind of thing was added and under what name (an Automation's may differ
 *  from the file's own, if it collided with an existing one). */
export type ImportResultDto = { kind: 'snippet' | 'automation' | 'library'; name: string };
/** One entry of an SSH-host or RDP-profile file, as the import dialog lists it. */
export type ConnectionImportEntryDto = {
  /** What the decision for this entry is keyed by. */
  key: string;
  name: string;
  /** `user@hostname:port`, to recognise it by. */
  detail: string;
  /** Something by that name exists already: overwrite it, or rename this one. */
  conflict: boolean;
  /** A free name to offer for a rename. */
  suggestedName: string;
  /** Preselected for a conflict: overwrite when it's the same machine anyway. */
  defaultAction: 'overwrite' | 'rename';
  /** Signs in through 1Password. */
  onePassword: boolean;
  /** Every 1Password reference the entry reads — shown to check before importing. */
  references: string[];
  /** The exporter had a password stored; it has to be entered again. */
  passwordOmitted: boolean;
  /** The exporter logged in with its own key file. */
  keyOmitted: boolean;
  /** Other entries of the file that connect through this one. */
  usedBy: string[];
};
/** What the import previews resolve with — `null` when the file picker was canceled.
 *  For an RDP file, `hosts` are the SSH hosts its profiles tunnel through. */
export type ConnectionImportPreviewDto = {
  token: string;
  fileName: string;
  hosts: ConnectionImportEntryDto[];
  profiles: ConnectionImportEntryDto[];
  /** Tunnel hosts the profiles name that neither the file nor this machine has. */
  missingTunnelHosts: string[];
};
export type ConnectionImportActionDto = { action: 'overwrite' } | { action: 'rename'; name: string };
/** The choice for each conflicting entry, keyed by the entry's `key`. */
export type ConnectionImportDecisionsDto = {
  hosts?: Record<string, ConnectionImportActionDto>;
  profiles?: Record<string, ConnectionImportActionDto>;
};
/** How many entries an import brought in. */
export type ConnectionImportResultDto = { hosts: number; profiles: number };
/** Key setup finished successfully — key auth is configured. */
export type KeySetupComplete = { hostName: string; keyPath: string };
/** Key setup failed before touching the server's auth config. */
export type KeySetupFailed = { hostName: string; error: string };
/** A progress step of an auto key-setup run. */
export type KeySetupProgress = { hostName: string; step: KeySetupStepDto };
/** Key setup rolled the server's sshd config back after a late failure. */
export type KeySetupRollback = { hostName: string; result: string };
/** One step of the auto key-setup flow, for the progress view. */
export type KeySetupStepDto = { index: number; total: number; description: string };
/** `prompt`: `standard` (built into the app), `custom:<name>` (an added preset) or `none`. */
export type ZshProfileInputDto = { zshrc: string; plugins: string; theme: string; prompt: string };
export type ZshProfileDto = ZshProfileInputDto & {
  folder: string;
  homeFolder: string;
  homeFiles: string[];
  customPrompts: string[];
  defaults: ZshProfileInputDto;
};
export type ZshInstallResultDto = {
  zshPath: string;
  zshVersion: string;
  shell: 'unchanged' | 'already' | 'changed' | 'profile';
  plugins: string[];
  homeFiles: string[];
  backups: string[];
  profileFile: string | null;
  /** Where gitstatusd was put for powerlevel10k, or null. */
  gitstatusd: string | null;
  /** Why powerlevel10k's git status was switched off, or null. */
  gitstatusOff: string | null;
  bundledZsh: boolean;
  offlineCopies: string[];
};
export type ZshInstallProgress = { hostName: string; step: KeySetupStepDto };
export type ZshInstallComplete = { hostName: string; result: ZshInstallResultDto };
export type ZshInstallFailed = { hostName: string; error: string; canceled?: boolean };
/** A metrics snapshot for a host. */
export type MetricsDto = {
  cpuPercent?: number | null;
  ramPercent?: number | null;
  diskPercent?: number | null;
  uptime?: string | null;
  loadAvg?: string | null;
  osInfo?: string | null;
  topProcesses: ProcessDto[];
  ageSeconds: number;
};
/** A fresh metrics sample for a host. */
export type MetricsUpdated = { hostName: string; metrics: MetricsDto };
/** How a host is watched. `tcpPort` means reachability only — no login, no metrics. */
export type MonitorModeDto = 'ssh' | 'tcpPort';
/** One node's outcome within an automation run. */
export type NodeResultDto = {
  nodeId: string;
  label: string;
  status: NodeStatusDto;
  output: string;
  error?: string | null;
  durationMs: number;
};
/** `'skipped'` means an upstream dependency didn't succeed and this node's own
 *  `continueOnError` wasn't set on the failing predecessor. */
export type NodeStatusDto = 'success' | 'failed' | 'skipped';
/** A single process in the "top processes" panel. */
export type ProcessDto = { name: string; cpuPercent: number; memPercent: number };
/** A saved RDP/VNC connection profile as the frontend sees it — password omitted,
 *  `hasPassword` tells the editor whether one is stored. */
/** Credentials typed in the embedded viewer; used once, never saved. */
export type RdpCredentialsDto = { username: string; password: string; domain?: string };

/** Ready to connect, or first ask for credentials the profile doesn't store. */
export type RdpEmbeddedOpenDto =
  | ({ kind: 'ready' } & RdpEmbeddedSessionDto)
  | {
      kind: 'credentials';
      username?: string | null;
      domain?: string | null;
      /** Why it asks: 1Password couldn't give the sign-in. */
      reason?: string | null;
    };

/** What the embedded RDP client needs to connect (`rdp_embedded_open`). */
export type RdpEmbeddedSessionDto = {
  token: string;
  proxyUrl: string;
  destination: string;
  username: string;
  password: string;
  domain?: string | null;
};

/** What happened in an embedded session's handshake. */
export type RdpEmbeddedStatusDto = {
  failure?: string | null;
  notice?: string | null;
};

/** What `rdp_launch` resolves with once the native client is running. */
export type RdpLaunchResultDto = {
  /** Something the user should know about how it was launched. */
  notice?: string;
};

/** rdp-only settings; each left out means "whatever the client does by default". */
export type RdpSettingsDto = {
  display?: 'fullscreen' | 'window' | 'fit' | null;
  width?: number | null;
  height?: number | null;
  multiMonitor?: boolean | null;
  clipboard?: boolean | null;
  drives?: boolean | null;
  audio?: 'local' | 'remote' | 'off' | null;
  dynamicResolution?: boolean | null;
};

export type RemoteDesktopConnectionDto = RdpSettingsDto & {
  id: string;
  name: string;
  protocol: RemoteDesktopProtocolDto;
  hostname: string;
  port: number;
  username?: string | null;
  hasPassword: boolean;
  domain?: string | null;
  viewOnly?: boolean | null;
  /** Name of the SSH host the connection is tunnelled through. */
  viaHost?: string | null;
  /** A 1Password reference the password is read from at connect time. */
  passwordRef?: string | null;
  /** A 1Password reference the port is read from at connect time. */
  portRef?: string | null;
  /** The Remote Desktop screen's folder; unset means none. */
  folder?: string | null;
};
/** Inbound form payload for `save_remote_desktop_connection`. Omitting `password`
 *  means "keep the stored value" on an edit. */
export type RemoteDesktopConnectionInputDto = RdpSettingsDto & {
  id: string;
  name: string;
  protocol: RemoteDesktopProtocolDto;
  hostname: string;
  port: number;
  username?: string | null;
  password?: string | null;
  domain?: string | null;
  viewOnly?: boolean | null;
  /** Name of the SSH host the connection is tunnelled through. */
  viaHost?: string | null;
  /** A 1Password reference the password is read from at connect time. */
  passwordRef?: string | null;
  /** A 1Password reference the port is read from at connect time. */
  portRef?: string | null;
  /** The Remote Desktop screen's folder; unset means none. */
  folder?: string | null;
};
export type RemoteDesktopProtocolDto = 'rdp' | 'vnc';

/** What the embedded VNC client (noVNC) connects with (`vnc_embedded_open`). */
export type VncEmbeddedSessionDto = {
  token: string;
  /** The local gateway's WebSocket URL for this session. */
  url: string;
  username?: string | null;
  password?: string | null;
  /** 1Password couldn't give the sign-in: why, for the tab's own sign-in prompt. */
  signInProblem?: string | null;
};

/** Why an embedded VNC session couldn't connect. */
export type VncEmbeddedStatusDto = { failure?: string | null };

/** What `vnc_launch` resolves with once the external viewer has been asked to open. */
export type VncLaunchResultDto = { notice?: string | null };
/** A service detected on a host with its quick-scan metrics. */
export type ServiceDto = { kind: ServiceKindDto; metrics: ServiceMetricDto[] };
/** A service kind detected on a host. */
export type ServiceKindDto = 'docker' | 'nginx' | 'postgresql' | 'redis' | 'nodejs';
/** One quick-scan metric for a detected service. */
export type ServiceMetricDto = { name: string; value: number };
/** Services detected on a host by the discovery quick-scan. */
export type ServicesDetected = { hostName: string; services: ServiceDto[] };
/** Discovery failed for a host. */
export type ServicesFailed = { hostName: string; message: string };
/** An SFTP session connected. */
export type SftpConnected = { sessionId: number; hostName: string };
/** A remote directory listing completed for one SFTP tab. */
export type SftpDirListed = { sessionId: number; path: string; entries: FileEntryDto[] };
/** An SFTP operation reported a failure. */
export type SftpDisconnected = { sessionId: number; reason: string };
/** A mutating SFTP op (upload/download/mkdir/rename/delete) finished. */
/** `denied`: the server refused for lack of rights — the SFTP tab offers sudo. */
/** `canceled`: a transfer stopped on request (`sftp_cancel`), not a failure. */
export type SftpOpDone = { sessionId: number; opId?: number; ok: boolean; error?: string | null; denied?: boolean; canceled?: boolean };
/** One SFTP action to run again as root (`sftp_sudo`). */
export type SudoOpDto =
  | { kind: 'rename'; from: string; to: string }
  | { kind: 'copy'; from: string; to: string }
  | { kind: 'delete'; path: string }
  | { kind: 'mkdir'; path: string }
  | { kind: 'createFile'; path: string }
  | { kind: 'chmod'; path: string; mode: number }
  | { kind: 'upload'; local: string; remote: string }
  | { kind: 'write'; path: string; content: string };
/** How a sudo retry went: `password` (one is needed), `badPassword`, `notAllowed`
 *  (no sudo for this user here), or `failed` (the action itself failed). */
export type SudoResultDto = { ok: true } | { ok: false; reason: 'password' | 'badPassword' | 'notAllowed' | 'failed'; message: string };
/** What the sudo dialog can use without asking: a remembered password, a 1Password reference. */
export type SudoInfoDto = { remembered: boolean; onePassword: boolean };
/** Raw PTY output bytes for a terminal session. */
export type TerminalBytes = number[];
/** A terminal session's remote shell exited or its connection dropped. */
export type TerminalExited = { sessionId: number };
/** Live transfer progress, routed to its owning session. */
export type TransferProgress = TransferProgressDto;
/** Live progress for one SFTP upload/download. */
export type TransferProgressDto = { sessionId: number; transferId: number; opId?: number; done: number; total: number };
/** A newer release was found by the startup check. */
export type UpdateAvailable = { info: UpdateInfoDto };
/** Update-checker preferences. */
export type UpdateConfigDto = { checkOnStartup: boolean; skipVersion: string };
/** A newer release the app can offer. `canSelfUpdate`: this copy can download and install
 *  it itself (`install_update`); otherwise only the release page is offered. */
export type UpdateInfoDto = { version: string; url: string; tag: string; canSelfUpdate: boolean };
/** How far along the download started by `install_update` is (`percent` 0–100). */
export type UpdateDownloadProgress = { percent: number; transferred: number; total: number };
/** The update is downloaded; `restart_to_update` installs it. */
export type UpdateDownloaded = { version: string };

/** The terminal's AI helper (docs/concepts/ai-integration.md). */
/** `claude-cli`/`codex-cli`: the user's Claude or ChatGPT subscription, through the
 *  Claude Code or Codex CLI they installed and signed in to. `chatgpt`: signed in to
 *  ChatGPT directly (experimental). */
export type AiProviderDto = 'anthropic' | 'openai' | 'claude-cli' | 'codex-cli' | 'chatgpt';
export type AiCliProviderDto = 'claude-cli' | 'codex-cli';
export type AiCliStatusDto = { installed: boolean; path?: string; version?: string; loggedIn: boolean; detail?: string };
export type AiRiskDto = 'safe' | 'caution' | 'danger';
/** Which proposed commands run without a click: none, those that only read, or also
 *  small changes the auto check finds fit what the user asked for. Danger always asks. */
export type AiAutoApproveDto = 'off' | 'readOnly' | 'auto';
/** `readOnly`/`reviewed`: may run by itself; `checking`: the auto check is on it;
 *  `ask`: waits for a click. Unset when auto-approve was off. */
export type AiApprovalDto = 'readOnly' | 'reviewed' | 'checking' | 'ask';
export type AiProblemStatusDto = 'open' | 'solved';
/** `defaultModel` empty: the CLI picks. `path`: where a CLI was configured to be. */
export type AiProviderSettingsDto = {
  hasKey: boolean;
  keyRef?: string | null;
  model?: string | null;
  defaultModel: string;
  path?: string | null;
  /** `chatgpt`: who is signed in. */
  account?: { email?: string | null; plan?: string | null } | null;
};
export type AiChatgptAccountDto = { email?: string | null; plan?: string | null };
export type AiSettingsDto = {
  provider: AiProviderDto;
  /** After a proposed command ran, its output goes to the model straight away. */
  replyToResult: boolean;
  maxOutputLines: number;
  autoApprove: AiAutoApproveDto;
  dictation: AiDictationDto;
  anthropic: AiProviderSettingsDto;
  openai: AiProviderSettingsDto;
  'claude-cli': AiProviderSettingsDto;
  'codex-cli': AiProviderSettingsDto;
  chatgpt: AiProviderSettingsDto;
};
/** Speech-to-text in the AI panel: the Whisper model that runs on this computer and the
 *  spoken language ('' means the system's language). */
export type AiDictationModelDto = 'auto' | 'tiny' | 'base' | 'small' | 'turbo' | 'turbo-de';
export type AiDictationEngineDto = 'local' | 'tinyasr' | 'openai';
export type AiDictationDto = {
  engine: AiDictationEngineDto;
  model: AiDictationModelDto;
  language: string;
  polish: boolean;
  /** The user's own words, one per line or comma-separated. */
  vocabulary: string;
  /** The microphone's call filters (noise suppression, echo cancellation, gain). */
  voiceFilters: boolean;
};
export type AiProviderSettingsInputDto = { key?: string; clearKey?: boolean; keyRef?: string; model?: string; path?: string };
export type AiSettingsInputDto = {
  provider: AiProviderDto;
  replyToResult: boolean;
  maxOutputLines?: number;
  autoApprove?: AiAutoApproveDto;
  dictation?: Partial<AiDictationDto>;
  anthropic?: AiProviderSettingsInputDto;
  openai?: AiProviderSettingsInputDto;
  'claude-cli'?: AiProviderSettingsInputDto;
  'codex-cli'?: AiProviderSettingsInputDto;
  chatgpt?: AiProviderSettingsInputDto;
};
/** Where a problem's commands run, told to the model once when the problem starts. */
export type AiShellContextDto = { kind: string; hostLabel: string; os?: string; services?: string[] };
/** One problem — a chat about one thing on one host — kept across sessions. */
export type AiProblemDto = {
  id: string;
  /** The host's name, or `local:<profile id>`. */
  hostKey: string;
  hostLabel: string;
  title: string;
  status: AiProblemStatusDto;
  lastSessionKey?: string | null;
  inputTokens: number;
  outputTokens: number;
  createdAt: number;
  updatedAt: number;
};
export type AiCommandOutcomeDto = {
  commandId: string;
  callId: string;
  state: 'ran' | 'skipped' | 'invalid';
  output?: string;
  omittedLines?: number;
  note?: string;
};
export type AiEntryDto = { id: string; problemId: string; seq: number; createdAt: number } & (
  | { kind: 'user'; text: string; context?: string }
  | { kind: 'assistant'; text: string; provider: AiProviderDto; model: string; notice?: string }
  | { kind: 'results'; results: AiCommandOutcomeDto[] }
);
/** A command the model proposed: a card the user can run, edit or skip. */
export type AiCommandDto = {
  id: string;
  problemId: string;
  entryId: string;
  callId: string;
  command: string;
  explanation: string;
  risk: AiRiskDto;
  state: 'proposed' | 'ran' | 'skipped' | 'invalid';
  output?: string;
  omittedLines?: number;
  note?: string;
  ranAt?: number;
  approval?: AiApprovalDto;
  approvalNote?: string;
};
export type AiProblemDetailDto = { problem: AiProblemDto; entries: AiEntryDto[]; commands: AiCommandDto[]; running: boolean };
export type AiCommandReportDto = { state: 'ran' | 'skipped'; output?: string; note?: string };
/** `ai-event`: an answer streaming in, a new entry or card state, a problem changing. */
export type AiEvent =
  | { type: 'turnStart'; problemId: string }
  | { type: 'text'; problemId: string; delta: string }
  | { type: 'entry'; problemId: string; entry: AiEntryDto; commands: AiCommandDto[] }
  | { type: 'command'; problemId: string; command: AiCommandDto }
  | { type: 'problem'; problem: AiProblemDto }
  | { type: 'turnEnd'; problemId: string }
  | { type: 'error'; problemId: string; message: string }
  | { type: 'settings'; autoApprove?: AiAutoApproveDto; provider?: AiProviderDto };

export type Result<T, E> = { status: 'ok'; data: T } | { status: 'error'; error: E };

/** Minimal, Tauri-`Channel`-compatible class for streaming raw terminal bytes:
 *  `new Channel<TerminalBytes>()`, then set `.onmessage`. Internally subscribes
 *  to the per-session `terminal-output-<id>` event once `terminalOpen` resolves
 *  a session id (see `commands.terminalOpen` above). */
/** A built-in GitHub step of an automation (runs on this machine). */
export type GitHubStepDto =
  | { action: 'runWorkflow'; repo: string; workflow: string; ref: string; inputs: Record<string, string> }
  | { action: 'downloadAsset'; repo: string; tag: string; pattern: string };
/** Whether the app has a GitHub token, and the 1Password reference it reads it from. */
export type GitHubSettingsDto = { hasToken: boolean; tokenRef?: string | null };
export type GitHubSettingsInputDto = { token?: string; clearToken?: boolean; tokenRef?: string };
export type GitHubTestDto = { login: string; repository?: { fullName: string; private: boolean; defaultBranch: string } | null };
export type GitHubWorkflowDto = { name: string; file: string };
/** One input a workflow's `workflow_dispatch` asks for. */
export type GitHubWorkflowInputDto = {
  name: string;
  description?: string | null;
  type: string;
  required: boolean;
  default?: string | null;
  options?: string[] | null;
};

/** A shell a local terminal tab can open: PowerShell, Command Prompt, a WSL distribution, zsh, … */
/** A host's key, and whether its server takes a post-quantum one (core/ssh/keyUpgrade.ts). */
export type KeyUpgradeCheckDto = {
  keyType: string | null;
  postQuantum: boolean;
  serverAccepts: 'yes' | 'no' | 'unknown';
  serverVersion: string | null;
};

/** The key exchange an SSH connection negotiated (core/ssh/keyExchange.ts). */
export type ConnectionSecurityDto = {
  /** e.g. `mlkem768x25519-sha256`; null when not known. */
  kex: string | null;
  /** The host's own key exchange is (hybrid) post-quantum. */
  postQuantum: boolean;
  /** Jump hosts on the way whose key exchange is classical. */
  classicalJumps: string[];
};

export type TerminalProfileDto = {
  /** Stable across runs: `pwsh`, `cmd`, `wsl:Ubuntu`, `shell:/bin/zsh`, … */
  id: string;
  label: string;
  kind: 'powershell' | 'cmd' | 'bash' | 'wsl' | 'shell';
};

export class Channel<T> {
  onmessage: (payload: T) => void = () => {};
  private off: UnlistenFn | undefined;

  /** @internal wired by `commands.terminalOpen`. */
  attach(channel: string): void {
    this.off?.();
    this.off = bridge().on(channel, (payload) => this.onmessage(payload as T));
  }

  /** Stops listening. Not part of the Tauri `Channel` API, but harmless to expose. */
  dispose(): void {
    this.off?.();
    this.off = undefined;
  }
}

/** Errors when `window.remoty` isn't present (Vitest, `vite preview` outside
 *  Electron) — every command then rejects with a real `Error`, exactly like
 *  the old bindings did off a Tauri runtime. */
function bridge(): RemotyBridge {
  if (typeof window === 'undefined' || !window.remoty) {
    throw new Error('the Electron bridge (window.remoty) is unavailable in this environment');
  }
  return window.remoty;
}

async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  return bridge().invoke(channel, ...args);
}

/** Electron rejects a failed `invoke` with an Error whose message wraps the handler's:
 *  "Error invoking remote method 'x': Error: <message>". */
const REMOTE_ERROR = /^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?([\s\S]*)$/;

/** The command error inside a rejected `invoke`, or undefined if it isn't one (a
 *  missing bridge, say — a bug, not a command failing). */
export function commandErrorFrom(e: unknown): CommandError | undefined {
  if (e instanceof Error) {
    const m = REMOTE_ERROR.exec(e.message);
    return m ? { message: m[1] } : undefined;
  }
  // The e2e stubs reject with the plain `{ message }` object itself.
  if (e && typeof e === 'object' && typeof (e as CommandError).message === 'string') return e as CommandError;
  return undefined;
}

async function call<T>(channel: string, ...args: unknown[]): Promise<Result<T, CommandError>> {
  try {
    return { status: 'ok', data: (await invoke(channel, ...args)) as T };
  } catch (e) {
    const error = commandErrorFrom(e);
    if (!error) throw e;
    return { status: 'error', error };
  }
}
