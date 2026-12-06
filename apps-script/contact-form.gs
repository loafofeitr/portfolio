// Копия скрипта из Google-таблицы «Сообщения с сайта» (Расширения → Apps Script).
// При изменениях обновляй код в обоих местах. Подробности: docs/contact-form.md, docs/logging.md

const SHEET_NAME = 'Сообщения';
const HEADER = ['Дата', 'Имя', 'Email', 'Сообщение'];
const MAX_LENGTH = { name: 100, email: 200, message: 1000 };
const MIN_FILL_MS = 3000;
const KEEP_DAYS = 365;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const LOG_SHEET_NAME = 'Логи';
const LOG_HEADER = ['Дата', 'Событие', 'Страница', 'Устройство', 'Откуда', 'Язык', 'Подробности'];
const LOG_EVENTS = ['открытие страницы', 'отправка формы', 'сохранение сообщения', 'ошибка'];
// Из браузера принимаются не все события: «сохранение сообщения» пишет только сам скрипт.
const CLIENT_LOG_EVENTS = ['открытие страницы', 'отправка формы', 'ошибка'];
const LOG_FIELD_MAX = 200;
const LOG_DETAILS_MAX = 500;
const LOG_KEEP_DAYS = 90;
const LOG_MAX_PER_MINUTE = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

// Запустить один раз вручную (и после обновления кода): создаёт листы с заголовками
// и «будильники»: очистка сообщений и логов в 4:00, сводка ошибок в 9:00.
function setup() {
  getSheet_();
  getLogSheet_();
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('deleteOldMessages').timeBased().everyDays(1).atHour(4).create();
  ScriptApp.newTrigger('deleteOldLogs').timeBased().everyDays(1).atHour(4).create();
  ScriptApp.newTrigger('sendErrorDigest').timeBased().everyDays(1).atHour(9).create();
}

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);

    if (data.type === 'log') {
      writeLog_(data, CLIENT_LOG_EVENTS);
      return reply_({ ok: true });
    }
    return handleMessage_(data);
  } catch (err) {
    console.error(err);
    safeLog_('ошибка', 'скрипт Google: ' + err);
    return reply_({ ok: false, error: 'server_error' });
  }
}

function handleMessage_(data) {
  if (data.website || !(Number(data.elapsed) >= MIN_FILL_MS)) {
    safeLog_('сохранение сообщения', 'отсеян спам');
    return reply_({ ok: true });
  }

  const name = String(data.name || '').replace(/\s+/g, ' ').trim();
  const email = String(data.email || '').trim();
  const message = String(data.message || '').trim();

  let error = '';
  if (!name || !email || !message) error = 'missing_field';
  else if (name.length > MAX_LENGTH.name || email.length > MAX_LENGTH.email ||
      message.length > MAX_LENGTH.message) error = 'too_long';
  else if (!EMAIL_RE.test(email)) error = 'bad_email';
  else if (data.consent !== true) error = 'no_consent';
  if (error) {
    safeLog_('сохранение сообщения', 'отклонено: ' + error);
    return reply_({ ok: false, error: error });
  }

  getSheet_().appendRow([new Date(), asText_(name), asText_(email), asText_(message)]);
  safeLog_('сохранение сообщения', 'сохранено');

  try {
    notify_(name, email, message);
  } catch (err) {
    console.error('Не удалось отправить уведомление: ' + err);
  }
  return reply_({ ok: true });
}

// Запускается триггером раз в сутки: удаляет сообщения старше KEEP_DAYS дней.
function deleteOldMessages() {
  const sheet = getSheet_();
  const cutoff = new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000);
  const dates = sheet.getRange(1, 1, sheet.getLastRow(), 1).getValues();
  for (let row = dates.length; row >= 2; row--) {
    const date = dates[row - 1][0];
    if (date instanceof Date && date < cutoff) sheet.deleteRow(row);
  }
}

