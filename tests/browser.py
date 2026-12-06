"""Общая основа автотестов: маленький сервер с сайтом и невидимый Chrome,
которым тест управляет через протокол DevTools. Подробности — docs/tests.md."""

import functools
import http.server
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.request

from websockets.sync.client import connect

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class BrowserTestCase(unittest.TestCase):
    CHROME_PORT = 9333

    @classmethod
    def setUpClass(cls):
        handler = functools.partial(QuietHandler, directory=ROOT)
        cls.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = 'http://127.0.0.1:%d/' % cls.server.server_port

        cls.profile = tempfile.mkdtemp()
        chrome = shutil.which('google-chrome') or shutil.which('chromium')
        cls.chrome = subprocess.Popen(
            [chrome, '--headless=new', '--disable-gpu', '--no-first-run',
             '--remote-debugging-port=%d' % cls.CHROME_PORT,
             '--user-data-dir=' + cls.profile, 'about:blank'],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cls.ws = connect(cls._page_ws_url(), max_size=None)
        cls.msg_id = 0

    @classmethod
    def tearDownClass(cls):
        cls.ws.close()
        cls.chrome.terminate()
        cls.chrome.wait()
        shutil.rmtree(cls.profile, ignore_errors=True)
        cls.server.shutdown()

    @classmethod
    def _page_ws_url(cls):
        deadline = time.time() + 15
        while time.time() < deadline:
            try:
                with urllib.request.urlopen('http://127.0.0.1:%d/json' % cls.CHROME_PORT) as r:
                    for target in json.load(r):
                        if target['type'] == 'page':
                            return target['webSocketDebuggerUrl']
            except OSError:
                pass
            time.sleep(0.2)
        raise RuntimeError('Chrome не запустился')

    def cdp(self, method, **params):
        cls = type(self)
        cls.msg_id += 1
        self.ws.send(json.dumps({'id': cls.msg_id, 'method': method, 'params': params}))
        while True:
            reply = json.loads(self.ws.recv())
            if reply.get('id') == cls.msg_id:
                if 'error' in reply:
                    raise RuntimeError(reply['error'])
                return reply['result']

    def js(self, expression):
        result = self.cdp('Runtime.evaluate', expression=expression,
                          awaitPromise=True, returnByValue=True)
        if 'exceptionDetails' in result:
            raise RuntimeError(result['exceptionDetails'])
        return result['result'].get('value')

    def navigate(self, url, **params):
        self.cdp('Page.navigate', url=url, **params)
        time.sleep(0.05)
        deadline = time.time() + 10
        while self.js('document.readyState') != 'complete':
            if time.time() > deadline:
                raise RuntimeError('страница не загрузилась')
            time.sleep(0.05)

    def wait(self, ms):
        self.js('new Promise(function (r) { setTimeout(r, %d); })' % ms)
