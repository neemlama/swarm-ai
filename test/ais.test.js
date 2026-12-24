import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { AIS, activity, locate, modelName, runTurn } from '../src/ais.js';
import { freshHome } from './helpers.js';

freshHome(after);
const job = { first: true, session: 's-1', thread: 't-1', rules: 'RULES', prompt: 'PROMPT', level: 'quick', model: 'm', budget: 1, folder: '.' };
const replay = (id, events) => { const out = { text: '', cost: 0, tokens: { in: 0, cached: 0, out: 0 }, thread: null, error: null, doing: null }; for (const e of events) AIS[id].read(e, out); return out; };

test('no AI is ever started without permission checks', () => {
  for (const [id, ai] of Object.entries(AIS)) {
    const all = JSON.stringify([ai.args(job), ai.env?.(job) ?? {}]);
    assert.doesNotMatch(all, /bypassPermissions|dangerously|yolo|allow-all|danger-full-access|--auto\b/, id);
  }
});

test('Head and reviewers get no tools that change files', () => {
  for (const who of [{ lead: true }, { looksOnly: true }]) assert.doesNotMatch(AIS.claude.args({ ...job, ...who }).join(' '), /Edit|Write/, JSON.stringify(who));
  assert.match(AIS.claude.args(job).join(' '), /Edit,Write/);
});

test('every AI gets its instructions once, its job each time, and goes on where it was', () => {
  for (const [id, ai] of Object.entries(AIS)) {
    const all = (j) => JSON.stringify([ai.args(j), ai.input?.(j) ?? '', ai.env?.(j) ?? {}]);
    assert.match(all(job), /RULES/, id);
    assert.match(all(job), /PROMPT/, id);
    assert.match(all({ ...job, first: false }), /t-1|s-1/, id);
  }
});

test('answers, use and activity are read from each AI (lines as they really came)', () => {
  assert.deepEqual(replay('free', [
    { type: 'tool_use', sessionID: 'ses_1', part: { tool: 'shell', state: { input: { command: 'swarm rooms .' } } } },
    { type: 'step_finish', sessionID: 'ses_1', part: { cost: 0, tokens: { input: 4140, output: 39, reasoning: 45, cache: { read: 0, write: 0 } } } },
    { type: 'text', sessionID: 'ses_1', part: { text: 'No rooms yet.' } },
  ]), { text: 'No rooms yet.', cost: 0, tokens: { in: 4140, cached: 0, out: 84 }, thread: 'ses_1', error: null, doing: 'talking' });
  assert.deepEqual(replay('gemini', [
    { event: 'step_update', step_update: { state: 'ACTIVE', step_type: 'tool', tool_name: 'write_file', tool_info: { parameters: { Path: 'C:\\x\\a.txt' } } } },
    { event: 'step_update', step_update: { state: 'DONE', step_type: 'agent_response', usage: { input_tokens: 2415, output_tokens: 204, cache_read_tokens: 13255 } } },
    { event: 'result', conversation_id: 'c1', result: { status: 'SUCCESS', response: 'Done.' } },
  ]), { text: 'Done.', cost: 0, tokens: { in: 2415, cached: 13255, out: 204 }, thread: 'c1', error: null, doing: 'editing a.txt' });
  assert.equal(replay('copilot', [{ type: 'tool.execution_start', data: { toolName: 'view', arguments: { path: 'src/b.js' } } }]).doing, 'reading b.js');
  assert.deepEqual(replay('copilot', [{ type: 'model.model_call_success', data: { responseUsage: { prompt_tokens: 6177, completion_tokens: 8, prompt_tokens_details: { cached_tokens: 5632 } } } }]).tokens, { in: 545, cached: 5632, out: 8 });
  assert.equal(replay('openai', [{ type: 'thread.started', thread_id: 'x' }, { type: 'turn.completed', usage: { input_tokens: 24763, cached_input_tokens: 24448, output_tokens: 122 } }]).tokens.in, 315);
  assert.equal(replay('claude', [{ type: 'result', is_error: true, result: 'Not signed in', total_cost_usd: 0 }]).error, 'Not signed in');
});

