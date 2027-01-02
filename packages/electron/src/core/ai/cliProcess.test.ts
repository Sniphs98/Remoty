import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fakeCli } from '../../testSupport/fakeCli';
import { answerCalls, answerText, childEnv, findExecutable, lineSplitter, partialStringField, quoteForCmd, runProcess } from './cliProcess';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'remoty-cli-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('findExecutable', () => {
  // The real platform: the temp directory is a real path (C:\… on Windows).
  it('finds a program on PATH', () => {
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin', 'claude'), '');
    expect(findExecutable('claude', undefined, { PATH: join(dir, 'bin'), HOME: dir }, process.platform)).toBe(join(dir, 'bin', 'claude'));
  });

  it('looks in the usual install directories too', () => {
    mkdirSync(join(dir, '.local', 'bin'), { recursive: true });
    writeFileSync(join(dir, '.local', 'bin', 'claude'), '');
    expect(findExecutable('claude', undefined, { PATH: '', HOME: dir }, process.platform)).toBe(join(dir, '.local', 'bin', 'claude'));
  });

  it('uses the configured path, and only that', () => {
    writeFileSync(join(dir, 'my-claude'), '');
    expect(findExecutable('claude', join(dir, 'my-claude'), { PATH: '' }, process.platform)).toBe(join(dir, 'my-claude'));
    expect(findExecutable('claude', join(dir, 'missing'), { PATH: '' }, process.platform)).toBeUndefined();
  });

  it('is undefined when the program is nowhere', () => {
    expect(findExecutable('remoty-no-such-cli', undefined, { PATH: dir, HOME: dir }, process.platform)).toBeUndefined();
  });
});

describe('childEnv', () => {
  it('adds the program\'s directory to PATH', () => {
    expect(childEnv('/opt/homebrew/bin/claude', { PATH: '/usr/bin' }, 'linux').PATH).toBe('/usr/bin:/opt/homebrew/bin');
    expect(childEnv('/usr/bin/claude', { PATH: '/usr/bin' }, 'linux').PATH).toBe('/usr/bin');
  });
});

describe('quoteForCmd', () => {
  it('quotes what cmd.exe would split or expand', () => {
    expect(quoteForCmd('')).toBe('""');
    expect(quoteForCmd('-p')).toBe('-p');
    expect(quoteForCmd('{"a":1}')).toBe('"{""a"":1}"');
  });
});

describe('answerCalls / answerText', () => {
  it('reads the structured answer', () => {
    const answer = { text: 'Look:', commands: [{ command: 'df -h', explanation: 'disk', risk: 'safe' }] };
    expect(answerText(answer)).toBe('Look:');
    const calls = answerCalls(answer);
    expect(calls).toEqual([{ callId: expect.stringMatching(/^cli-/), input: answer.commands[0] }]);
    expect(answerCalls({ text: 'x' })).toEqual([]);
    expect(answerText(undefined)).toBe('');
  });
});

describe('partialStringField', () => {
  it('reads a string field while its JSON is still being written', () => {
    expect(partialStringField('', 'text')).toBeUndefined();
    expect(partialStringField('{"te', 'text')).toBeUndefined();
    expect(partialStringField('{"text": "', 'text')).toBe('');
    expect(partialStringField('{"text":"Check the di', 'text')).toBe('Check the di');
    expect(partialStringField('{"text":"a \\"b\\"\\nc \\u00e4', 'text')).toBe('a "b"\nc ä');
    // An escape cut in half waits for the rest.
    expect(partialStringField('{"text":"line\\', 'text')).toBe('line');
    expect(partialStringField('{"text":"x \\u00', 'text')).toBe('x ');
    expect(partialStringField('{"text":"done","commands":[{"command":"df"', 'text')).toBe('done');
  });

  it('only takes the field at the top level', () => {
    expect(partialStringField('{"commands":[{"text":"inner"}],"text":"outer', 'text')).toBe('outer');
    expect(partialStringField('{"note":"text","text":"real', 'text')).toBe('real');
  });
});

describe('lineSplitter', () => {
  it('hands over whole lines only', () => {
    const lines: string[] = [];
    const feed = lineSplitter((l) => lines.push(l));
    feed('{"a":1}\n{"b"');
    feed(':2}\n\n');
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
  });
});

describe('runProcess', () => {
  it('passes arguments and stdin through unchanged', async () => {
    const bin = fakeCli(dir, 'tool');
    const log = join(dir, 'log.jsonl');
    const args = ['-p', '', '{"mcpServers":{}}', 'two words', 'a&b|c'];
    await runProcess(bin, args, { stdin: 'hello\nworld', cwd: dir, env: { ...process.env, FAKE_CLI_LOG: log } });
    const call = JSON.parse(readFileSync(log, 'utf-8').trim());
    expect(call.args).toEqual(args);
    expect(call.stdin).toBe('hello\nworld');
  });

  it('stops the program when the signal aborts', async () => {
    const bin = join(dir, 'slow.cjs');
    writeFileSync(bin, 'setTimeout(() => {}, 60000);');
    const controller = new AbortController();
    const done = runProcess(process.execPath, [bin], { signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    await expect(done).rejects.toThrow('stopped');
  });

  it('kills a program that does not stop when asked', async () => {
    // Like Claude Code 2.1.74 in a loop: SIGTERM never gets handled.
    const bin = join(dir, 'stubborn.cjs');
    writeFileSync(bin, "process.on('SIGTERM', () => {}); setInterval(() => process.stdout.write('.'), 10);");
    const controller = new AbortController();
    const done = runProcess(process.execPath, [bin], { signal: controller.signal });
    setTimeout(() => controller.abort(), 200);
    await expect(done).rejects.toThrow('stopped');
  }, 10_000);
});
