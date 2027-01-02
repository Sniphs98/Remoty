import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AiBackend, TurnRequest, TurnResult } from './backend.js';
import {
  activity,
  answerCalls,
  answerText,
  childEnv,
  CliNotFoundError,
  type CliStatus,
  findExecutable,
  lastLine,
  lineSplitter,
  partialStringField,
  runProcess
} from './cliProcess.js';
import { cliPrompt } from './history.js';
import { CLI_ANSWER_SCHEMA, cliSystemPrompt } from './prompt.js';
import { decodeLiteralUnicodeEscapes } from './unicodeEscapes.js';

/**
 * Claude through the Claude Code CLI (`claude -p`), signed in with the user's Pro/Max
 * subscription. Remoty runs the CLI as installed and reads its JSON result; Claude Code
 * itself gets no tools, MCP servers, settings or slash commands here — it only answers,
 * in Remoty's answer format (`CLI_ANSWER_SCHEMA`). Each problem is one Claude Code
 * session, so a follow-up sends only what is new.
 */

export const CLAUDE_CLI_SIGN_IN = 'claude auth login';

interface ClaudeResult {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  session_id?: string;
  structured_output?: unknown;
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  modelUsage?: Record<string, unknown>;
}

export function claudeExecutable(cliPath?: string): string {
  const path = findExecutable('claude', cliPath);
  if (!path) {
    throw new CliNotFoundError(
      cliPath?.trim()
        ? `Claude Code was not found at ${cliPath.trim()} — check the path in Settings → AI.`
        : 'Claude Code is not installed (or not on PATH). Install it from https://claude.com/claude-code, then sign in.'
    );
  }
  return path;
}

/** The arguments for one `claude -p` run. */
export function claudeArgs(opts: { model: string; systemFile: string; sessionId: string; resume: boolean }): string[] {
  return [
    '-p',
    // One event per line, with the answer's JSON as it is written, so its text can be
    // shown while Claude is still writing it.
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--json-schema',
    JSON.stringify(CLI_ANSWER_SCHEMA),
    // Nothing to run, read or fetch: the user runs the commands, in their terminal.
    '--tools',
    '',
    '--disallowedTools',
    'mcp__*',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--setting-sources',
    '',
    '--permission-mode',
    'dontAsk',
    '--disable-slash-commands',
    '--no-chrome',
    ...(opts.model ? ['--model', opts.model] : []),
    '--system-prompt-file',
    opts.systemFile,
    ...(opts.resume ? ['--resume', opts.sessionId] : ['--session-id', opts.sessionId])
  ];
}

function jsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The result object among what the CLI printed: the `result` event of a stream, or
 *  the one JSON document it printed. */
export function parseClaudeResult(stdout: string): ClaudeResult | undefined {
  const lines = stdout.trim().split('\n').reverse();
  for (const line of lines) {
    const event = jsonObject(line);
    if (event?.type === 'result') return event as ClaudeResult;
  }
  return jsonObject(stdout.trim()) ?? lines.map(jsonObject).find(Boolean);
}

/** A `\uXXXX` (or surrogate pair) cut off at the end of what has arrived so far. */
const UNFINISHED_ESCAPE = /\\(?:u[0-9a-fA-F]{0,3})?$|\\u[dD][89abAB][0-9a-fA-F]{2}(?:\\(?:u[0-9a-fA-F]{0,3})?)?$/;

export interface AnswerStreamer {
  onLine: (line: string) => void;
  /** The answer text shown so far. */
  shown: () => string;
  /** What Claude Code said while going round in circles, once it does. */
  stuck: () => string | undefined;
  onStuck: (message: string) => void;
}

/**
 * Follows the stream's partial answer and reports its `text` as it grows. Claude Code
 * hands the structured answer over as a tool call whose input arrives in pieces.
 *
 * It also notices Claude Code going round in circles: older versions (2.1.74, for one)
 * answer a failed request (not signed in, a model that is gone) with a message of their
 * own, then tell themselves to "call the StructuredOutput tool" and fail again, forever.
 * A second such message calls `onStuck` with what it said.
 */
export function answerStreamer(
  onText: (delta: string) => void,
  onStuck: (message: string) => void = () => {}
): AnswerStreamer {
  let json = '';
  let shown = '';
  let own = 0;
  let stuck: string | undefined;
  const streamer: AnswerStreamer = {
    onStuck,
    shown: () => shown,
    stuck: () => stuck,
    onLine(line) {
      const event = jsonObject(line);
      if (event?.type === 'assistant') {
        const message = event.message as { model?: string; content?: { type?: string; text?: string }[] } | undefined;
        if (message?.model !== '<synthetic>') return;
        own++;
        if (own >= 2 && stuck === undefined) {
          stuck = (message.content ?? []).map((c) => (c.type === 'text' ? (c.text ?? '') : '')).join(' ').trim() || 'it keeps failing without saying why';
          streamer.onStuck(stuck);
        }
        return;
      }
      if (event?.type !== 'stream_event') return;
      const e = event.event as { type?: string; content_block?: { type?: string }; delta?: { type?: string; partial_json?: string } } | undefined;
      if (e?.type === 'content_block_start' && e.content_block?.type === 'tool_use') json = '';
      else if (e?.type === 'content_block_delta' && e.delta?.type === 'input_json_delta') {
        json += e.delta.partial_json ?? '';
        const raw = partialStringField(json, 'text');
        // As the engine stores it: escapes the model wrote twice decoded. One still being
        // written waits, so what is shown only grows.
        const text = raw === undefined ? undefined : decodeLiteralUnicodeEscapes(raw.replace(UNFINISHED_ESCAPE, ''));
        // A second try at the answer starts over: only text past what is shown counts.
        if (text && text.length > shown.length && text.startsWith(shown)) {
          onText(text.slice(shown.length));
          shown = text;
        }
      }
    }
  };
  return streamer;
}

