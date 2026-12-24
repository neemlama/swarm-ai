// Looks over what agents made, without asking any AI: a program costs nothing and does not imagine things.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { canonical } from './store.js';

const run = (file, args) => new Promise((done) => execFile(file, args, { timeout: 15_000, windowsHide: true }, (error, _, complaint) => done({ failed: Boolean(error), missing: error?.code === 'ENOENT', text: String(complaint) })));
const reason = (text) => text.split('\n').map((l) => l.trim()).filter((l) => /^\w*(Error|Exception)\b/.test(l)).at(-1) ?? 'it cannot be read';

async function script(file, text) {
  let error = null;
  try { new vm.Script(text); return null; } catch (e) { error = e.message; }
  if (/^\s*(import|export)\b|\bawait\b|import\.meta/m.test(text)) { // a module, which only Node itself can check
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-check-'));
    const copy = path.join(dir, 'check.mjs');
    fs.writeFileSync(copy, text);
    const { failed, text: said } = await run(process.execPath, ['--check', copy]);
    fs.rmSync(dir, { recursive: true, force: true });
    if (!failed) return null;
    error = reason(said).replace(/^SyntaxError:\s*/, '');
  }
  return /Unexpected token '<'/.test(error) ? null : `does not run: ${error}`; // JSX is for a build tool to judge
}

const TEMPLATE = /\{\{|\{%|<%|\$\{|<\?/;
function page(file, text, folder, planned) {
  const wrong = [];
  const ids = new Set([...text.matchAll(/\b(?:id|name)\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]));
  const css = /\.css$/i.test(file);
  const links = css ? [...text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)] : [...text.replace(/<script\b[\s\S]*?<\/script>/gi, (s) => s.split('>')[0] + '>').matchAll(/<[a-z][^>]*?\s(?:src|href)\s*=\s*["']([^"']*)["']/gi)];
  for (const [, link] of links) {
    if (TEMPLATE.test(link) || /^(\w[\w+.-]*:|\/\/)/.test(link)) continue;
    const [where, part] = link.split('#');
    if (!where) { if (part && !css && !ids.has(decodeURIComponent(part)) && part !== 'top') wrong.push(`a link goes to #${part}, which is not on the page`); continue; }
    const name = decodeURIComponent(where.split('?')[0]);
    const places = name.startsWith('/') ? ['', 'public', 'static', 'src'].map((d) => path.join(folder, d, name)) : [path.resolve(path.dirname(file), name)];
    if (!places.some((p) => fs.existsSync(p) || planned.has(canonical(p)))) wrong.push(`uses ${name}, which does not exist`);
  }
  return [...new Set(wrong)];
}

/** What is plainly wrong with these files, in words. `planned` are files that somebody else is still to make. */
export async function faults(folder, files, planned = new Set()) {
  const all = await Promise.all(files.slice(0, 60).map(async (file) => {
    let text;
    try { if (fs.statSync(file).size > 2_000_000) return []; text = fs.readFileSync(file, 'utf8'); } catch { return []; }
    const kind = file.split('.').at(-1).toLowerCase();
    let wrong = [];
    try {
      if (kind === 'json' && !/(tsconfig|jsconfig|\.vscode|devcontainer)/i.test(file)) { try { JSON.parse(text); } catch (e) { wrong = [`is not valid JSON: ${e.message}`]; } }
      else if (['js', 'mjs', 'cjs'].includes(kind)) wrong = [await script(file, text)];
      else if (['html', 'htm', 'css'].includes(kind)) wrong = page(file, text, folder, planned);
      else if (kind === 'py') { const said = await run('python', ['-I', '-c', 'import ast,sys;ast.parse(open(sys.argv[1],encoding="utf-8").read())', file]); wrong = [said.failed && !said.missing && /SyntaxError|IndentationError|TabError/.test(said.text) && `does not run: ${reason(said.text)}`]; }
    } catch { return []; } // a check that trips over a strange file says nothing about it
    return wrong.filter(Boolean).map((w) => `${path.relative(folder, file).replaceAll('\\', '/')} ${w}`);
  }));
  return all.flat().slice(0, 12);
}

/** Runs the user's own test command. `done` gives whether it passed and the end of what it said. */
export function runCheck(command, folder, { minutes = 10 } = {}) {
  const child = spawn(command, { cwd: folder, shell: true, windowsHide: true, env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  let late = false;
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d) => { text = (text + d).slice(-200_000); });
  const stop = () => { if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill()); else child.kill(); };
  const timer = setTimeout(() => { late = true; stop(); }, minutes * 60_000);
  const done = new Promise((finish) => {
    const end = (ok) => { clearTimeout(timer); finish({ ok, text: late ? `It was stopped after ${minutes} minutes.\n${gist(text)}` : gist(text) }); };
    child.on('error', (error) => { text += error.message; end(false); });
    child.on('close', (code) => end(code === 0 && !late));
  });
  return { done, stop };
}

/** The lines of a test report that say what failed, since whoever reads it pays for every line. */
function gist(text) {
  const lines = text.replace(/\u001b\[[\d;]*m/g, '').split(/\r?\n/).filter((l) => l.trim() && !/^\s*(✔|✓|ok \d|PASS\b)/.test(l));
  const telling = lines.map((l, i) => (/\b(fail(ed|ing|ure)?|error|expected|actual|assert\w*|not ok)\b|✖|✕|×/i.test(l) ? i : -1)).filter((i) => i >= 0);
  const keep = new Set(telling.slice(0, 14).flatMap((i) => [i, i + 1, i + 2]));
  const picked = telling.length ? lines.filter((_, i) => keep.has(i)) : lines.slice(-12);
  return picked.join('\n').slice(0, 2400);
}