// Запускается триггером раз в сутки: удаляет логи старше LOG_KEEP_DAYS дней.
// Проверяется каждая строка (лист могли отсортировать), подряд идущие старые
// строки удаляются одним блоком, снизу вверх.
function deleteOldLogs() {
  const sheet = getLogSheet_();
  const last = sheet.getLastRow();
  if (last < 2) return;
  const cutoff = new Date(Date.now() - LOG_KEEP_DAYS * DAY_MS);
  const dates = sheet.getRange(1, 1, last, 1).getValues();
  let runEnd = 0;
  for (let row = last; row >= 2; row--) {
    const date = dates[row - 1][0];
    const old = date instanceof Date && date < cutoff;
    if (old && !runEnd) runEnd = row;
    if (runEnd && (!old || row === 2)) {
      const runStart = old ? row : row + 1;
      sheet.deleteRows(runStart, runEnd - runStart + 1);
      runEnd = 0;
    }
  }
}

// Запускается триггером раз в сутки: письмо со сводкой ошибок за 24 часа, если они были.
function sendErrorDigest() {
  const sheet = getLogSheet_();
  const last = sheet.getLastRow();
  if (last < 2) return;
  const since = new Date(Date.now() - DAY_MS);
  const counts = {};
  let total = 0;
  sheet.getRange(2, 1, last - 1, LOG_HEADER.length).getValues().forEach(function (row) {
    const event = row[1];
    const details = String(row[6]);
    const failed = event === 'ошибка' ||
      (event === 'отправка формы' && details.indexOf('ошибка') === 0);
    if (!(row[0] instanceof Date) || row[0] < since || !failed) return;
    const key = event + ' (' + (row[2] || 'страница неизвестна') + '): ' + details;
    counts[key] = (counts[key] || 0) + 1;
    total++;
  });
  if (total === 0) return;
  const lines = Object.keys(counts)
    .sort(function (a, b) { return counts[b] - counts[a]; })
    .map(function (key) { return '• ' + key + ' — ' + counts[key] + ' раз(а)'; });
  MailApp.sendEmail({
    to: Session.getEffectiveUser().getEmail(),
    name: 'Логи сайта',
    subject: 'Ошибки на сайте за сутки: ' + total,
    body: lines.join('\n') + '\n\n---\nВсе логи (лист «' + LOG_SHEET_NAME + '»): ' +
      SpreadsheetApp.getActiveSpreadsheet().getUrl(),
  });
}

function writeLog_(entry, allowedEvents) {
  if (allowedEvents.indexOf(entry.event) === -1 || !underLogLimit_()) return;
  getLogSheet_().appendRow([
    new Date(),
    entry.event,
    clip_(entry.page, LOG_FIELD_MAX),
    clip_(entry.device, LOG_FIELD_MAX),
    clip_(entry.source, LOG_FIELD_MAX),
    clip_(entry.language, LOG_FIELD_MAX),
    clip_(entry.details, LOG_DETAILS_MAX),
  ]);
}

// Записи, которые делает сам скрипт. Сбой лога не должен ломать обработку сообщения.
function safeLog_(event, details) {
  try {
    writeLog_({ event: event, page: 'главная', details: details }, LOG_EVENTS);
  } catch (err) {
    console.error('Не удалось записать лог: ' + err);
  }
}

// Не больше LOG_MAX_PER_MINUTE записей в минуту: защита от засыпания таблицы.
function underLogLimit_() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) return false;
  try {
    const cache = CacheService.getScriptCache();
    const key = 'logs-' + Math.floor(Date.now() / 60000);
    const count = Number(cache.get(key) || 0);
    if (count >= LOG_MAX_PER_MINUTE) return false;
    cache.put(key, String(count + 1), 120);
    return true;
  } finally {
    lock.releaseLock();
  }
}

function clip_(value, max) {
  return asText_(String(value == null ? '' : value).slice(0, max));
}

function getLogSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(LOG_SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(LOG_SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(LOG_HEADER);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADER);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// Апостроф в начале не даёт таблице принять текст за формулу.
function asText_(value) {
  return /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
}

function notify_(name, email, message) {
  MailApp.sendEmail({
    to: Session.getEffectiveUser().getEmail(),
    replyTo: email,
    name: 'Форма на сайте',
    subject: 'Новое сообщение с сайта от ' + name,
    body: 'Имя: ' + name + '\nEmail: ' + email + '\n\n' + message +
      '\n\n---\nВсе сообщения: ' + SpreadsheetApp.getActiveSpreadsheet().getUrl() +
      '\nЧтобы ответить, просто нажмите «Ответить».',
  });
}

function reply_(result) {
  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}