test('an agent may run the programs the human allowed, and no others', () => {
  for (const [id, ai] of Object.entries(AIS)) {
    const all = (programs) => JSON.stringify([ai.args({ ...job, programs }), ai.env?.({ ...job, programs }) ?? {}]);
    if (id === 'openai') continue; // Codex has no list of programs: it keeps every command inside the project folder instead.
    assert.match(all(['ffmpeg']), /ffmpeg/, id);
    assert.doesNotMatch(all([]), /ffmpeg/, id);
  }
});

test('activity is told in plain words', () => {
  assert.equal(activity('Bash', { command: 'npm test' }), 'running the tests');
  assert.equal(activity('Edit', { file_path: '/a/b/c.js' }), 'editing c.js');
});

test('a tool is found through the small files npm makes, and a missing one is explained', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-tools-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const before = process.env.PATH;
  process.env.PATH = dir;
  try {
    assert.equal(locate('claude'), null);
    assert.match((await runTurn({ ...job, ai: 'claude' }).done).error, /not installed/);
    if (process.platform === 'win32') {
      fs.writeFileSync(path.join(dir, 'claude.cmd'), '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%_prog%"  "%dp0%\\node_modules\\x\\cli.js" %*\r\n');
      assert.deepEqual(locate('claude'), [process.execPath, path.join(dir, 'node_modules', 'x', 'cli.js')]);
    }
  } finally { process.env.PATH = before; }
});

test('an agent that hangs is stopped, and says so', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-hang-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  fs.writeFileSync(path.join(dir, 'hang.mjs'), "console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-haiku-5-5' })); setInterval(() => {}, 1000);");
  if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'claude.cmd'), '@node "%~dp0\\hang.mjs" %*\r\n');
  else fs.writeFileSync(path.join(dir, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, 'hang.mjs')}"\n`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${before}`;
  try {
    const { error, model } = await runTurn({ ...job, ai: 'claude', patience: 1500 }).done;
    assert.match(error, /no sign of life/);
    assert.equal(model, 'claude-haiku-5-5');
  } finally { process.env.PATH = before; }
});

test('a Claude agent is kept from the private instructions of its user', () => {
  const args = AIS.claude.args({ first: true, session: 's', rules: 'r', model: 'm', level: 'quick', budget: 1 });
  const { claudeMdExcludes } = JSON.parse(args[args.indexOf('--settings') + 1]);
  assert.ok(claudeMdExcludes.some((p) => /^([A-Z]:)?\/[^*\\]+\/\.claude\/CLAUDE\.md$/i.test(p)), String(claudeMdExcludes));
});

test('the model that really answers is noted, and named as people know it', () => {
  const out = { tokens: { in: 0, cached: 0, out: 0 } };
  AIS.claude.read({ type: 'system', subtype: 'init', model: 'claude-haiku-5-5' }, out);
  assert.equal(out.model, 'claude-haiku-5-5');
  AIS.claude.read({ type: 'assistant', message: { model: '<synthetic>' } }, out);
  AIS.claude.read({ type: 'assistant', message: { model: 'claude-sonnet-5-5-20260901' } }, out);
  assert.equal(modelName({ ai: 'claude', model: out.model }), 'Claude Sonnet 5.5');
  assert.deepEqual(['strong', 'quick'].map((level) => modelName({ ai: 'claude', level })), ['Claude Sonnet', 'Claude Haiku']);
  assert.deepEqual([['gemini', 'gemini-3.1-pro'], ['openai', 'gpt-5.5'], ['free', 'opencode/deepseek-v4-free'], ['gemini', undefined]].map(([ai, model]) => modelName({ ai, model })), ['Gemini 3.1 pro', 'OpenAI GPT 5.5', 'OpenCode Deepseek v4 free', 'Gemini']);
});
