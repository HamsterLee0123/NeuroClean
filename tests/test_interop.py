"""Optional independent format check. No Python packages ship in the website."""
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class Interoperability(unittest.TestCase):
    def test_external_writers(self):
        try:
            import eeglabio
            import mne
            import numpy as np
            import pybv
            import pyedflib
            from scipy.io import savemat
        except ImportError as exc:
            self.skipTest(str(exc))

        with TemporaryDirectory() as folder:
            out = Path(folder)
            fs = 256
            t = np.arange(fs * 4) / fs
            x = np.array([
                20*np.cos(10*2*np.pi*t) + 5*np.sin(50*2*np.pi*t),
                100*np.sin(2*np.pi*t)
            ]) * 1e-6
            names = ["Fp1", "ECG"]
            marks = (["Test"], np.array([1.25]), np.array([.25]))
            eeglabio.raw.export_set(str(out / "test.set"), x, fs, names, annotations=marks)
            savemat(out / "test.mat", dict(data=x, fs=fs, unit="V",
                    ch_names=np.array(names, dtype=object)), do_compression=True)
            eeg = dict(data="pair.fdt", nbchan=2, pnts=1024, srate=fs,
                       chanlocs=np.rec.fromarrays([np.array(names, dtype=object)], names=["labels"]))
            savemat(out / "pair.set", {"EEG": eeg}, do_compression=True)
            (x.T*1e6).astype("<f4").tofile(out / "pair.fdt")

            for ext, kind in [("edf", pyedflib.FILETYPE_EDFPLUS), ("bdf", pyedflib.FILETYPE_BDFPLUS)]:
                with pyedflib.EdfWriter(str(out / ("test." + ext)), 2, file_type=kind) as f:
                    for i, name in enumerate(names):
                        f.setLabel(i, name)
                        f.setSamplefrequency(i, fs)
                        f.setPhysicalDimension(i, "uV")
                        f.setPhysicalMinimum(i, -200)
                        f.setPhysicalMaximum(i, 200)
                    f.writeSamples(x * 1e6)
                    f.writeAnnotation(1.25, .25, "Test")
            pybv.write_brainvision(data=x, sfreq=fs, ch_names=names, fname_base="test",
                                   folder_out=out, events=np.array([[320, 42, 64]]))
            raw = mne.io.RawArray(x, mne.create_info(names, fs, ["eeg", "ecg"]))
            raw.set_annotations(mne.Annotations(marks[1], marks[2], marks[0]))
            raw.save(out / "test_raw.fif")

            script = """
              import {readRecording} from './formats.js';
              import {exportEDF} from './edf-export.js';
              import {readFileSync, writeFileSync} from 'node:fs';
              import {join} from 'node:path';
              import assert from 'node:assert/strict';
              const folder=process.argv[1];
              for (const group of ['test.edf', 'test.bdf', 'test.vhdr test.eeg test.vmrk',
                                   'test.set', 'test.mat', 'pair.set pair.fdt', 'test_raw.fif']) {
                const files=group.split(' ').map(f=>new File([readFileSync(join(folder,f))],f));
                const d=await readRecording(files);
                assert.deepEqual(d.names,['Fp1','ECG']);
                assert.deepEqual(d.types,['EEG','ECG']);
                assert.equal(d.fs,256);
                assert.equal(d.channels[0].length,1024);
                assert.ok(Math.abs(d.channels[0][0]-20)<0.01);
                assert.ok(Math.abs(d.channels[1][192]+100)<0.01);
                if (!['test.mat','pair.set pair.fdt'].includes(group)){
                  assert.equal(d.events[0].onset,1.25);
                  assert.equal(d.events[0].duration,0.25);
                }
                if(group==='test_raw.fif'){
                  const output=await exportEDF(d,d.channels);
                  writeFileSync(join(folder,'result.edf'),new Uint8Array(await output.arrayBuffer()));
                }
              }
            """
            subprocess.run(["node", "--input-type=module", "-e", script, folder],
                           cwd=ROOT, check=True)
            with pyedflib.EdfReader(str(out / "result.edf")) as f:
                self.assertEqual(f.getSignalLabels(), names)
                np.testing.assert_allclose(f.readSignal(0), x[0] * 1e6, atol=.001)
                onset, duration, description = f.readAnnotations()
                self.assertEqual((onset[0], duration[0], description[0]), (1.25, .25, 'Test'))


if __name__ == '__main__':
    unittest.main()
