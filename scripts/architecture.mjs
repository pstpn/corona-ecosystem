// Public and offline diagrams share the same coordinates and text.
import fs from 'node:fs';
import { halo, pearl } from './mark.mjs';

const icons = {
  apps: 'M3 5h23v17H3zM1 26h21M25 14h10v16H25zM29 26h2',
  local: 'M2 12Q18-2 34 12M7 18Q18 8 29 18M12 24Q18 19 24 24M17 29h2',
  code: 'M11 7 2 16l9 9m14-18 9 9-9 9M21 3l-6 26',
  lock: 'M6 14h24v16H6zM10 14V9a8 8 0 0 1 16 0v5M18 20v4',
  db: 'M3 7a15 5 0 0 0 30 0 15 5 0 0 0-30 0v18a15 5 0 0 0 30 0V7M3 16a15 5 0 0 0 30 0',
  file: 'M2 7h13l4 4h15v18H2zM2 16h32',
  book: 'M3 5h9q6 0 6 5q0-5 6-5h9v22h-9q-6 0-6 4q0-4-6-4H3zM18 10v19',
  sound: 'M4 13v7M11 7v19M18 2v29M25 8v17M32 13v7',
  volume: 'M3 15 9 4h18l6 11v13H3zM3 15h30M24 22h3',
};

