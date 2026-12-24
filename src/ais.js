// The AIs a swarm can use. Each one is a command-line tool that is already installed and signed in on this computer,
// so Swarm AI never sees a password or key. An entry says how to start one turn, and how to read what comes back.
//
//   args(job)         the command line; job has { first, session, thread, rules, prompt, level, budget }
//   read(event, out)  notes what matters from one line of output: thread, model, text, doing, cost, tokens, error
//
// Agents may change files in their own folder, talk through `swarm`, run the project's tests, and run the programs the
// human allowed for this swarm. Nothing else.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as store from './store.js';

const PLUGIN = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// Agents follow the project's instructions, but not the ones the user wrote for their own sessions. Claude would find
// those too, since a project usually lies somewhere below the home folder: they are private, and cost tokens at every step.
const PERSONAL = `${os.homedir().replaceAll('\\', '/')}/.claude`;
export const NOT_FOR_AGENTS = [`${PERSONAL}/CLAUDE.md`, `${PERSONAL}/rules/**`];
const SAFE = ['swarm', 'npm test', 'node --test', 'node --check', 'pytest', 'python -m pytest', 'git status', 'git diff'];
/** What agents may run: the safe commands, and whatever programs the human added for this swarm. */
export const commands = (programs = []) => [...SAFE, ...programs];
const pattern = (command) => command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const base = (file) => String(file ?? '').split(/[\\/]/).at(-1);
const add = (out, fresh = 0, cached = 0, written = 0) => { out.tokens = { in: out.tokens.in + fresh, cached: out.tokens.cached + cached, out: out.tokens.out + written }; };

/** A few words on what an agent is doing, whatever its tools are called. */
export function activity(tool = '', input = {}) {
  const file = base(input.file_path ?? input.notebook_path ?? input.filePath ?? input.path ?? input.Path ?? input.TargetFile);
  const command = String(input.command ?? input.CommandLine ?? '');
  if (command) return /\bswarm\b/.test(command) ? 'talking' : /\btest\b|--check|pytest/.test(command) ? 'running the tests' : `running ${base(command.trim().split(/\s+/)[0]).replace(/\.exe$/i, '')}`;
  if (/edit|write|create|replace|patch/i.test(tool)) return file ? `editing ${file}` : 'editing';
  if (/read|view/i.test(tool)) return file ? `reading ${file}` : 'reading';
  if (/grep|glob|search|find|list/i.test(tool)) return 'searching';
  return 'working';
}

// Tools that take no separate instructions get them in front of their first job.
const whole = ({ first, rules, prompt }) => (first ? `${rules}\n\n---\n\n${prompt}` : prompt);

