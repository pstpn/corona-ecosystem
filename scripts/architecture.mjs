// Public architecture plate. The direction of each arrow names a specific exchange.
import fs from 'node:fs';
import { halo } from './mark.mjs';
for (const dark of [false, true])
  for (const ru of [false, true]) {
    const t = (en, localized) => (ru ? localized : en);
    const ink = dark ? '#f5f5fb' : '#171924',
      sub = dark ? '#bbbcc9' : '#525664',
      bg = dark ? '#101015' : '#fcfcff',
      line = dark ? '#42434f' : '#cbd2db',
      paper = dark ? '#18191f' : '#fff';
    const blue = dark ? '#7ccaff' : '#1964a2',
      green = dark ? '#64e4b7' : '#087350',
      pink = dark ? '#ffa0c9' : '#ae326a',
      violet = dark ? '#bc9aff' : '#693dca';
    const text = (x, y, s, size = 24, color = ink, weight = 450, align = 'start', mono = false) =>
      `<text x="${x}" y="${y}" font-family="${mono ? 'Menlo,Consolas,monospace' : 'Helvetica Neue,Arial,sans-serif'}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="${align}">${s}</text>`;
    const rect = (x, y, w, h, fill = paper, stroke = line, rx = 12) =>
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/>`;
    const draw = (d, c = line, w = 2, fill = 'none', dash = '') =>
      `<path d="${d}" fill="${fill}" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="${dash || 'none'}"/>`;
    const lineText = (x, y, value, color = ink) => text(x, y, value, 22, color, 500, 'middle', true);
    const arrow = (start, end, y, label, c, back = false) => {
      const q = start < end ? 1 : -1;
      return (
        draw(`M${start} ${y}H${end - 3 * q}`, c, 2.4, 'none', back ? '7 7' : '') +
        draw(`M${end - 13 * q} ${y - 6}l${12 * q} 6L${end - 13 * q} ${y + 6}Z`, c, 1.8, c) +
        lineText((start + end) / 2, y - 14, label, c)
      );
    };
    const icons = {
      clients: 'M4 4h27v19H4zM1 28h23M33 12h10v20H29V12M35 28h2',
      github: 'M14 6 3 18l11 12m14-24 11 12-11 12M24 4l-6 28',
      db: 'M4 9a17 6 0 0 0 34 0 17 6 0 0 0-34 0v19a17 6 0 0 0 34 0V9M4 18a17 6 0 0 0 34 0',
      file: 'M3 9h15l4 4h18v20H3zM3 18h37',
      audio: 'M5 15v7m6-14v20m7-25v30m7-23v16m7-13v10m6-7v4',
    };
    const item = (x, y, color, icon, name, one, two) =>
      rect(x, y, 346, 146) +
      `<g transform="translate(${x + 22} ${y + 21})">${draw(icons[icon], color, 2.8)}</g>` +
      text(x + 80, y + 50, name, 27, ink, 650) +
      text(x + 24, y + 93, one, 22, sub) +
      text(x + 24, y + 122, two, 22, sub);
    const title = t('System architecture', 'Архитектура системы');
    const top =
      halo(78, 66, 29, violet) +
      text(123, 79, 'Corona', 39, ink, 680) +
      draw('M287 43v49', line, 2) +
      text(317, 79, title, 34, ink, 560) +
      text(1452, 76, 'HTTP API v1', 20, sub, 500, 'end', true) +
      draw('M48 124H1452', line, 1.7);
    const headers =
      text(48, 182, t('Clients and services', 'Клиенты и сервисы'), 24, sub, 520) +
      text(593, 182, t('One process', 'Один процесс'), 24, sub, 520) +
      text(1106, 182, t('Persistent volume', 'Постоянный том'), 24, sub, 520);
    const clients =
      item(
        48,
        209,
        blue,
        'clients',
        t('Applications', 'Приложения'),
        'Web · macOS · iOS · Android',
        t('One account per server', 'Один аккаунт на сервере')
      ) +
      item(
        48,
        414,
        pink,
        'github',
        t('Integrations', 'Интеграции'),
        'GitHub · iCalendar · MCP',
        t('Access per space', 'Доступ в одной группе')
      );
    const host =
      rect(593, 209, 314, 351, paper, violet) +
      halo(638, 256, 22, violet) +
      text(679, 265, 'Corona', 28, ink, 675) +
      text(878, 265, 'Go', 23, sub, 520, 'end', true) +
      draw('M616 301H884M616 395H884', line, 1.5) +
      text(617, 339, t('HTTP and sessions', 'HTTP и сеансы'), 23, ink, 570) +
      text(617, 372, t('Access checks', 'Проверка прав'), 22, sub) +
      text(617, 432, t('Live updates', 'Обновления'), 23, ink, 570) +
      text(617, 466, t('Call signaling', 'Сигнализация звонков'), 22, sub) +
      draw('M616 490H884', line, 1.5) +
      text(617, 531, t('Search', 'Поиск'), 22, ink, 570) +
      text(884, 531, 'Rust · Wasm', 20, green, 520, 'end', true);
    const data =
      item(
        1106,
        209,
        green,
        'db',
        'SQLite · WAL',
        t('Accounts and messages', 'Аккаунты и сообщения'),
        t('Files and event metadata', 'Метаданные и события')
      ) +
      item(
        1106,
        414,
        green,
        'file',
        'objects/',
        t('Original uploads', 'Исходные файлы'),
        t('On the database volume', 'На одном томе с базой')
      );
    const wires =
      arrow(394, 593, 261, 'HTTPS', blue) +
      arrow(593, 394, 326, 'JSON · SSE', blue, true) +
      arrow(394, 593, 466, 'HTTPS', pink) +
      arrow(593, 394, 531, 'ICS · JSON', pink, true) +
      arrow(907, 1106, 261, 'SQL', green) +
      arrow(1106, 907, 326, t('Rows', 'Строки'), green, true) +
      arrow(907, 1106, 466, t('Write', 'Запись'), green) +
      arrow(1106, 907, 531, t('Read', 'Чтение'), green, true);
    const peer = (x, name) =>
      rect(x, 692, 270, 99) +
      `<g transform="translate(${x + 22} 724)">${draw(icons.audio, blue, 3.8)}</g>` +
      text(x + 87, 751, name, 25, ink, 570);
    const calls =
      draw('M48 616H1452', line, 1.7) +
      text(48, 662, t('Audio and video', 'Звук и видео'), 25, sub, 550) +
      peer(48, t('Device A', 'Устройство 1')) +
      peer(1182, t('Device B', 'Устройство 2')) +
      arrow(318, 1182, 716, t('Direct WebRTC', 'Напрямую по WebRTC'), blue) +
      arrow(1182, 318, 755, '', blue) +
      draw('M184 791v44q0 12 12 12H604M1316 791v44q0 12-12 12H896', pink, 2.3, 'none', '7 8') +
      rect(603, 812, 294, 68, bg, pink, 10) +
      text(750, 855, t('Optional TURN relay', 'Ретранслятор TURN'), 23, pink, 560, 'middle');
    const body = `<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="920" viewBox="0 0 1500 920" role="img" aria-labelledby="title description">
<title id="title">${title}</title>
<desc id="description">${t('Applications and integrations connect to one Go process. The server uses SQLite and an objects directory. Call media travels directly or through TURN.', 'Клиенты и сервисы подключаются к процессу Go. Данные хранятся в SQLite и каталоге объектов. Для звонков используется прямое соединение или TURN.')}</desc>
<rect width="1500" height="920" fill="${bg}"/>
${top}
${headers}
${clients}
${host}
${data}
${wires}
${calls}
</svg>\n`;
    const path = '../docs/architecture' + (ru ? '.ru' : '') + (dark ? '.dark' : '') + '.svg';
    fs.writeFileSync(new URL(path, import.meta.url), body);
  }
