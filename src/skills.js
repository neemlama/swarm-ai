// Skills are ready-made guides that Claude Code keeps on this computer. An agent starts without them, because loading
// them all is expensive, but the head can hand one agent the one guide its job needs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const folder = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'skills');

export function skills() {
  let names;
  try { names = fs.readdirSync(folder()); } catch { return []; }
  return names.flatMap((name) => {
    const file = path.join(folder(), name, 'SKILL.md');
    let head;
    try { head = fs.readFileSync(file, 'utf8').slice(0, 4000); } catch { return []; }
    const about = head.match(/^description:\s*[>|]?-?\s*["']?([\s\S]*?)["']?\s*(?:\n[\w-]+:|\n---)/m)?.[1] ?? '';
    return [{ name, file: file.replaceAll('\\', '/'), about: about.replace(/\s+/g, ' ').trim() }];
  });
}

/** The skills whose name or description has every one of these words. */
export function findSkills(words) {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  return skills().filter((s) => wanted.every((w) => `${s.name} ${s.about}`.toLowerCase().includes(w)));
}