export const AIS = {
  claude: {
    label: 'Claude', maker: 'Anthropic', tool: 'claude', install: 'npm install -g @anthropic-ai/claude-code', hooks: true,
    models: { quick: 'haiku', strong: 'sonnet', head: 'opus' },
    // Six tools and our own short instructions start an agent at a third of the usual size.
    args: ({ first, session, rules, model, level, lead, looksOnly, budget, programs }) => ['-p', '--output-format', 'stream-json', '--verbose', '--model', model,
      '--effort', level === 'quick' ? 'low' : 'medium',
      ...(first ? ['--session-id', session] : ['--resume', session]),
      '--settings', JSON.stringify({ claudeMdExcludes: NOT_FOR_AGENTS }),
      '--plugin-dir', PLUGIN, '--setting-sources', 'project', '--strict-mcp-config', '--disable-slash-commands',
      // Head only reads: it leaves the work to others, and without the other tools it costs half as much at every step.
      ...(lead ? ['--tools', 'Read,Glob,Grep', '--allowedTools', 'Read', 'Glob', 'Grep'] : [...(looksOnly ? [] : ['--permission-mode', 'acceptEdits']), '--tools', `Read,${looksOnly ? '' : 'Edit,Write,'}Glob,Grep,Bash`,
        '--allowedTools', 'Read', 'Glob', 'Grep', ...(looksOnly ? [] : ['Edit', 'Write']), ...commands(programs).map((c) => `Bash(${c}:*)`)]),
      '--max-budget-usd', budget.toFixed(2), '--system-prompt', rules],
    input: ({ prompt }) => prompt,
    read(e, out) {
      const model = e.subtype === 'init' ? e.model : e.type === 'assistant' ? e.message?.model : null;
      if (model && !model.startsWith('<')) out.model = model; // the one that really answers, whatever was asked for
      const seen = e.type === 'assistant' && e.message?.usage;
      if (seen) out.size = (seen.input_tokens ?? 0) + (seen.cache_creation_input_tokens ?? 0) + (seen.cache_read_input_tokens ?? 0); // what it has in its head now
      if (e.type !== 'result') return;
      out.text = e.result ?? '';
      out.total = e.total_cost_usd ?? 0; // of the whole session so far, earlier turns included
      add(out, (e.usage?.input_tokens ?? 0) + (e.usage?.cache_creation_input_tokens ?? 0), e.usage?.cache_read_input_tokens, e.usage?.output_tokens);
      if (e.is_error) out.error = String(e.result || e.errors?.[0] || e.subtype);
    },
  },

  openai: {
    label: 'OpenAI', maker: 'OpenAI', tool: 'codex', install: 'npm install -g @openai/codex',
    args: ({ first, thread, model, level }) => ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write', '--add-dir', store.home(),
      '-c', `model_reasoning_effort="${level === 'quick' ? 'low' : 'medium'}"`, ...(model ? ['--model', model] : []),
      ...(first ? ['-'] : ['resume', thread, '-'])],
    input: whole,
    read(e, out) {
      if (e.type === 'thread.started') out.thread = e.thread_id;
      if (e.type === 'item.started' && e.item?.type === 'command_execution') out.doing = activity('', { command: e.item.command });
      if (e.type === 'item.completed' && e.item?.type === 'agent_message') out.text = e.item.text;
      if (e.type === 'item.completed' && e.item?.type === 'file_change') out.doing = activity('edit', { path: e.item.changes?.[0]?.path });
      if (e.type === 'turn.completed') add(out, (e.usage?.input_tokens ?? 0) - (e.usage?.cached_input_tokens ?? 0), e.usage?.cached_input_tokens, e.usage?.output_tokens);
      if (e.type === 'turn.failed' || e.type === 'error') out.error = e.error?.message ?? e.message ?? 'It failed.';
    },
  },

  gemini: {
    label: 'Gemini', maker: 'Google', tool: 'agy', install: 'https://antigravity.google',
    args: (job) => ['-p', whole(job), '--output-format', 'stream-json', '--mode', 'accept-edits', ...(job.model ? ['--model', job.model] : ['--effort', job.level === 'quick' ? 'low' : 'medium']),
      // One plain command at a time: nothing may be chained behind an allowed one.
      '--settings', JSON.stringify({ allowNonWorkspaceAccess: false, permissions: { allow: [`command(regex:^(${commands(job.programs).map(pattern).join('|')})( [^;&|<>\`$]*)?$)`] } }),
      ...(job.first ? [] : ['--conversation', job.thread])],
    read(e, out) {
      if (e.conversation_id) out.thread = e.conversation_id;
      const step = e.step_update;
      if (step?.step_type === 'tool' && step.state === 'ACTIVE') out.doing = activity(step.tool_name, step.tool_info?.parameters);
      if (step?.usage) add(out, step.usage.input_tokens, step.usage.cache_read_tokens, step.usage.output_tokens);
      if (e.result) { out.text = e.result.response ?? ''; if (e.result.status !== 'SUCCESS') out.error = e.result.error ?? e.result.status; }
    },
  },

  copilot: {
    label: 'Copilot', maker: 'GitHub', tool: 'copilot', install: 'npm install -g @github/copilot',
    args: (job) => ['-p', whole(job), '--output-format', 'json', '--session-id', job.session, '--no-ask-user', '--disable-builtin-mcps', '--no-auto-update', ...(job.model ? ['--model', job.model] : []),
      '--available-tools', 'view,edit,create,grep,glob,powershell,bash,apply_patch', '--allow-tool', 'write', ...commands(job.programs).flatMap((c) => ['--allow-tool', `shell(${c}:*)`])],
    read(e, out) {
      if (e.type === 'tool.execution_start') out.doing = activity(e.data.toolName, e.data.arguments);
      if (e.type === 'assistant.message' && e.data.content) out.text = e.data.content;
      if (typeof e.data?.model === 'string') out.model = e.data.model;
      if (e.type === 'model.model_call_success') { const u = e.data.responseUsage ?? {}; const cached = u.prompt_tokens_details?.cached_tokens ?? 0; add(out, (u.prompt_tokens ?? 0) - cached, cached, u.completion_tokens); }
      if (e.type === 'result' && e.exitCode) out.error = 'It stopped with a fault.';
    },
  },

  free: {
    label: 'OpenCode', maker: 'Free models', tool: 'opencode', install: 'npm install -g opencode-ai', free: true,
    // --standalone, because the shared background service would use its own permissions instead of these.
    args: ({ first, thread, model, prompt }) => ['run', '--standalone', '--format', 'json', '--agent', 'swarm', '--model', model, ...(first ? [] : ['--session', thread]), '--', prompt],
    env: ({ rules, programs }) => ({ OPENCODE_CONFIG_CONTENT: JSON.stringify({
      agent: { swarm: { mode: 'primary', prompt: rules } },
      permission: { edit: 'allow', external_directory: 'deny', webfetch: 'deny', websearch: 'deny', skill: 'deny', task: 'deny', todowrite: 'deny', bash: { '*': 'deny', ...Object.fromEntries(commands(programs).flatMap((c) => [[c, 'allow'], [`${c} *`, 'allow']])) } },
    }) }),
    // The free models change often, so take one that is there today. Without --standalone this would leave a service running.
    async model() {
      const names = (await output('opencode', ['models', '--standalone'])).split(/\s+/).filter((m) => /^opencode\/.*(-free|pickle)$/.test(m));
      return names.find((m) => m.includes('deepseek')) ?? names.find((m) => m.includes('pickle')) ?? names[0];
    },
    read(e, out) {
      if (e.sessionID) out.thread = e.sessionID;
      if (e.type === 'text') out.text = e.part.text;
      if (e.type === 'tool_use') out.doing = activity(e.part.tool, e.part.state?.input);
      if (e.type === 'step_finish') { const t = e.part.tokens; out.cost += e.part.cost ?? 0; add(out, (t?.input ?? 0) + (t?.cache?.write ?? 0), t?.cache?.read, (t?.output ?? 0) + (t?.reasoning ?? 0)); }
      if (e.type === 'error') out.error = e.error?.message ?? 'It failed.';
    },
  },
};

