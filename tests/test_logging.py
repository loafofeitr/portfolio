"""Автотесты логов сайта (docs/logging.md). Запуск: python3 -m unittest discover tests
Отправка записей подменена заглушкой: в настоящую таблицу ничего не уходит."""

import json
import os
import re
import unittest

from browser import ROOT, BrowserTestCase

# Ставится до загрузки страницы: записи логов складываются в window.__logs.
STUB_BEACON = """
window.__logs = [];
navigator.sendBeacon = function (url, data) {
  window.__logs.push(JSON.parse(data));
  return true;
};
"""
ANY_HOST = 'window.__logAnyHost = true;'

IPHONE_UA = ('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 '
             '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1')
DESKTOP_UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
              '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')


def stub_fetch(result):
    return """
    window.fetch = async function () {
      return { json: async function () { return %s; } };
    };""" % json.dumps(result)


class LoggingTest(BrowserTestCase):
    CHROME_PORT = 9334

    def setUp(self):
        self.navigate(self.base + 'index.html')
        self.cdp('Page.enable')
        self.js('localStorage.clear()')
        self.cdp('Emulation.setUserAgentOverride', userAgent=DESKTOP_UA, acceptLanguage='ru-RU')

    def open(self, path, any_host=True, referrer=None):
        script = self.cdp('Page.addScriptToEvaluateOnNewDocument',
                          source=STUB_BEACON + (ANY_HOST if any_host else ''))
        params = {'referrer': referrer} if referrer else {}
        try:
            self.navigate(self.base + path, **params)
        finally:
            self.cdp('Page.removeScriptToEvaluateOnNewDocument', identifier=script['identifier'])
        self.wait(100)
        return self.logs()

    def logs(self):
        return self.js('window.__logs')

    def events(self, name):
        return [entry for entry in self.logs() if entry['event'] == name]

    def fill_and_submit(self):
        self.js("""(function () {
          const f = document.getElementById('contact-form');
          f.elements.name.value = 'Иван Тестов';
          f.elements.email.value = 'ivan@example.com';
          f.elements.message.value = 'Секретный текст';
          f.elements.consent.checked = true;
          f.requestSubmit();
        })()""")
        self.wait(200)

    def test_nothing_sent_on_other_host(self):
        self.assertEqual(self.open('index.html', any_host=False), [])

    def test_page_open_on_main_page(self):
        logs = self.open('index.html')
        self.assertEqual(len(logs), 1)
        entry = logs[0]
        self.assertEqual(entry['type'], 'log')
        self.assertEqual(entry['event'], 'открытие страницы')
        self.assertEqual(entry['page'], 'главная')
        self.assertEqual(entry['device'], 'компьютер')
        self.assertEqual(entry['source'], 'прямой заход')
        self.assertEqual(entry['language'], 'ru-RU')

    def test_page_open_on_privacy_page(self):
        logs = self.open('privacy.html')
        self.assertEqual([(e['event'], e['page']) for e in logs],
                         [('открытие страницы', 'политика')])

    def test_phone_is_detected(self):
        self.cdp('Emulation.setUserAgentOverride', userAgent=IPHONE_UA, acceptLanguage='en-US')
        entry = self.open('index.html')[0]
        self.assertEqual(entry['device'], 'телефон')
        self.assertEqual(entry['language'], 'en-US')

    def test_source_is_site_name_only(self):
        entry = self.open('index.html', referrer='http://t.me/some/channel?x=1')[0]
        self.assertEqual(entry['source'], 't.me')

    def test_source_inside_site(self):
        entry = self.open('privacy.html', referrer=self.base + 'index.html')[0]
        self.assertEqual(entry['source'], 'этот сайт')

    def test_nolog_mark(self):
        self.assertEqual(self.open('index.html?nolog'), [])
        self.assertIn('Ваши визиты с этого браузера больше не записываются в логи',
                      self.js('document.body.innerText'))
        self.assertEqual(self.open('index.html'), [])
        self.assertEqual(self.open('privacy.html'), [])

    def test_log_removes_nolog_mark(self):
        self.open('index.html?nolog')
        self.open('index.html?log')
        self.assertEqual(len(self.open('index.html')), 1)

    def test_form_success_is_logged_without_personal_data(self):
        self.open('index.html')
        self.js(stub_fetch({'ok': True}))
        self.fill_and_submit()
        sent = self.events('отправка формы')
        self.assertEqual([e['details'] for e in sent], ['успешно'])
        text = json.dumps(self.logs(), ensure_ascii=False)
        for secret in ('Иван', 'ivan@example.com', 'Секретный'):
            self.assertNotIn(secret, text)

    def test_form_error_is_logged(self):
        self.open('index.html')
        self.js(stub_fetch({'ok': False, 'error': 'too_long'}))
        self.fill_and_submit()
        sent = self.events('отправка формы')
        self.assertEqual([e['details'] for e in sent], ['ошибка: скрипт ответил ошибкой too_long'])

    def test_page_error_is_logged(self):
        self.open('index.html')
        self.js("setTimeout(function () { throw new Error('бум'); })")
        self.wait(100)
        errors = self.events('ошибка')
        self.assertEqual(len(errors), 1)
        self.assertIn('бум', errors[0]['details'])
        self.assertEqual(errors[0]['page'], 'главная')

    def test_long_fields_are_cut(self):
        self.open('index.html', referrer='http://' + 'a' * 300 + '.com/')
        self.js("siteLog('ошибка', 'x'.repeat(1000))")
        entry = self.events('ошибка')[0]
        self.assertEqual(len(entry['details']), 500)
        self.assertLessEqual(len(entry['source']), 200)


class AppsScriptLogsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(os.path.join(ROOT, 'apps-script', 'contact-form.gs'), encoding='utf-8') as f:
            cls.code = f.read()

    def test_log_sheet(self):
        self.assertRegex(self.code, r"LOG_SHEET_NAME\s*=\s*'Логи'")
        self.assertIn("'Дата', 'Событие', 'Страница', 'Устройство', 'Откуда', 'Язык', 'Подробности'",
                      self.code)

    def test_known_events(self):
        for event in ('открытие страницы', 'отправка формы', 'сохранение сообщения', 'ошибка'):
            self.assertIn("'%s'" % event, self.code)

    def test_browser_cannot_log_message_saving(self):
        match = re.search(r'CLIENT_LOG_EVENTS\s*=\s*\[([^\]]*)\]', self.code)
        self.assertTrue(match)
        self.assertNotIn('сохранение сообщения', match.group(1))
        self.assertRegex(self.code, r"writeLog_\(data, CLIENT_LOG_EVENTS\)")

    def test_cleanup_checks_every_row(self):
        body = self.code[self.code.index('function deleteOldLogs'):]
        body = body[:body.index('\n}\n')]
        self.assertNotIn('while', body)

    def test_keep_90_days(self):
        self.assertRegex(self.code, r'LOG_KEEP_DAYS\s*=\s*90\b')

    def test_at_most_60_per_minute(self):
        self.assertRegex(self.code, r'LOG_MAX_PER_MINUTE\s*=\s*60\b')

    def test_daily_triggers(self):
        for handler in ('deleteOldMessages', 'deleteOldLogs', 'sendErrorDigest'):
            self.assertTrue(re.search(r"newTrigger\('%s'\)" % handler, self.code), handler)


if __name__ == '__main__':
    unittest.main()
