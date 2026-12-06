// Логи сайта: записи уходят в фоне в Google-таблицу (лист «Логи»). См. docs/logging.md.
// Пишет: открытие страницы, ошибки на странице; contact-form.js пишет отправку формы.
const LOG_FIELD_MAX = 200;
const LOG_DETAILS_MAX = 500;
const NOLOG_KEY = 'nolog';

(function () {
  const params = new URLSearchParams(location.search);

  function storage(action) {
    try {
      return action(window.localStorage);
    } catch (err) {
      return null;
    }
  }

  function notice(text) {
    const box = document.createElement('div');
    box.className = 'log-notice';
    box.textContent = text;
    document.body.appendChild(box);
    setTimeout(function () { box.remove(); }, 5000);
  }

  // ?nolog и ?log — это действия владелицы, сами такие визиты не записываются.
  let ownerAction = false;
  if (params.has('nolog')) {
    storage(function (s) { s.setItem(NOLOG_KEY, '1'); });
    notice('Ваши визиты с этого браузера больше не записываются в логи');
    ownerAction = true;
  } else if (params.has('log')) {
    storage(function (s) { s.removeItem(NOLOG_KEY); });
    notice('Визиты с этого браузера снова записываются в логи');
    ownerAction = true;
  }

  const realSite = location.hostname === SITE_HOST || window.__logAnyHost === true;
  const muted = storage(function (s) { return s.getItem(NOLOG_KEY) === '1'; });
  const enabled = realSite && !muted && !ownerAction;

  function page() {
    return /privacy\.html$/.test(location.pathname) ? 'политика' : 'главная';
  }

  function device() {
    const ua = navigator.userAgent;
    const ipad = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
    return /Mobi|Android|iPhone|iPad|iPod/i.test(ua) || ipad ? 'телефон' : 'компьютер';
  }

  function source() {
    if (!document.referrer) return 'прямой заход';
    try {
      const host = new URL(document.referrer).hostname;
      return host === location.hostname ? 'этот сайт' : host;
    } catch (err) {
      return 'прямой заход';
    }
  }

  function clip(value, max) {
    return String(value == null ? '' : value).slice(0, max);
  }

  window.siteLog = function (event, details) {
    if (!enabled || !navigator.sendBeacon) return;
    navigator.sendBeacon(SCRIPT_URL, JSON.stringify({
      type: 'log',
      event: event,
      page: page(),
      device: device(),
      source: clip(source(), LOG_FIELD_MAX),
      language: clip(navigator.language, LOG_FIELD_MAX),
      details: clip(details, LOG_DETAILS_MAX),
    }));
  };

  window.addEventListener('error', function (e) {
    const file = (e.filename || '').split('/').pop();
    siteLog('ошибка', e.message + (file ? ' (' + file + ':' + e.lineno + ')' : ''));
  });

  window.addEventListener('unhandledrejection', function (e) {
    const reason = e.reason && e.reason.message ? e.reason.message : e.reason;
    siteLog('ошибка', 'необработанная ошибка: ' + reason);
  });

  siteLog('открытие страницы', '');
})();
