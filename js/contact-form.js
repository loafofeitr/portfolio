// Форма обратной связи. Адрес скрипта Google (SCRIPT_URL) лежит в js/config.js.
const CONTACT_FORM_TIMEOUT_MS = 15000;
const MESSAGE_MAX_LENGTH = 1000;

(function () {
  const form = document.getElementById('contact-form');
  const thanks = document.getElementById('thanks');
  const error = document.getElementById('form-error');
  const button = form.querySelector('button[type="submit"]');
  const buttonText = button.textContent;
  const openedAt = Date.now();
  const message = form.elements.message;
  const counter = document.getElementById('message-counter');
  const lengthError = document.getElementById('message-error');

  // Считаем так же, как скрипт Google: без пробелов по краям.
  function checkLength() {
    const length = message.value.trim().length;
    const tooLong = length > MESSAGE_MAX_LENGTH;
    counter.textContent = length + ' / ' + MESSAGE_MAX_LENGTH;
    counter.classList.toggle('over', tooLong);
    lengthError.hidden = !tooLong;
    return !tooLong;
  }

  message.addEventListener('input', checkLength);
  checkLength();

  function setSending(sending) {
    button.disabled = sending;
    button.textContent = sending ? 'Отправляем…' : buttonText;
  }

  function log(details) {
    if (typeof window.siteLog === 'function') window.siteLog('отправка формы', details);
  }

  function reason(err) {
    if (err.name === 'AbortError') return 'нет ответа за ' + CONTACT_FORM_TIMEOUT_MS / 1000 + ' секунд';
    if (err instanceof TypeError) return 'нет связи с Google (' + err.message + ')';
    return err.message;
  }

  async function send(data) {
    if (!SCRIPT_URL) throw new Error('SCRIPT_URL is not set');
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, CONTACT_FORM_TIMEOUT_MS);
    try {
      const response = await fetch(SCRIPT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(data),
        signal: controller.signal,
      });
      const result = await response.json();
      if (!result.ok) throw new Error('скрипт ответил ошибкой ' + (result.error || 'unknown'));
    } finally {
      clearTimeout(timer);
    }
  }

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    error.hidden = true;
    if (!checkLength()) {
      message.focus();
      return;
    }
    setSending(true);
    try {
      await send({
        name: form.elements.name.value,
        email: form.elements.email.value,
        message: form.elements.message.value,
        consent: form.elements.consent.checked,
        website: form.elements.website.value,
        elapsed: Date.now() - openedAt,
      });
      form.style.display = 'none';
      thanks.style.display = 'block';
      log('успешно');
    } catch (err) {
      console.error(err);
      log('ошибка: ' + reason(err));
      error.hidden = false;
      setSending(false);
    }
  });
})();