/** Where a tool is installed. Windows cannot start npm's .cmd files directly, so what they point at is used instead. */
export function locate(tool) {
  for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).filter(Boolean)) {
    if (process.platform !== 'win32') {
      const file = path.join(dir, tool);
      try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return [file]; } catch { continue; }
    }
    if (fs.existsSync(path.join(dir, `${tool}.exe`))) return [path.join(dir, `${tool}.exe`)];
    const shim = path.join(dir, `${tool}.cmd`);
    if (!fs.existsSync(shim)) continue;
    const target = [...fs.readFileSync(shim, 'utf8').matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+\.(?:exe|m?js|cjs))"/gi)].map((m) => path.join(dir, m[1])).filter((f) => base(f).toLowerCase() !== 'node.exe').at(-1);
    if (target) return /\.exe$/i.test(target) ? [target] : [process.execPath, target];
  }
  return null;
}

let seen = null;
/** Which AIs this computer can use. Looked up again after a minute, so a new install shows up by itself. */
export function available() {
  if (!seen || Date.now() - seen.at > 60_000) seen = { at: Date.now(), list: Object.entries(AIS).map(([id, ai]) => ({ id, label: ai.label, maker: ai.maker, tool: ai.tool, install: ai.install, free: Boolean(ai.free), head: modelName({ ai: id, level: 'head' }), quick: modelName({ ai: id, level: 'quick' }), ready: Boolean(locate(ai.tool)) })) };
  return seen.list;
}

const output = (tool, args) => new Promise((resolve) => {
  const [file, ...pre] = locate(tool) ?? [tool];
  const child = spawn(file, [...pre, ...args], { windowsHide: true, timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] });
  let text = '';
  child.stdout.on('data', (d) => { text += d; });
  child.on('error', () => resolve(''));
  child.on('close', () => resolve(text));
});

/** The model an agent is meant to run on: what the user set in config.json, or else our choice for that level. */
function wished(id, level) {
  const own = store.settings().models?.[id];
  const chosen = typeof own === 'string' ? own : own?.[level] ?? (level === 'head' ? own?.strong : null);
  return chosen ?? AIS[id]?.models?.[level] ?? null;
}

