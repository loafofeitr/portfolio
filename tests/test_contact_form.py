"""Автотесты формы обратной связи. Запуск: python3 -m unittest discover tests
Подробности — docs/tests.md."""

import json
import os
import unittest

from browser import ROOT, BrowserTestCase

LIMIT = 1000

# Подменяет отправку: вместо Google запросы записываются в window.__sent.
STUB_FETCH = """
window.__sent = [];
window.fetch = async function (url, options) {
  window.__sent.push(options.body);
  return { json: async function () { return { ok: true }; } };
};
"""

STATE = """
(function () {
  function visible(el) {
    return !!el && !el.hidden && getComputedStyle(el).display !== 'none';
  }
  const counter = document.getElementById('message-counter');
  const error = document.getElementById('message-error');
  const message = document.getElementById('message');
  return {
    counterText: counter ? counter.textContent.trim() : null,
    counterOver: counter ? counter.classList.contains('over') : null,
    errorVisible: visible(error),
    errorText: error ? error.textContent.trim() : null,
    formVisible: visible(document.getElementById('contact-form')),
    thanksVisible: visible(document.getElementById('thanks')),
    messageLength: message.value.length,
    hasMaxlength: message.hasAttribute('maxlength'),
    sent: window.__sent.length,
  };
})()
"""


class ContactFormTest(BrowserTestCase):
    def setUp(self):
        self.navigate(self.base + 'index.html')
        self.js(STUB_FETCH)

    def type_message(self, text):
        self.js("""(function () {
          const m = document.getElementById('message');
          m.value = %s;
          m.dispatchEvent(new Event('input', { bubbles: true }));
        })()""" % json.dumps(text))

    def fill_and_submit(self, text):
        self.js("""(function () {
          const f = document.getElementById('contact-form');
          f.elements.name.value = 'Тест';
          f.elements.email.value = 'test@example.com';
          f.elements.consent.checked = true;
        })()""")
        self.type_message(text)
        self.js("document.getElementById('contact-form').requestSubmit()")
        self.wait(200)
        return self.js(STATE)

    def state(self):
        return self.js(STATE)

    def test_counter_starts_at_zero(self):
        self.assertEqual(self.state()['counterText'], '0 / 1000')

    def test_counter_updates_while_typing(self):
        self.type_message('Привет')
        self.assertEqual(self.state()['counterText'], '6 / 1000')

    def test_counter_ignores_spaces_at_edges(self):
        self.type_message('  ab  \n')
        self.assertEqual(self.state()['counterText'], '2 / 1000')

    def test_can_type_more_than_limit(self):
        self.type_message('a' * 1500)
        state = self.state()
        self.assertFalse(state['hasMaxlength'])
        self.assertEqual(state['messageLength'], 1500)

    def test_exactly_limit_is_sent(self):
        state = self.fill_and_submit('a' * LIMIT)
        self.assertEqual(state['counterText'], '1000 / 1000')
        self.assertIs(state['counterOver'], False)
        self.assertFalse(state['errorVisible'])
        self.assertEqual(state['sent'], 1)
        self.assertTrue(state['thanksVisible'])

    def test_over_limit_shows_error_while_typing(self):
        self.type_message('a' * (LIMIT + 1))
        state = self.state()
        self.assertEqual(state['counterText'], '1001 / 1000')
        self.assertTrue(state['counterOver'])
        self.assertTrue(state['errorVisible'])
        self.assertEqual(state['errorText'],
                         'Сообщение слишком длинное: максимум 1000 символов')

    def test_over_limit_is_not_sent(self):
        state = self.fill_and_submit('a' * (LIMIT + 1))
        self.assertEqual(state['sent'], 0)
        self.assertTrue(state['errorVisible'])
        self.assertTrue(state['formVisible'])
        self.assertFalse(state['thanksVisible'])
        self.assertEqual(state['messageLength'], LIMIT + 1)

    def test_error_disappears_after_shortening(self):
        self.type_message('a' * (LIMIT + 1))
        self.assertTrue(self.state()['errorVisible'])
        self.type_message('a' * LIMIT)
        state = self.state()
        self.assertIs(state['counterOver'], False)
        self.assertFalse(state['errorVisible'])


class AppsScriptLimitTest(unittest.TestCase):
    def test_apps_script_message_limit_is_1000(self):
        with open(os.path.join(ROOT, 'apps-script', 'contact-form.gs'), encoding='utf-8') as f:
            code = f.read()
        self.assertRegex(code, r'MAX_LENGTH\s*=\s*\{[^}]*\bmessage:\s*1000\b')


if __name__ == '__main__':
    unittest.main()
