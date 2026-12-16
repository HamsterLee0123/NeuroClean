"""Run with Python Playwright and Chromium: python tests/test_worker_fallback.py."""
import functools
import hashlib
import shutil
import threading
import unittest
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class TestServer(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def end_headers(self):
        if 'block-workers' in self.path:
            self.send_header('Content-Security-Policy', "worker-src 'none'")
        super().end_headers()


class WorkerFallback(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(TestServer, directory=str(ROOT)))
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f'http://127.0.0.1:{cls.server.server_port}/'
        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch(executable_path=shutil.which('chromium'))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()
        cls.server.shutdown()
        cls.server.server_close()

    def export_digest(self, page):
        expect(page.locator('#result-status')).to_have_text('去噪完成')
        expect(page.locator('#metric-snr')).not_to_have_text('—')
        with page.expect_download() as downloaded:
            page.locator('#export').click()
        return hashlib.sha256(Path(downloaded.value.path()).read_bytes()).hexdigest()

    def test_identical_csv_in_all_execution_modes(self):
        expected = None
        for condition in ['normal', 'csp', 'constructor-error', 'offline-csp']:
            with self.subTest(condition=condition), self.browser.new_context() as context:
                page = context.new_page()
                page_errors = []
                page.on('pageerror', lambda error: page_errors.append(str(error)))
                if condition == 'normal':
                    page.add_init_script("""window.workerResults = 0;
                        window.Worker = class extends Worker { constructor(...args) { super(...args);
                        this.addEventListener('message', ({data}) => { if(data.clean) window.workerResults++; }); } };""")
                if condition == 'constructor-error':
                    page.add_init_script("window.Worker = class { constructor() { throw new DOMException('Blocked', 'SecurityError'); } }")
                url = self.base
                if condition == 'offline-csp':
                    # Only the document is available. Any dependency on an external
                    # worker script/weights would cause this run to fail.
                    context.set_offline(True)
                    page.route(url, lambda r: r.fulfill(path=ROOT/'standalone/NeuroClean-Offline.html', headers={
                        'content-type':'text/html; charset=utf-8', 'content-security-policy':"worker-src 'none'"}))
                elif condition == 'csp':
                    url += '?block-workers'
                page.goto(url)
                digests = [self.export_digest(page)]
                page.locator('#mode').select_option('bandpass')
                page.locator('#run').click()
                digests.append(self.export_digest(page))
                page.locator('#examples').click()
                page.locator('[data-sample=blink]').click()
                digests.append(self.export_digest(page))
                page.locator('[data-page=history]').click()
                expect(page.locator('.history-row')).to_have_count(1)
                self.assertEqual(page_errors, [])
                if condition == 'normal':
                    self.assertEqual(page.evaluate('window.workerResults'), 3)
                if expected is None:
                    expected = digests
                self.assertEqual(digests, expected)

    def test_new_sample_replaces_job_waiting_for_worker(self):
        with self.browser.new_context() as context:
            page = context.new_page()
            page.add_init_script('''const RealWorker = Worker; let n = 0;
                window.Worker = class { constructor(...args) { if (++n > 1) return new RealWorker(...args); window.waiting = true; }
                terminate() { window.cancelled = true; } };''')
            page.goto(self.base)
            page.wait_for_function('window.waiting')
            page.locator('#examples').click()
            page.locator('[data-sample=muscle]').click()
            expect(page.locator('#result-status')).to_have_text('去噪完成')
            self.assertTrue(page.evaluate('window.cancelled'))
            expect(page.locator('#file-name')).to_have_text('muscle_artifact_03.csv')

    def test_detection_marks_raw_intervals_without_changing_export(self):
        for offline in [False, True]:
            with self.subTest(offline=offline), self.browser.new_context(offline=offline) as context:
                page = context.new_page()
                if offline:
                    page.route(self.base, lambda r: r.fulfill(
                        path=ROOT/'standalone/NeuroClean-Offline.html', content_type='text/html; charset=utf-8'))
                page.goto(self.base)
                page.locator('#examples').click()
                page.locator('[data-sample=blink]').click()
                original = self.export_digest(page)
                page.locator('[data-view=detection]').click()
                expect(page.locator('#overlay-note')).to_be_visible()
                expect(page.locator('#event-status')).to_contain_text('1/6 · 眨眼')
                page.locator('#next-event').click()
                expect(page.locator('#event-status')).to_contain_text('2/6 · 眨眼')
                page.locator('#prev-event').click()
                expect(page.locator('#event-status')).to_contain_text('1/6 · 眨眼')
                self.assertEqual(self.export_digest(page), original)
                page.locator('#examples').click()
                page.locator('[data-sample=muscle]').click()
                expect(page.locator('#event-status')).to_contain_text('肌电')
                expect(page.locator('#blink-count')).to_have_text('疑似眨眼 0 处')
                page.locator('#examples').click()
                page.locator('[data-sample=ecg]').click()
                page.locator('#channel').select_option(label='ECG')
                expect(page.locator('#event-status')).to_have_text('请选择 EEG 通道')
                expect(page.locator('#next-event')).to_be_disabled()
                expect(page.locator('#overlay-note')).to_be_hidden()
                page.locator('[data-view=wave]').click()
                expect(page.locator('#detections')).to_be_hidden()


if __name__ == '__main__':
    unittest.main()
