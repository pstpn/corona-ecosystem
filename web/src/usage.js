'use strict';

// Process CPU is a cumulative counter. A restart or a long gap between
// samples invalidates the interval. Only retain the last two minutes.
function recordUsage(samples, data) {
  const previous = samples.at(-1);
  const time = data.uptimeMs;
  const delta = previous ? time - previous.time : 0;
  if (delta <= 0 || delta > 20000) samples.length = 0;

  let cpu = null;
  if (samples.length && previous.cpuMs != null && data.cpuMs != null && data.cpuMs >= previous.cpuMs) {
    cpu = (100 * (data.cpuMs - previous.cpuMs)) / delta;
  }
  samples.push({ time, cpu, cpuMs: data.cpuMs, memory: data.memoryBytes });
  while (samples.length > 120 || time - samples[0].time > 120000) samples.shift();
}

function usagePlot(samples, field, color) {
  const points = samples.filter((row) => row[field] != null);
  if (points.length < 2) return '';
  const end = points.at(-1).time;
  const span = Math.max(1000, end - points[0].time);
  const scale = Math.max(1, ...points.map((row) => row[field]));
  const line = points
    .map(({ time, [field]: value }) => {
      const x = 216 - ((end - time) * 216) / span;
      const y = 38 - (34 * value) / scale;
      return x.toFixed(2) + ',' + y.toFixed(2);
    })
    .join(' ');
  return `<svg viewBox="0 0 216 42" preserveAspectRatio="none" aria-hidden="true">
     <polyline fill="none" vector-effect="non-scaling-stroke" stroke="${color}" stroke-width="2" points="${line}"/></svg>`;
}

function renderUsage(panel, data, samples) {
  const { cpu, time } = samples.at(-1);
  const format = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const size = (value) => {
    const power = value > 0 ? Math.min(4, Math.floor(Math.log(value) / Math.log(1024))) : 0;
    const units = lang === 'ru' ? ['Б', 'КиБ', 'МиБ', 'ГиБ', 'ТиБ'] : ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    return format.format(value / 1024 ** power) + ' ' + units[power];
  };
  const elapsed = (ms) => {
    const days = Math.floor(ms / 86400000);
    const hms = [3600000, 60000, 1000]
      .map((n, i) => String(Math.floor(ms / n) % (i ? 60 : 24)).padStart(2, '0'))
      .join(':');
    return (days ? days + (lang === 'ru' ? ' дн. ' : 'd ') : '') + hms;
  };
  const row = (name, value) => `<div><dt>${tr(name)}</dt><dd>${esc(value)}</dd></div>`;
  const cpuValue =
    cpu == null ? '—' : (cpu > 0 && cpu < 0.1 ? '&lt;' + format.format(0.1) : format.format(cpu)) + '%';
  const cpuPlot =
    data.cpuMs == null
      ? ''
      : `<div title="${tr('100% equals one CPU core')}"><dt>${tr('Process CPU')}</dt><dd>${cpuValue}</dd>${usagePlot(samples, 'cpu', '#93c4ff')}</div>`;
  const memory = data.memoryKind === 'rss' ? 'Resident memory' : 'Go heap';
  const total = data.uploadBytes + data.databaseBytes;
  const split = total > 0 ? data.databaseBytes / total : 0;
  panel.innerHTML = `
      <dl class="usage-signals" title="${tr('Up to two minutes of samples')}">
       ${cpuPlot}
       <div><dt>${tr(memory)}</dt><dd>${size(data.memoryBytes)}</dd>${usagePlot(samples, 'memory', '#82e1c4')}</div>
      </dl>
      <dl class="usage-summary">
       ${row('Server uptime', elapsed(time))}
       ${row('Connected users', format.format(data.connected))}
       ${row('Total accounts', format.format(data.accounts))}
       ${row('Spaces', format.format(data.spaces))}
       ${row('Active calls', format.format(data.calls))}
       ${data.searchLimit ? row('Search indexes', data.searchIndexes + ' / ' + data.searchLimit) : ''}
       ${row('In calls', format.format(data.participants))}
       ${
         data.pushConfigured
           ? [
               row('Push requests accepted', format.format(data.pushAccepted)),
               row('Push errors', format.format(data.pushFailed)),
               row('Push queue overflows', format.format(data.pushDropped)),
             ].join('')
           : ''
       }
       ${row('Messages', format.format(data.messages))}
       ${row('Files', format.format(data.files))}
       ${row('Events', format.format(data.events))}
      </dl>
      <a class="usage-relay" href="/docs#${lang}/relay/relay" target="_blank" rel="noopener noreferrer">${icon('calls', 16)}${data.relayConfigured ? tr('TURN relay configured') : tr('No TURN relay configured')}${icon('external', 15)}</a>
      <dl class="usage-size">${row('Stored data', size(total))}</dl>
      <div class="usage-bar" aria-hidden="true"><i></i></div>
      <dl class="usage-parts">${row('Database', size(data.databaseBytes))}${row('Uploads', size(data.uploadBytes))}</dl>
      ${data.availableBytes == null ? '' : `<dl class="usage-free">${row('Available on disk', size(data.availableBytes))}</dl>`}`;
  $('.usage-bar i', panel).style.width = split * 100 + '%';
}

function serverUsage() {
  if (!S.canViewUsage) return;
  show(
    tr('Server usage'),
    `<div class="usage-top"><span>${esc(location.host)} · v${esc(S.info.version)}</span>
      ${button('settings', tr('Account'), 'left', 'bare')}</div>
     <div class="usage-report" aria-busy="true">${tr('Loading…')}</div>
     <div class="usage-footer"><span class="usage-time"></span>
     <button type="button" class="btn bare usage-refresh">${icon('retry', 16)}${tr('Refresh')}</button></div>`,
    'usage-dialog',
    'account/usage'
  );
  const panel = $('.usage-report', modal),
    refresh = $('.usage-refresh', modal),
    stamp = $('.usage-time', modal);
  const samples = [];
  let request, timer;

  function stop() {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
  }
  async function load() {
    if (request || document.hidden || !panel.isConnected || !modal.open) return;
    clearTimeout(timer);
    const active = new AbortController();
    request = active;
    refresh.disabled = true;
    try {
      const data = await api('/server/usage', 'GET', undefined, { signal: active.signal });
      if (active.signal.aborted || !panel.isConnected) return;
      recordUsage(samples, data);
      renderUsage(panel, data, samples);
      stamp.textContent = tr('Updated') + ' ' + new Date().toLocaleTimeString(lang);
    } catch (error) {
      if (active.signal.aborted || !panel.isConnected) return;
      if (error.code === 403) {
        closeModal();
        return;
      }
      stamp.textContent = tr('Server metrics unavailable');
      if (!samples.length) panel.textContent = error.message;
    } finally {
      if (request === active) {
        request = undefined;
        refresh.disabled = false;
        panel.setAttribute('aria-busy', 'false');
        if (!document.hidden && panel.isConnected) {
          const needsSecondSample = samples.length === 1 && samples[0].cpuMs != null;
          timer = setTimeout(load, needsSecondSample ? 1200 : 5000);
        }
      }
    }
  }
  const visibility = () => (document.hidden ? stop() : load());
  const dispose = () => {
    stop();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', stop);
    window.removeEventListener('pageshow', load);
  };
  disposeDialog = dispose;
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', load);
  refresh.onclick = load;
  load();
}
