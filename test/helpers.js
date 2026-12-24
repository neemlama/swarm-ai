import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

/** Gives a test file its own empty Swarm AI, and removes it afterwards. */
export function freshHome(after) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-test-'));
  process.env.SWARM_HOME = home;
  after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }));
  return home;
}

/** Runs the real command line, as a session would. */
export function run(session, args, { input = '', env = {}, cwd } = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CLAUDE')));
  const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...clean, ...(session && { CLAUDE_CODE_SESSION_ID: session }), ...env } });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  return Object.assign(new Promise((resolve) => child.on('close', (code) => resolve({ code, out, err }))), { child });
}

export const hook = (session, event, extra = {}) => run(session, ['hook', event], {
  input: JSON.stringify({ session_id: session, cwd: process.cwd(), ...extra }), env: { SWARM_DEBUG: '1' },
});
export const context = (result) => (result.out ? JSON.parse(result.out).hookSpecificOutput.additionalContext : '');
