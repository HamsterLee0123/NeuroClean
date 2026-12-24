"""Compare the deployed overlap-add implementation to the Sleep-EDF pipeline."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'research'))
from sleep import denoise, network


class DeepParity(unittest.TestCase):
    def test_deployed_models(self):
        x = np.random.default_rng(7).normal(size=(1,3000)).astype('float32')
        script = """
        import {deepDenoise} from './preservation.js';
        import {readFileSync} from 'node:fs';
        const x = Float32Array.from(JSON.parse(readFileSync(0,'utf8')));
        const out = ['cnn','unet','T','F','mlp'].map(mode=>[...deepDenoise(x,100,{mode,strength:100})]);
        console.log(JSON.stringify(out));
        """
        output = subprocess.check_output(['node','--input-type=module','-e',script],
                                         cwd=ROOT, input=json.dumps(x[0].tolist()),text=True)
        for k,v in zip(['cnn','unet','T','F','mlp'],json.loads(output),strict=True):
            np.testing.assert_allclose(denoise(x,network(k))[0],v,atol=5e-6)


if __name__ == '__main__':
    unittest.main()
