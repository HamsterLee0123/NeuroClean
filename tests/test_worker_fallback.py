"""Run with Python Playwright and Chromium: python tests/test_worker_fallback.py."""
import math
import functools
import json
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

    def test_deep_models_online_and_offline(self):
        for offline in [False, True]:
            with self.browser.new_context(offline=offline) as context:
                page = context.new_page()
                if offline:
                    page.route(self.base, lambda r: r.fulfill(path=ROOT/'standalone/NeuroClean-Offline.html',
                        headers={'content-type':'text/html; charset=utf-8','content-security-policy':"worker-src 'none'"}))
                page.goto(self.base)
                loc = page.locator
                expect(loc('#result-status')).to_have_text('去噪完成')
                digests = []
                expect(loc('#mode')).to_have_value('F')
                for mode in ['cnn', 'unet', 'mlp', 'T', 'F', 'neural']:
                    loc('#mode').select_option(mode)
                    expect(loc('#deep-guide')).to_be_visible()
                    loc('#run').click()
                    digests.append(self.export_digest(page))
                self.assertEqual(len(set(digests)), len(digests))
                if offline:
                    self.assertEqual(digests, online)
                else:
                    online = digests

    def test_research_views(self):
        with self.browser.new_context() as ctx:
            page = ctx.new_page()
            page.goto(self.base+'#research')
            loc = page.locator
            expect(loc('#study-table tbody tr')).to_have_count(10)
            expect(loc('#study-table tbody tr').first).to_contain_text('0.431')
            loc('#study-view').select_option('bands')
            expect(loc('#study-table')).to_contain_text('Sigma')
            loc('#study-condition').select_option('clean')
            loc('#study-view').select_option('sleep')
            expect(loc('#study-condition')).to_be_hidden()
            expect(loc('#study-table tbody tr').first).to_contain_text('0.675')
            loc('#study-curve').select_option('mlp')
            expect(loc('#study-lines polyline')).to_have_count(2)
            for width in [320, 390, 768, 960, 1151, 1280]:
                page.set_viewport_size({'width':width,'height':800})
                self.assertTrue(page.evaluate('document.body.scrollWidth <= innerWidth'),width)

    def test_time_zoom_keeps_center_and_respects_bounds(self):
        page = self.browser.new_page()
        try:
            page.goto(self.base)
            loc = page.locator
            loc('#timeline').fill('10')
            loc('#zoom-in').click()
            expect(loc('#window')).to_have_value('2')
            expect(loc('#timeline')).to_have_value('11.5')
            loc('#zoom-out').click()
            expect(loc('#timeline')).to_have_value('10')
            loc('#window').select_option('0.5')
            expect(loc('#timeline')).to_have_value('12.25')
            expect(loc('#zoom-in')).to_be_disabled()
            loc('#timeline').fill('29.5')
            loc('#zoom-out').click()
            expect(loc('#timeline')).to_have_value('29')
            loc('#window').select_option('30')
            expect(loc('#zoom-out')).to_be_disabled()
            expect(loc('#timeline')).to_be_disabled()
            expect(loc('#timeline')).to_have_value('0')
        finally:
            page.close()

    def test_offset_display_keeps_export_unchanged(self):
        page = self.browser.new_page()
        try:
            page.goto(self.base)
            loc = page.locator
            loc('#import').click()
            data = 'time_s,Fp1 [uV]\n' + ''.join(
                f'{i/256},{-2500+20*math.sin(i*.24)}\n' for i in range(2560))
            loc('#picked-file').set_input_files({
                'name': 'offset.csv', 'mimeType': 'text/csv', 'buffer': data.encode()})
            loc('#confirm-import').click()
            expect(loc('#axis-hint')).to_be_visible()
            loc('#run').click()
            original = self.export_digest(page)
            loc('#wave-axis').select_option('zero')
            expect(loc('#axis-hint')).to_be_hidden()
            self.assertEqual(self.export_digest(page), original)
            loc('[data-view="spectrum"]').click()
            expect(loc('#wave-axis')).to_be_hidden()
        finally:
            page.close()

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
                expect(page.locator('#sync-names')).to_contain_text('额区')
                expect(page.locator('#sync-names')).to_contain_text('4/8 路 EEG')
                expect(page.locator('#lead-plot')).to_have_attribute('data-rows','9')
                with page.expect_download() as marks:
                    page.locator('#sync-save').click()
                reviewed = json.loads(marks.value.path().read_text())
                self.assertEqual(reviewed['regional'][0]['peakLeads'],['Fp1','Fp2','F3','F4'])
                self.assertEqual(reviewed['channels'][-1]['events'], [])
                page.locator('#sync-next').click()
                expect(page.locator('#sync-info')).to_contain_text('2/6')
                page.locator('#sync-prev').click()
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


    def test_inspection_and_export_online_and_without_workers(self):
        for offline in [False, True]:
            with self.subTest(offline=offline), self.browser.new_context(offline=offline) as context:
                page = context.new_page()
                errors = []
                page.on("pageerror", lambda err: errors.append(str(err)))
                if offline:
                    page.route(self.base, lambda r: r.fulfill(
                        path=ROOT/'standalone/NeuroClean-Offline.html', headers={
                            "content-type": "text/html;charset=utf-8",
                            "content-security-policy": "worker-src 'none'"}))
                page.goto(self.base)
                loc = page.locator
                expect(loc("#result-status")).to_have_text("去噪完成")
                loc("#import").click()
                loc("#try-inspect").click()
                expect(loc("#confirm-import")).to_be_enabled()
                expect(loc(".qc-warn")).to_contain_text("50 Hz")
                for width in [320, 390, 768, 1280]:
                    page.set_viewport_size({"width": width, "height": 800})
                    self.assertTrue(loc("#modal").evaluate("m=>m.scrollWidth<=m.clientWidth+1"))
                loc("#confirm-import").click()
                expect(loc("#ecg-channel")).to_have_value("ECG")
                loc("#inspect").click()
                loc("[data-table=events]").click()
                expect(loc("#modal tbody tr")).to_have_count(2)
                with page.expect_download() as got:
                    loc("#report-json").click()
                report = json.loads(Path(got.value.path()).read_text())
                self.assertEqual(report["events"][1]["onset"], 5)
                self.assertNotIn("channels", report)
                with page.expect_download() as got:
                    loc("#report-csv").click()
                self.assertEqual(len(Path(got.value.path()).read_text().splitlines()), 3)
                loc("[data-locate='1']").click()
                expect(loc("#clock")).to_have_text("00:02")
                loc("#run").click()
                expect(loc("#result-status")).to_have_text("去噪完成")
                for kind in ["TSV", "EDF+"]:
                    loc("#export-type").select_option(kind)
                    with page.expect_download() as got:
                        loc("#export").click()
                    path = Path(got.value.path())
                    if kind == "TSV":
                        rows = path.read_text().splitlines()
                        self.assertEqual(len(rows), 2561)
                        self.assertEqual(rows[257].split("\t")[-1], "1")
                    else:
                        loc("#import").click()
                        loc("#picked-file").set_input_files({"name": "output.edf", "mimeType": "application/octet-stream", "buffer": path.read_bytes()})
                        expect(loc("#confirm-import")).to_be_enabled()
                        expect(loc(".qc-header")).to_contain_text("EDF+")
                        expect(loc("[data-table=events]")).to_contain_text("2")
                        loc("#close-dialog").click()
                self.assertEqual(errors, [])

    def test_demo_link_and_band_comparison_on_mobile(self):
        with self.browser.new_context(viewport={'width': 320, 'height': 760}) as ctx:
            page = ctx.new_page()
            page.goto(self.base)
            loc = page.locator
            loc('#try-blink').click()
            expect(page).to_have_url(self.base + '#demo')
            expect(loc('#lab-name')).to_have_text('eye_blinks.csv')
            page.reload()
            expect(loc('#lab-results')).to_be_visible()
            expect(loc('#lab-name')).to_have_text('eye_blinks.csv')
            for band in ['Delta', 'Theta', 'Alpha', 'Sigma', 'Beta']:
                loc('#lab-band').select_option(band)
                column = loc('#lab-matrix thead th').all_text_contents().index(band) + 1
                cells = loc(f'#lab-matrix tbody td:nth-child({column})').all_text_contents()
                self.assertEqual(len(cells), 4)
                expect(loc('#lab-bars output')).to_have_text([db + ' dB' for db in cells])
                self.assertTrue(page.evaluate('document.body.scrollWidth <= innerWidth'))
            loc('#lab-demo').click()
            expect(loc('#lab-name')).to_have_text('resting_state_01.csv')
            expect(page).to_have_url(self.base + '#lab')

    def test_lab_offline_review_undo_and_no_external_api(self):
        with self.browser.new_context(offline=True) as ctx:
            page = ctx.new_page()
            requests, errors = [], []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('request', lambda r: requests.append(r.url) if r.url.startswith('http') else None)
            page.route(self.base, lambda r: r.fulfill(
                path=ROOT/'standalone/NeuroClean-Offline.html', content_type='text/html; charset=utf-8'))
            page.goto(self.base)
            loc = page.locator
            loc('#open-lab').click()
            loc('#lab-demo').click()
            expect(loc('#lab-results')).to_be_visible()
            loc('#lab-list button').nth(2).click()
            loc('#lab-repair').select_option('3')
            loc('#lab-apply').click()
            loc('#lab-diff').click()
            expect(loc('#lab-source')).to_contain_text('减去')
            def download(id):
                with page.expect_download() as d:
                    loc('#lab-'+id).click()
                return Path(d.value.path()).read_text()
            report = json.loads(download('json'))
            self.assertEqual(report['model'], 'NC-TF-2')
            self.assertIn('肌电', report['notes'])
            self.assertEqual(report['events'][2]['decision'], 'CNN-F')
            self.assertEqual(len(report['stats']), 4)
            self.assertIn('输入减去', download('report'))
            csv = download('csv').splitlines()
            self.assertEqual(len(csv), 801)
            data = [line.split(',') for line in csv[1:]]
            self.assertNotEqual(data[410][1], data[410][-1])
            self.assertEqual(data[410][-2], data[410][-1])
            loc('#lab-undo').click()
            self.assertTrue(all(s.split(',')[1] == s.split(',')[-1] for s in download('csv').splitlines()[1:]))
            loc('#lab-mode').select_option('pulse')
            loc('#lab-run').click()
            expect(loc('#lab-base')).to_contain_text('注入前')
            expect(loc('#lab-band-note')).to_contain_text('注入前')
            expect(loc('#lab-actions')).to_be_hidden()
            loc('[data-topic="compare"]').click()
            expect(loc('#lab-reply')).to_contain_text('RRMSE')
            loc('.lab-explain summary').click()
            expect(loc('#lab-send')).to_be_hidden()
            self.assertNotIn('eye_blinks',loc('#lab-payload').inner_text())
            loc('#lab-demo').click()
            expect(loc('#lab-name')).to_have_text('resting_state_01.csv')
            self.assertEqual(requests,[self.base])
            self.assertEqual(errors,[])

    def test_lab_no_clean_reference(self):
        with self.browser.new_context() as ctx:
            page = ctx.new_page()
            page.goto(self.base)
            loc = page.locator
            loc('#import').click()
            loc('#try-inspect').click()
            loc('#confirm-import').click()
            loc('[data-page="lab"]').click()
            expect(loc('#lab-summary')).to_contain_text('没有独立参考')
            expect(loc('#lab-band-note')).to_contain_text('没有独立参考')
            expect(loc('#lab-matrix tbody tr').nth(2).locator('td').first).to_have_text('—')
            expect(loc('#lab-channel option')).to_have_count(2)
            loc('#lab-start').fill('3')
            loc('#lab-run').click()
            expect(loc('#lab-status')).to_contain_text('起点')
            loc('#lab-start').fill('2')
            loc('#lab-run').click()
            expect(loc('#lab-scale')).to_contain_text('2.00–10.00')
            for width in [320,390,740,960,1280]:
                page.set_viewport_size({'width':width, 'height':800})
                self.assertLessEqual(page.evaluate('document.body.scrollWidth'), width)

    def test_brainvision_64_lead_navigation_and_export(self):
        import struct
        with self.browser.new_context(offline=True) as ctx:
            page = ctx.new_page()
            page.route(self.base, lambda r: r.fulfill(
                path=ROOT/'standalone/NeuroClean-Offline.html', content_type='text/html; charset=utf-8'))
            page.goto(self.base)
            loc = page.locator
            loc('#import').click()
            header = """Brain Vision Data Exchange Header File Version 1.0
[Common Infos]
DataFile=multi.eeg
DataFormat=BINARY
DataOrientation=MULTIPLEXED
NumberOfChannels=64
SamplingInterval=4000
[Binary Infos]
BinaryFormat=INT_16
[Channel Infos]
""" + ''.join(f'Ch{i}=X{i},,1,uV\n' for i in range(1,65))
            binary = b''.join(struct.pack('<64h',*[i+int(10*math.sin(t*.2+i)) for i in range(64)]) for t in range(750))
            loc('#picked-file').set_input_files([
                dict(name='multi.vhdr',mimeType='text/plain',buffer=header.encode()),
                dict(name='multi.eeg',mimeType='application/octet-stream',buffer=binary)])
            loc('#confirm-import').click()
            expect(loc('#channel option')).to_have_count(64)
            expect(loc('#lead-count')).to_contain_text('1–8 / 64')
            loc('#lead-size').select_option('16')
            loc('#lead-next').click()
            expect(loc('#lead-count')).to_contain_text('17–32 / 64')
            loc('#channel').select_option('63')
            expect(loc('#lead-count')).to_contain_text('49–64 / 64')
            self.assertIn('X64',loc('#lead-plot').get_attribute('aria-label'))
            loc('#lead-plot').click(position={'x':100,'y':562})
            expect(loc('#channel')).to_have_value('63')
            expect(loc('#raw-plot')).to_be_visible()
            loc('#lead-toggle').click()
            loc('#mode').select_option('bandpass')
            loc('#strength').fill('0')
            loc('#run').click()
            expect(loc('#lead-source')).to_be_visible()
            with page.expect_download() as saved:
                loc('#export').click()
            rows = saved.value.path().read_text().splitlines()
            self.assertEqual(len(rows),751)
            self.assertEqual(len(rows[0].split(',')),65)
            self.assertIn('X64',rows[0])
            self.assertEqual(list(map(float,rows[1].split(',')[1:])), list(struct.unpack('<64h',binary[:128])))

    def test_large_brainvision_switch(self):
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as tmp:
            header, eeg, markers = [Path(tmp) / ('session.'+ext) for ext in ('vhdr', 'eeg', 'vmrk')]
            header.write_text("""Brain Vision Data Exchange Header File Version 1.0
DataFile=session.eeg
MarkerFile=session.vmrk
DataFormat=BINARY
DataOrientation=MULTIPLEXED
NumberOfChannels=2
SamplingInterval=1000
BinaryFormat=INT_16
Ch1=Fp1,,1,uV
Ch2=ECG,,1,uV
""")
            markers.write_text("""Brain Vision Data Exchange Marker File, Version 1.0
Mk1=Stimulus,S1,1500251,1,0
""")
            with eeg.open('wb') as f:
                f.truncate(4500000 * 4)
            for offline in [False, True]:
                with self.subTest(offline=offline), self.browser.new_context(offline=offline) as ctx:
                    page = ctx.new_page()
                    if offline:
                        page.route(self.base, lambda r: r.fulfill(
                            path=ROOT/'standalone/NeuroClean-Offline.html', content_type='text/html; charset=utf-8'))
                    page.goto(self.base)
                    loc = page.locator
                    loc('#import').click()
                    loc('#picked-file').set_input_files([markers, eeg, header])
                    expect(loc('#segment-picker')).to_have_value('1')
                    expect(loc('#confirm-import')).to_be_enabled()
                    loc('#confirm-import').click()
                    expect(loc('#file-state')).to_contain_text('第 1/3 段')
                    loc('#switch-segment').click()
                    expect(loc('#segment-picker')).to_have_value('2')
                    loc('#segment-picker').select_option('3')
                    expect(loc('#confirm-import')).to_be_enabled()
                    expect(loc('[data-table=events]')).to_contain_text('0')
                    loc('#segment-picker').select_option('2')
                    expect(loc('[data-table=events]')).to_contain_text('1')
                    loc('#confirm-import').click()
                    expect(loc('#file-name')).to_have_text('session_part2.vhdr')
                    loc('#inspect').click()
                    with page.expect_download() as got:
                        loc('#report-json').click()
                    report = json.loads(Path(got.value.path()).read_text())
                    self.assertEqual(report['origin'], 1500)
                    self.assertEqual(report['samples'], 1500000)
                    self.assertEqual(report['events'][0]['onset'], 0.25)
                    loc('#close-dialog').click()
                    loc('#import').click()
                    loc('#try-inspect').click()
                    expect(loc('#segment-panel')).to_be_hidden()
                    loc('#confirm-import').click()
                    expect(loc('#switch-segment')).to_be_hidden()

    def test_manual_rate_unit_channel_review_and_cancel(self):
        with self.browser.new_context() as context:
            page = context.new_page()
            page.goto(self.base)
            loc = page.locator
            loc("#import").click()
            def pick(body):
                loc("#picked-file").set_input_files({"name": "test.csv", "mimeType": "text/csv", "buffer": body.encode()})
            pick("time_s,Fp1\n0,3\n0.01,x")
            expect(loc("#import-error")).to_contain_text("第 3 行")
            expect(loc("#confirm-import")).to_be_disabled()
            pick("C3,RefLead\n" + "0.001,0.0002\n"*256)
            expect(loc("#fs")).to_be_visible()
            loc("#fs").fill("256")
            expect(loc(".qc-header")).to_contain_text("待确认")
            expect(loc("#confirm-import")).to_be_disabled()
            loc("#input-unit").select_option("V")
            expect(loc("#confirm-import")).to_be_enabled()
            loc("[data-role='1']").select_option("ECG")
            expect(loc(".qc-types")).to_contain_text("ECG × 1")
            loc("#close-dialog").click()
            expect(loc("#file-name")).to_have_text("resting_state_01.csv")



if __name__ == '__main__':
    unittest.main()