function diagram(lang, dark) {
  const t = (en, ru) => (lang === 'ru' ? ru : en);
  const ink = dark ? '#f3f5fc' : '#121923';
  const sub = dark ? '#b5c0d0' : '#435163';
  const line = dark ? '#39404e' : '#cdd5e0';
  const bg = dark ? '#0d0f15' : '#f8fafc';
  const paper = dark ? '#151923' : '#ffffff';
  const edge = dark ? pearl.beam : '#8390a7';
  const blue = dark ? '#86cffe' : '#165e9b';
  const green = dark ? '#68dfb4' : '#006848';
  const rose = dark ? '#ffa6c3' : '#a03659';
  const iris = dark ? '#b3bdff' : '#40529f';
  const parts = [];
  const text = (x, y, label, size = 22, color = sub, weight = 450, align = 'start', mono = false) => {
    const font = mono ? 'Menlo,Consolas,monospace' : 'Helvetica Neue,Arial,sans-serif';
    const value = label.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    parts.push(
      `<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="${align}">${value}</text>`
    );
  };
  const rect = (x, y, w, h, stroke = line, fill = paper, r = 14) =>
    parts.push(
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/>`
    );
  const stroke = (d, color = line, width = 1.6, dash = '') =>
    parts.push(
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="${dash || 'none'}"/>`
    );
  const title = (x, y, label, icon, color) => {
    parts.push(`<g transform="translate(${x} ${y - 27})">`);
    stroke(icons[icon], color, 2.7);
    parts.push('</g>');
    text(x + 52, y, label, 26, ink, 650);
  };
  const arrow = (x1, x2, y, label, color, both = false, dash = '') => {
    const dir = x1 < x2 ? 1 : -1;
    stroke(`M${x1} ${y}H${x2}`, color, 2.2, dash);
    const head = (x, q) => stroke(`M${x - q * 10} ${y - 6}l${q * 10} 6 ${-q * 10} 6`, color, 2.6);
    head(x2, dir);
    if (both) head(x1, -dir);
    text((x1 + x2) / 2, y - 14, label, 19, color, 550, 'middle', true);
  };
  const rule = (x, y, length) => stroke(`M${x} ${y}h${length}`);
  const mid = (y, heading, first, second) => {
    text(586, y, heading, 25, ink, 640);
    text(586, y + 35, first);
    if (second) text(586, y + 65, second);
  };
  const heading = t('System architecture', 'Архитектура системы');
  parts.push(halo(78, 66, 29, dark ? undefined : (i) => (i < 8 ? pearl.beam : pearl.ink)));
  text(122, 79, 'Corona', 41, ink, 690);
  stroke('M288 40v52', line, 2);
  text(319, 79, heading, 36, ink, 570);
  text(1512, 75, 'HTTP API v1', 21, sub, 500, 'end', true);
  rule(48, 126, 1464);

  text(48, 178, t('Clients and services', 'Клиенты и сервисы'), 24, sub, 600);
  text(558, 178, t('Host', 'Сервер'), 24, sub, 600);
  text(1164, 178, t('Persistent storage', 'Данные на диске'), 24, sub, 600);

  rect(48, 206, 348, 166);
  title(72, 257, t('Applications', 'Приложения'), 'apps', blue);
  text(72, 302, t('Browser, Mac, iOS, Android', 'Браузер, Mac, iOS, Android'));
  text(72, 339, t('Accounts on this server', 'Аккаунты этого сервера'));
  rect(558, 206, 444, 166);
  title(586, 257, t('HTTPS endpoint', 'Вход по HTTPS'), 'lock', blue);
  text(586, 302, t('Caddy or an existing proxy', 'Caddy или ваш обратный прокси'));
  text(586, 339, t('TLS can also end at Corona', 'Возможен прямой доступ с TLS'));
  arrow(396, 555, 266, 'HTTPS', blue);
  arrow(558, 399, 340, 'JSON · SSE', blue, false, '6 6');
  stroke('M780 372v63m-6-10 6 10 6-10', blue, 2.3);
  text(802, 412, ':7474', 19, blue, 550, 'start', true);

  rect(48, 438, 348, 224);
  title(72, 490, t('Local access', 'Локальный доступ'), 'local', blue);
  text(72, 534, t('On the host computer', 'На этом компьютере'));
  text(72, 569, '127.0.0.1:7474', 21, blue, 520, 'start', true);
  rule(72, 590, 300);
  text(72, 630, t('Nearby via Wi-Fi', 'По Wi-Fi с приглашением'));
  arrow(399, 555, 527, 'HTTP', blue, true);
  stroke('M399 628h33q12 0 12-12v-21q0-12 12-12h99m-10-6 10 6-10 6M409 622l-10 6 10 6', blue, 2.2);
  text(504, 568, 'TLS', 19, blue, 550, 'middle', true);

  rect(48, 704, 348, 408);
  title(72, 755, t('Integrations', 'Интеграции'), 'code', rose);
  text(72, 803, 'GitHub', 24, ink, 600);
  text(72, 837, t('Signed webhook', 'Подписанный вебхук'));
  rule(72, 864, 300);
  text(72, 909, t('Calendar', 'Календарь'), 24, ink, 600);
  text(72, 943, t('Read-only subscription', 'Подписка на события'));
  rule(72, 970, 300);
  text(72, 1015, 'MCP · stdio', 24, ink, 600);
  text(72, 1049, t('Read-only connector', 'Доступ на чтение'));
  text(72, 1083, 'corona mcp', 20, rose, 530, 'start', true);
  // All three integrations enter the HTTP API, independently of call signaling.
  stroke('M492 1043V642q0-13 13-13h50m-10-6 10 6-10 6', rose, 2.2);
  arrow(396, 490, 824, 'POST', rose);
  arrow(492, 399, 930, 'ICS', rose);
  arrow(399, 490, 1043, 'JSON', rose, true);
  text(478, 682, 'HTTPS', 18, rose, 520, 'end', true);

  rect(558, 438, 444, 674, edge);
  text(586, 490, t('Corona server', 'Сервер Corona'), 30, ink, 680);
  text(974, 489, 'Go', 23, sub, 500, 'end', true);
  rule(586, 516, 388);
  mid(
    554,
    '/api/v1',
    t('Sessions and space membership', 'Сеансы и доступ к группе'),
    t('Chat, files, events and invitations', 'Чат, файлы, встречи и приглашения')
  );
  rule(586, 643, 388);
  mid(
    683,
    t('Embedded web client', 'Встроенные файлы'),
    t('Web app, guide and API reference', 'Веб-приложение, справка и API'),
    '/docs    /openapi.json'
  );
  rule(586, 774, 388);
  mid(
    813,
    t('Search in memory', 'Поиск в памяти'),
    'Rust · WebAssembly · wazero',
    t('Configurable index cache', 'Настраиваемый кеш индексов')
  );
  rule(586, 903, 388);
  mid(943, t('Live updates', 'Обновления'), t('Web clients subscribe to /watch', 'События через /watch'));
  rule(586, 1002, 388);
  mid(
    1042,
    t('Call signaling', 'Подключение к звонку'),
    t('Participants, SDP and ICE', 'Участники, SDP и ICE')
  );

  rect(1164, 206, 348, 166);
  title(1188, 257, t('Data directory', 'Папка данных'), 'volume', green);
  text(1188, 302, t('One active server', 'Один активный сервер'));
  text(1188, 339, t('Path set with -data', 'Путь задаёт параметр -data'));
  rect(1164, 438, 348, 224);
  title(1188, 490, 'SQLite · WAL', 'db', green);
  text(1188, 535, 'corona.db', 21, green, 520, 'start', true);
  text(1188, 574, t('Accounts and messages', 'Аккаунты и переписка'));
  text(1188, 610, t('File metadata and events', 'Метаданные и встречи'));
  arrow(1005, 1161, 569, 'SQL', green, true);
  rect(1164, 704, 348, 152);
  title(1188, 755, 'objects/', 'file', green);
  text(1188, 798, t('Original uploads', 'Исходные файлы'));
  text(1188, 830, t('Up to 64 MiB per file', 'До 64 МиБ на файл'));
  stroke('M1005 620h66q12 0 12 12v54m0 44v38q0 12 12 12h66m-10-6 10 6-10 6M1015 614l-10 6 10 6', green, 2.2);
  text(1083, 715, t('File I/O', 'Файлы'), 19, green, 520, 'middle', true);
  rect(1164, 898, 348, 214);
  title(1188, 949, 'search/', 'book', green);
  text(1188, 994, t('Optional training phrases', 'Фразы для обучения'));
  text(1188, 1032, t('One text file per space', 'Один файл на группу'));
  text(1188, 1073, t('Index rebuilt in memory', 'Индекс хранится в памяти'));
  stroke('M1164 978h-79q-12 0-12-12V873q0-12-12-12h-56m10-6-10 6 10 6', green, 2.2, '6 6');
  text(1083, 839, t('Read', 'Чтение'), 18, green, 550, 'middle', true);

  rule(48, 1162, 1464);
  text(48, 1218, t('Audio and video', 'Звук и видео'), 28, ink, 640);
  text(1512, 1216, t('Up to six participants per call', 'До шести участников в звонке'), 22, sub, 450, 'end');
  rect(48, 1253, 288, 104);
  rect(1224, 1253, 288, 104);
  title(78, 1314, t('Device A', 'Устройство A'), 'sound', iris);
  title(1254, 1314, t('Device B', 'Устройство Б'), 'sound', iris);
  arrow(
    339,
    1221,
    1304,
    t('Direct WebRTC · encrypted media', 'WebRTC напрямую · зашифрованные потоки'),
    iris,
    true
  );
  rect(590, 1362, 380, 66, iris);
  text(780, 1404, t('Optional TURN relay', 'Ретранслятор TURN'), 23, ink, 590, 'middle');
  stroke('M192 1357v24q0 14 14 14h381M1368 1357v24q0 14-14 14H973', iris, 2.2, '7 7');
  stroke('M577 1389l10 6-10 6M983 1389l-10 6 10 6M186 1369l6-10 6 10M1362 1369l6-10 6 10', iris, 2.5);
  const desc = t(
    'Devices use one HTTP API. The server stores data in SQLite and an objects directory. Call media travels directly or through TURN.',
    'Клиенты обращаются к одному API. Сервер хранит базу SQLite и файлы на диске. Медиа передаются напрямую или через TURN.'
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1560" height="1480" viewBox="0 0 1560 1480" role="img" aria-labelledby="title description" xml:lang="${lang}">
<title id="title">Corona · ${heading}</title>
<desc id="description">${desc}</desc>
<rect width="1560" height="1480" fill="${bg}"/>
${parts.join('\n')}
</svg>\n`;
}

for (const dark of [false, true])
  for (const lang of ['en', 'ru']) {
    const file = 'architecture' + (lang === 'ru' ? '.ru' : '') + (dark ? '.dark' : '') + '.svg';
    const url = new URL('../docs/' + file, import.meta.url);
    const body = diagram(lang, dark);
    if (process.argv.includes('--check')) {
      if (fs.readFileSync(url, 'utf8') !== body)
        throw Error('Refresh ' + file + ' with node scripts/architecture.mjs');
    } else fs.writeFileSync(url, body);
  }
