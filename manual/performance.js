'use strict';
function videoComparison(article) {
  const section = article.querySelector('[data-jump="video"]');
  const data = JSON.parse(document.getElementById('measurements').textContent);
  const local = (en, ru) => (article.lang === 'ru' ? ru : en);
  const figure = tag('figure', 'video-study'),
    caption = tag('figcaption', 'study-head');
  caption.append(tag('b', '', local('Video upload', 'Исходящее видео')));
  const controls = tag('div', 'study-controls');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', local('Room size', 'Число участников'));
  caption.append(controls);
  figure.append(caption);
  const rows = tag('div', 'study-rows');
  rows.setAttribute('aria-live', 'polite');
  rows.setAttribute('aria-atomic', 'true');
  const labels = [
    ['Corona', 'Corona'],
    ['Saver', local('Data saver', 'Экономия трафика')],
    ['PeerJS', 'PeerJS'],
    ['LiveKit', 'LiveKit'],
    ['Before', local('Previous build', 'Прошлая сборка')],
  ];
  const format = new Intl.NumberFormat(article.lang, { maximumFractionDigits: 1 });
  const numberOfPeople = (n) => n + local(' people', n === 6 ? ' человек' : ' человека');
  const limit = Math.max(...data.map((row) => row[2]));
  const show = (n) => {
    for (const button of controls.children)
      button.setAttribute('aria-pressed', String(Number(button.value) === n));
    rows.replaceChildren();
    for (const [client, label] of labels) {
      const entry = data.find(([name, count]) => name === client && count === n);
      if (!entry) continue;
      const [, , rate, delay, fps, frame, completed, attempts] = entry;
      const row = tag('div', 'study-row');
      row.append(
        tag('b', '', label),
        tag('span', 'study-rate', format.format(rate) + local(' kbit/s', ' кбит/с'))
      );
      const track = tag('div', 'study-range');
      const value = tag('i');
      value.style.width = (100 * rate) / limit + '%';
      track.setAttribute('aria-hidden', 'true');
      track.append(value);
      const size = frame.replaceAll('x', '×');
      row.append(
        track,
        tag(
          'small',
          '',
          size +
            ' · ' +
            format.format(fps) +
            local(' fps', ' кадр/с') +
            ' · ' +
            format.format(delay) +
            local(' ms to media', ' мс до приёма')
        )
      );
      if (completed < attempts) {
        const note = tag(
          'small',
          'study-missing',
          local('Completed ', 'Завершено ') +
            completed +
            local(' of ', ' из ') +
            attempts +
            local(' trials', ' запусков')
        );
        row.append(note);
      }
      rows.append(row);
    }
  };
  for (const n of [2, 4, 6]) {
    const option = action(numberOfPeople(n), () => show(n));
    option.value = String(n);
    controls.append(option);
  }
  figure.append(rows);
  section.querySelector('p').after(figure);
  show(2);
}
