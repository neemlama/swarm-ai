// Shows the code behind a message: the changed lines first, the whole file when asked.

const WORDS = new Set(('abstract and as async await bool boolean break case catch class const continue def default defer del delete do elif else enum export extends '
  + 'extern false False final finally fn for from func function global go goto if impl implements import in instanceof int interface is lambda let match mod module mut namespace new nil '
  + 'none None not null of or package pass private protected pub public raise return select self static string struct super switch this throw throws trait true True try type typeof '
  + 'undefined union unsafe use using var void when where while with yield').split(' '));
const PIECES = /(\/\/.*|\/\*.*?(?:\*\/|$)|^\s*\*.*|(?<![\w&])#(?![0-9a-fA-F]{3,8}\b)\s.*|<!--.*?(?:-->|$))|("(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`(?:\\.|[^`\\])*`?)|(\b\d[\w.]*\b|#[0-9a-fA-F]{3,8}\b)|([A-Za-z_$][\w$]*)/g;

function colourIn(text, plain) {
  if (plain || text.length > 2000) return [text];
  const out = [];
  let from = 0;
  for (const match of text.matchAll(PIECES)) {
    const kind = match[1] ? 'note' : match[2] ? 'text' : match[3] ? 'number' : WORDS.has(match[4]) ? 'word' : null;
    if (!kind) continue;
    out.push(text.slice(from, match.index), Object.assign(document.createElement('span'), { className: kind, textContent: match[0] }));
    from = match.index + match[0].length;
  }
  return [...out, text.slice(from)].filter((part) => part !== '');
}

const SIGNS = { ' ': '', '+': '+', '-': '\u2212' };
const PROSE = /\.(md|txt|csv|log|lock)$|^[^.]+$/i;
const WHY = { private: 'Not shown, because files like this usually hold passwords or keys.', big: 'Not shown, because the file is very large.', binary: 'Not shown, because this is not a text file.' };

function row(line, plain) {
  const node = document.createElement('div');
  node.className = `row ${line.t === '+' ? 'added' : line.t === '-' ? 'removed' : ''}`;
  const cell = (className, content) => { const c = document.createElement('span'); c.className = className; c.append(...[content].flat()); return c; };
  node.append(cell('no', String(line.b ?? line.a)), cell('mark', SIGNS[line.t]), cell('code', colourIn(line.s, plain)));
  return node;
}

/** One file: its changed lines with a little around them, or every line when `whole` is set. */
export function sheet(file, whole) {
  const box = document.createElement('div');
  if (file.hidden) { box.className = 'why'; box.textContent = WHY[file.hidden]; return box; }
  box.className = 'sheet';
  box.tabIndex = 0;
  const rows = document.createElement('div');
  rows.className = 'rows';
  const plain = PROSE.test(file.name.split('/').at(-1));
  const near = new Set();
  file.rows.forEach((line, i) => { if (line.t !== ' ') for (let j = i - 3; j <= i + 3; j++) near.add(j); });
  for (let i = 0; i < file.rows.length;) {
    if (whole || near.has(i)) { rows.append(row(file.rows[i++], plain)); continue; }
    let end = i;
    while (end < file.rows.length && !near.has(end)) end++;
    const hidden = file.rows.slice(i, end);
    const more = Object.assign(document.createElement('button'), { type: 'button', className: 'fold', textContent: `Show ${hidden.length} unchanged line${hidden.length === 1 ? '' : 's'}` });
    more.addEventListener('click', () => { more.replaceWith(...hidden.map((line) => row(line, plain))); box.focus(); });
    rows.append(more);
    i = end;
  }
  if (!file.rows.length) rows.append(Object.assign(document.createElement('div'), { className: 'why', textContent: 'This file is empty.' }));
  box.append(rows);
  return box;
}
