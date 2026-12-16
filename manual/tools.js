'use strict';
const sourceRoot = 'https://github.com/pstpn/corona-ecosystem';
const sectionIds = {
  start: ['join', 'demo', 'host', 'shortcuts'],
  install: ['browser', 'mac', 'mobile', 'portable', 'verify'],
  host: ['prepare', 'compose', 'systemd', 'proxy', 'first', 'operations'],
  structure: ['entry', 'message', 'disk', 'database', 'memory', 'media', 'services', 'capacity'],
  connect: ['calendar', 'github', 'access', 'mcp', 'tools', 'revoke'],
  spaces: ['switch', 'invite', 'direct', 'members'],
  chat: ['channels', 'send', 'reply', 'attach', 'event', 'edit'],
  drive: ['upload', 'find', 'share', 'delete'],
  events: ['create', 'respond', 'share', 'calendar', 'edit'],
  calls: ['join', 'controls', 'screen', 'devices', 'quality'],
  search: ['matches', 'related', 'files', 'guide'],
  account: ['profile', 'alerts', 'devices', 'password'],
  relay: ['routes', 'relay', 'external', 'budgets', 'adapt'],
  index: ['index', 'routing', 'phrases', 'limits'],
  data: ['invite', 'wifi', 'network', 'export', 'backups', 'restore', 'mac'],
  protocol: [
    'status',
    'identity',
    'spaces',
    'retry',
    'sync',
    'search',
    'signaling',
    'pairing',
    'local',
    'connections',
    'sources',
  ],
  checks: ['video', 'audio', 'recovery', 'ranking', 'search', 'tasks', 'reproduce'],
  release: ['changes', 'upgrade', 'downloads'],
};
function tag(name, cls = '', text) {
  const node = document.createElement(name);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
function action(text, handler, cls = '') {
  const b = tag('button', cls, text);
  b.type = 'button';
  b.onclick = handler;
  return b;
}
function hint(b, title) {
  b.title = title;
  b.setAttribute('aria-label', title);
  return b;
}
function anchor(title, href, cls = '') {
  const a = tag('a', cls, title);
  a.href = href;
  if (href.startsWith('https://')) {
    a.target = '_blank';
    a.rel = 'noreferrer';
  }
  return a;
}
function localLink(title, path, cls = '') {
  return anchor(title, '#' + language + '/' + path, cls);
}
function fileLink(file, title = file) {
  const link = anchor(title, sourceRoot + '/blob/main/' + file, 'file-link');
  link.append(symbol('external'));
  return link;
}
let toastTimer;
function notify(text) {
  const el = one('#feedback');
  clearTimeout(toastTimer);
  el.textContent = text;
  toastTimer = setTimeout(() => el.replaceChildren(), 2100);
}
async function clipboard(text, button) {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const field = tag('textarea', 'copy-buffer');
    field.value = text;
    field.readOnly = true;
    document.body.append(field);
    field.select();
    try {
      ok = document.execCommand('copy');
    } catch {}
    field.remove();
    button?.focus({ preventScroll: true });
  }
  if (!ok) {
    window.prompt(choose('Copy this text', 'Скопируйте текст'), text);
    return;
  }
  if (button) {
    clearTimeout(button.flash);
    button.classList.add('copied');
    button.flash = setTimeout(() => button.classList.remove('copied'), 1550);
  }
  one('#announced').replaceChildren(document.createTextNode(choose('Copied', 'Скопировано')));
}
function copyButton(get, label, iconOnly = false) {
  const b = hint(
    action('', () => clipboard(get(), b), 'copy'),
    label
  );
  b.append(symbol('copy'), symbol('checks'));
  if (!iconOnly) b.append(label);
  return b;
}
function permalink(path) {
  const u = new URL(location.href);
  u.search = '';
  u.hash = language + '/' + path;
  // Use the published guide for a portable link without exposing local paths.
  return location.protocol === 'file:' ? 'https://pstpn.github.io/corona-ecosystem/' + u.hash : u.href;
}
function headingActions(key, lang) {
  const box = tag('span', 'heading-tools');
  const link = hint(
    anchor('#', '#' + lang + '/' + key, 'hash'),
    lang === 'ru' ? 'Скопировать ссылку' : 'Copy section link'
  );
  link.append(symbol('checks'));
  link.onclick = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (!/^(api|trace)\//.test(key)) {
      history.replaceState(null, '', link.hash);
      lastGuide = key;
      one('#guide-mode').href = link.hash;
      one('#language').href = '#' + choose('ru', 'en') + '/' + key;
    }
    const view = one('.sequence')?.dataset.view;
    const fragment =
      key.startsWith('trace/') && ['timeline', 'details'].includes(view) ? key + '/' + view : key;
    clipboard(permalink(fragment || key), link);
  };
  box.append(link);
  return box;
}
// All code fragments, including user-edited JSON, are rendered as text nodes.
function colorCode(el, source, kind = 'sh') {
  const scanner =
    /(#[^\n]*|\/\/(?=\s)[^\n]*)|("(?:[^"\\]|\\.)*"|'[^'\n]*')|(\$\{?[A-Z_][A-Z_0-9]*\}?|https?:\/\/[^\s'"]+)|((?:^|\s)--?[\w-]+)|(\b(?:false|true|null|const|await|func|let|import|return|var|if|package|defer|new|throw|export)\b|\b\d+(?:\.\d+)?\b)|((?:^|(?<=\s))(?:\.\/corona|\.\\corona\.exe|corona|go|curl|fetch|docker|sudo|bash|node|git)(?=[ (\n]|$))/gm;
  const nodes = document.createDocumentFragment();
  let end = 0;
  for (const m of source.matchAll(scanner)) {
    if (m.index > end) nodes.append(source.slice(end, m.index));
    let cls = ['comment', 'string', 'variable', 'option', 'keyword', 'command'][
      m.slice(1).findIndex(Boolean)
    ];
    if (cls === 'string' && /^\s*:/.test(source.slice(m.index + m[0].length))) cls = 'field';
    nodes.append(tag('span', 'syn-' + cls, m[0]));
    end = m.index + m[0].length;
  }
  nodes.append(source.slice(end));
  el.replaceChildren(nodes);
  el.dataset.language = kind;
}
function switcher(variants, selected, change, label) {
  const group = tag('div', 'variants');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  for (const [id, title] of variants) {
    const b = action(title, () => {
      const old = one('[aria-pressed=true]', group);
      if (b === old) return;
      const before = old?.getBoundingClientRect();
      for (const other of group.children) {
        other.setAttribute('aria-pressed', String(b === other));
        other.tabIndex = b === other ? 0 : -1;
      }
      change(id);
      if (
        group.closest('.code-head') &&
        before?.width &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        const after = b.getBoundingClientRect();
        const stroke = one('.active-stroke', b);
        if (stroke?.animate && after.width)
          stroke.animate(
            [
              {
                transform:
                  'translateX(' +
                  (before.left - after.left) +
                  'px) scaleX(' +
                  before.width / after.width +
                  ')',
              },
              { transform: 'none' },
            ],
            { duration: 155, easing: 'cubic-bezier(.15,.7,.25,1)' }
          );
      }
    });
    b.append(tag('i', 'active-stroke'));
    b.tabIndex = id === selected ? 0 : -1;
    b.dataset.variant = id;
    b.setAttribute('aria-pressed', String(id === selected));
    group.append(b);
  }
  group.onkeydown = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || !['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key))
      return;
    const list = [...group.children],
      i = list.indexOf(e.target);
    if (i === -1) return;
    e.preventDefault();
    const idx =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? list.length - 1
          : (i + list.length + (e.key === 'ArrowRight' ? 1 : -1)) % list.length;
    list[idx].focus({ preventScroll: true });
    list[idx].click();
  };
  return group;
}
function terminal(pre, lang, demo) {
  const code = one('code', pre);
  const raw = code.textContent.trimEnd();
  const kind = code.className.replace('language-', '') || 'sh';
  const en = lang === 'en';
  const bar = tag('div', 'code-head');
  const copy = copyButton(() => code.textContent, en ? 'Copy' : 'Копировать', demo);
  const name = tag('b', '', { sh: 'Shell', ps1: 'PowerShell', json: 'JSON' }[kind] || kind);
  if (kind === 'sh') name.prepend(symbol('prompt'));
  pre.classList.add('terminal');
  pre.before(bar);
  const frame = tag('div', 'code-box');
  bar.before(frame);
  frame.append(bar, pre);
  if (demo) {
    const foot = tag('div', 'command-note');
    const details = tag('details', 'terminal-result');
    const summary = tag('summary', '', en ? 'Expected output' : 'Вывод команды');
    details.append(
      summary,
      tag(
        'code',
        '',
        'Corona ' +
          one('.release').textContent.slice(1) +
          ' at http://127.0.0.1:7474\nTemporary demonstration. Data is discarded on exit.'
      )
    );
    const variants = [
      ['unix', 'macOS / Linux'],
      ['win', 'Windows'],
      ['go', en ? 'Source' : 'Исходники'],
    ];
    const pref = prefers('example-os', /Win/.test(navigator.platform) ? 'win' : 'unix');
    const initial = variants.some(([key]) => key === pref) ? pref : 'unix';
    const select = (key) => {
      const cmds = {
        unix: raw,
        win: raw.replace('./corona', '.\\corona.exe'),
        go: raw.replace('./corona', 'go run .'),
      };
      colorCode(code, cmds[key], key === 'win' ? 'ps1' : 'sh');
      foot.textContent =
        key === 'go'
          ? en
            ? 'Go 1.26 · From the repository root'
            : 'Go 1.26 · Из корня репозитория'
          : key === 'win'
            ? 'PowerShell'
            : 'Shell';
      frame.dataset.platform = key;
      original.hidden = key === 'go';
      alt.hidden = key !== 'go';
    };
    const alt = tag('p');
    alt.append(en ? 'Install Go 1.26, then run this in the ' : 'Установите Go 1.26 и выполните команду в ');
    alt.append(anchor(en ? 'repository root' : 'корне репозитория', sourceRoot), '.');
    frame.before(alt);
    const original = alt.previousElementSibling;
    bar.append(
      switcher(
        variants,
        initial,
        (key) => {
          save('example-os', key);
          select(key);
          const other = one(
            'article[data-slug=start]:not([lang="' + lang + '"]) .variants [data-variant="' + key + '"]'
          );
          if (other?.getAttribute('aria-pressed') === 'false') other.click();
        },
        en ? 'Environment' : 'Среда запуска'
      ),
      copy
    );
    pre.after(details);
    summary.append(foot);
    select(initial);
    const fallback = frame.nextElementSibling;
    if (fallback?.textContent.includes('PowerShell')) fallback.remove();
  } else {
    colorCode(code, raw, kind);
    bar.append(name, copy);
  }
}

function buildIndex(lines) {
  engine ??= new WebAssembly.Module(Uint8Array.from(atob(one('#index').textContent), (s) => s.charCodeAt(0)));
  const api = new WebAssembly.Instance(engine).exports;
  const write = (text) => {
    const bytes = new TextEncoder().encode(text);
    const p = api.reserve(bytes.length);
    new Uint8Array(api.memory.buffer, p, bytes.length).set(bytes);
  };
  write(lines.join('\n') + '\n');
  if (api.build(0) !== lines.length) throw Error('Document count');
  return (q, kind, related) => {
    write(q);
    const pointer = api.find(kind, Number(related));
    const v = new DataView(api.memory.buffer, pointer);
    const read = (n) => v.getUint32(n * 4, true);
    const hits = Array.from({ length: Math.min(read(3), 48) }, (_, i) => ({
      row: read(5 + 4 * i),
      related: !read(6 + 4 * i),
      score: read(7 + 4 * i) / 10000,
      cosine: read(8 + 4 * i) / 10000,
    }));
    return {
      hits,
      total: read(2),
      coverage: { shards: read(0), probed: read(1), sets: read(4), source: 'content', limited: false },
    };
  };
}