/** Claude Code failed and kept retrying on its own (see `answerStreamer`). */
function stuckError(message: string): string {
  return `${friendlyError(message)} (Claude Code kept retrying, so Remoty stopped it. If this repeats, update Claude Code with \`claude update\`.)`;
}

function friendlyError(message: string): string {
  if (/not logged in|\/login|invalid api key|oauth token|authenticat/i.test(message)) {
    return `Claude Code is not signed in — run \`${CLAUDE_CLI_SIGN_IN}\` in a terminal, then try again.`;
  }
  if (/usage limit|rate limit|limit reached|resets? at/i.test(message)) {
    return `Claude Code says: ${message}`;
  }
  return `Claude Code failed: ${message}`;
}

export function claudeCliBackend(workDir: () => string): AiBackend {
  async function run(
    req: TurnRequest,
    path: string,
    resume: boolean,
    streamer: AnswerStreamer
  ): Promise<{ code: number | null; result?: ClaudeResult; stderr: string; sessionId: string }> {
    const dir = workDir();
    await mkdir(dir, { recursive: true });
    const systemFile = join(dir, `system-${randomUUID()}.md`);
    await writeFile(systemFile, cliSystemPrompt(req.system), { encoding: 'utf-8', mode: 0o600 });
    const sessionId = resume && req.session ? req.session.id : randomUUID();
    // Stopped by the user, or by us when Claude Code goes round in circles.
    const controller = new AbortController();
    const stop = (): void => controller.abort();
    req.signal.addEventListener('abort', stop, { once: true });
    if (req.signal.aborted) stop();
    streamer.onStuck = stop;
    try {
      const out = await runProcess(path, claudeArgs({ model: req.model, systemFile, sessionId, resume }), {
        stdin: cliPrompt(req.entries, req.commands, resume ? req.session?.lastSeq : 0),
        cwd: dir,
        signal: controller.signal,
        env: childEnv(path),
        onStdout: activity(req, lineSplitter(streamer.onLine)),
        onStderr: (chunk) => req.onActivity?.(lastLine(chunk))
      });
      // It may have ended on its own before it was stopped.
      if (streamer.stuck() !== undefined) throw new Error('stuck');
      return { code: out.code, result: parseClaudeResult(out.stdout), stderr: out.stderr, sessionId };
    } catch (err) {
      // Killed for going round in circles: say why, not "stopped".
      const stuck = streamer.stuck();
      if (stuck !== undefined && !req.signal.aborted) throw new Error(stuckError(stuck));
      throw err;
    } finally {
      req.signal.removeEventListener('abort', stop);
      await rm(systemFile, { force: true });
    }
  }

  return {
    id: 'claude-cli',

    async turn(req: TurnRequest): Promise<TurnResult> {
      const path = claudeExecutable(req.cliPath);
      const streamer = answerStreamer(req.onText);
      let out = await run(req, path, Boolean(req.session), streamer);
      // The session is gone (Claude Code's history cleared, another computer): start a
      // new one with the whole problem.
      if (req.session && !out.result && /no conversation found/i.test(out.stderr)) out = await run(req, path, false, streamer);

      const r = out.result;
      if (!r || r.is_error || out.code !== 0) {
        const message = (r?.result && r.result.trim()) || lastLine(out.stderr) || r?.subtype || `exit code ${out.code}`;
        throw new Error(friendlyError(message));
      }
      const answer = r.structured_output;
      const notice = answer === undefined ? 'The answer did not come back in the expected format.' : undefined;
      const text = answer === undefined ? (r.result ?? '') : answerText(answer);
      // Whatever the stream has not shown yet.
      const shown = streamer.shown();
      const final = decodeLiteralUnicodeEscapes(text);
      if (final.startsWith(shown) && final.length > shown.length) req.onText(final.slice(shown.length));
      const u = r.usage ?? {};
      return {
        payload: { sessionId: r.session_id ?? out.sessionId, answer: answer ?? null },
        text,
        calls: answerCalls(answer),
        notice,
        usage: {
          input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
          output: u.output_tokens ?? 0
        },
        sessionId: r.session_id ?? out.sessionId,
        model: Object.keys(r.modelUsage ?? {})[0]
      };
    },

    async check(_apiKey: string, _model: string, cliPath?: string): Promise<void> {
      const status = await claudeCliStatus(cliPath);
      if (!status.loggedIn) throw new Error(`Claude Code is not signed in — run \`${CLAUDE_CLI_SIGN_IN}\` in a terminal.`);
    }
  };
}

export async function claudeCliStatus(cliPath?: string): Promise<CliStatus> {
  let path: string;
  try {
    path = claudeExecutable(cliPath);
  } catch (err) {
    return { installed: false, loggedIn: false, detail: (err as Error).message };
  }
  const env = childEnv(path);
  const version = await runProcess(path, ['--version'], { env }).catch(() => undefined);
  const auth = await runProcess(path, ['auth', 'status', '--json'], { env }).catch((err: Error) => ({ code: -1, stdout: '', stderr: err.message }));
  const parsed = parseClaudeResult(auth.stdout) as { loggedIn?: boolean; authMethod?: string } | undefined;
  const loggedIn = auth.code === 0 && parsed?.loggedIn !== false;
  return {
    installed: true,
    path,
    version: version?.stdout.trim().split('\n')[0] || undefined,
    loggedIn,
    detail: loggedIn ? (parsed?.authMethod ? `signed in (${parsed.authMethod})` : 'signed in') : lastLine(auth.stderr) || 'not signed in'
  };
}