/** The AI and model as people know them: "claude-haiku-5-5" is Claude Haiku 5.5. Without a known model, just the AI. */
export function modelName({ ai, level, model, wish }) {
  const label = AIS[ai]?.label ?? ai;
  const id = model ?? wish ?? wished(ai, level);
  if (!id) return label;
  const name = id.split('/').at(-1).replace(/\[.*\]$/, '').replace(/-\d{8}$/, '').replace(/^claude-/, '').replace(/(\d)-(?=\d)/g, '$1.').replace(/-/g, ' ').replace(/^gpt/, 'GPT').replace(/^./, (c) => c.toUpperCase());
  return name.toLowerCase().startsWith(label.toLowerCase()) ? name : `${label} ${name}`;
}

const chosen = new Map();
async function modelFor(id, level) {
  const wish = wished(id, level);
  if (wish || !AIS[id].model) return wish;
  if (!chosen.get(id)) chosen.set(id, await AIS[id].model());
  return chosen.get(id);
}

// Agents are sessions of their own, so nothing about a session this page may have been started from is passed on.
const cleanEnv = (session, programs) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CLAUDECODE|CLAUDE_(?!CONFIG_DIR|CODE_USE_|CODE_OAUTH_TOKEN))/i.test(key)));
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...env, [key]: `${path.join(PLUGIN, 'bin')}${path.delimiter}${env[key] ?? ''}`, SWARM_HOME: store.home(), SWARM_SESSION: session,
    ...(programs?.length && { BASH_DEFAULT_TIMEOUT_MS: '600000', BASH_MAX_TIMEOUT_MS: '3600000' }), // a render takes longer than a test
    CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1', // else Claude Code offers every agent, also the cheap ones, a far costlier model to consult
    FORCE_PROMPT_CACHING_5M: '1' }; // agents are woken within minutes, and the short cache costs Claude a third less to fill
};

/** Starts one turn of one agent. `done` resolves to { text, cost, tokens, thread, error } when it ends, with `total` instead of `cost` from a tool that counts the whole session. */
export function runTurn(job, onDoing = () => {}, onModel = () => {}) {
  const ai = AIS[job.ai];
  let child = null;
  let stopped = false;
  // Whoever gives no sign of life for this long is stuck. A render or a recording says nothing for much longer than a test.
  const patience = job.patience ?? (job.programs?.length ? 65 : 12) * 60_000;
  let timer = null;
  const out = { text: '', cost: 0, tokens: { in: 0, cached: 0, out: 0 }, thread: job.thread ?? null, model: null, error: null, doing: null };
  const done = (async () => {
    const found = locate(ai.tool);
    if (!found) return { ...out, error: `${ai.label} is not installed on this computer (${ai.install}).` };
    const full = { ...job, model: job.wish ?? await modelFor(job.ai, job.level) };
    if (stopped) return out;
    if (full.model && !ai.models) onModel(full.model); // Claude says itself which one answers
    const [file, ...pre] = found;
    child = spawn(file, [...pre, ...ai.args(full)], { cwd: job.folder, env: { ...cleanEnv(job.session, job.programs), ...ai.env?.(full) }, windowsHide: true });
    return new Promise((resolve) => {
      let rest = '';
      let complaint = '';
      const alive = () => { clearTimeout(timer); timer = setTimeout(() => { late = true; kill(); }, patience); };
      let late = false;
      alive();
      const take = (text) => { try { const { doing, model } = out; ai.read(JSON.parse(text), out); if (out.doing !== doing) onDoing(out.doing); if (out.model !== model) onModel(out.model); } catch { /* not an event */ } };
      child.stdout.setEncoding('utf8').on('data', (data) => { alive(); const lines = (rest + data).split('\n'); rest = lines.pop(); lines.forEach(take); });
      child.stderr.setEncoding('utf8').on('data', (data) => { complaint = (complaint + data).slice(-600); });
      child.on('error', (error) => { clearTimeout(timer); resolve({ ...out, error: error.message }); });
      child.on('close', (code) => {
        clearTimeout(timer);
        take(rest);
        if (late) return resolve({ ...out, error: `It gave no sign of life for ${Math.round(patience / 60_000)} minutes, so it was stopped.` });
        // An error that the tool recovered from does not count once it has ended well with an answer.
        const failed = out.error && (code || !out.text) ? out.error : code && !out.text ? complaint.trim() || `It ended without an answer (code ${code}).` : null;
        resolve({ ...out, error: failed && failed.replace(/\s+/g, ' ').slice(0, 280) });
      });
      child.stdin.on('error', () => {});
      child.stdin.end(ai.input?.(full) ?? '');
    });
  })();
  function kill() {
    if (!child?.pid) return;
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
    else child.kill();
  }
  const stop = () => { stopped = true; kill(); };
  return { done, stop };
}
