"""Check the local FastICA decomposition against MNE's native apply()."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
import numpy as np
import mne

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import ICAInput, decompose, HTTPException


class ICAReview(unittest.TestCase):
    def test_original_grid_and_reconstruction(self):
        rng = np.random.default_rng(1)
        fs = 128
        t = np.arange(20*fs)/fs
        eye = 90*np.maximum(0, np.cos(2*t))**50
        heart = 70*np.maximum(0, np.sin(7*t))**35
        x = np.array([eye+heart*.1, eye*.3+heart, rng.laplace(0,5,len(t))])
        x += (300 + 10*np.sin(t))[None,:]
        data = ICAInput(eeg=x.tolist(),fs=fs,eog=eye.tolist(),ecg=heart.tolist())
        original = mne.preprocessing.ICA.fit
        fitted = []
        def capture(ica, raw, **kwargs):
            fitted.append(ica)
            self.assertEqual(raw.info["highpass"], 1.)
            return original(ica, raw, **kwargs)
        with patch.object(mne.preprocessing.ICA, 'fit', capture):
            result = decompose(data)
        for kind in ('eog','ecg'):
            self.assertGreater(max(abs(np.array(result['scores'][kind]))),.8)
        raw = mne.io.RawArray(x*1e-6, mne.create_info(['EEG0','EEG1','EEG2'],fs,'eeg'),verbose=False)
        ids = [0,2]
        expected = fitted[0].apply(raw.copy(),exclude=ids,verbose=False).get_data()*1e6
        actual = x - np.array(result['mixing'])[:,ids] @ (np.array(result['unmix']) @ x + np.array(result['bias'])[:,None])[ids]
        np.testing.assert_allclose(expected, actual, atol=1e-7)

    def test_invalid_records(self):
        x = np.sin(np.arange(1500)).tolist()
        for rows in [[x,x],[x,x[:20]],[x,[1]*1500],[x[:100],x[:100]]]:
            with self.assertRaises(HTTPException):
                decompose(ICAInput(fs=100,eeg=rows))


if __name__ == '__main__':
    unittest.main()
