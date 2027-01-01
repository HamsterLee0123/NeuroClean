"""Compare actual Chromium module inference with the Node research path."""
import json
import subprocess
from pathlib import Path
from threading import Thread
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import numpy as np
from playwright.sync_api import sync_playwright

code = """import {residual} from './research/ablation/guard.mjs';
import {readFileSync} from 'node:fs';
const {x,fs,mode}=JSON.parse(readFileSync(0));
console.log(JSON.stringify([...residual(Float32Array.from(x),fs,mode)]));"""
server=ThreadingHTTPServer(('127.0.0.1',0),SimpleHTTPRequestHandler)
Thread(target=server.serve_forever,daemon=True).start()
rows=[]
with sync_playwright() as api:
    browser=api.chromium.launch(executable_path='/usr/bin/chromium',args=['--no-sandbox'])
    page=browser.new_page()
    page.goto(f'http://127.0.0.1:{server.server_port}/research/ablation/protocol.json')
    for fs in [100,128,256,500]:
        t=np.arange(8*fs)/fs
        x=(12+20*np.sin(2*np.pi*11*t)+120*np.exp(-((t-4)/.14)**2)).astype('f4')
        for mode in ['T','F']:
            arg=dict(x=x.tolist(),fs=fs,mode=mode)
            ref=page.evaluate("""async ({x,fs,mode})=>{
              const {deepDenoise}=await import('/preservation.js');
              const {mix}=await import('/model/mix.js');
              return Array.from(deepDenoise(Float32Array.from(x),fs,{mode,strength:100},mix.models));
            }""",arg)
            r=json.loads(subprocess.check_output(['node','--input-type=module','-e',code],input=json.dumps(arg).encode()))
            err=float(np.max(abs(x-np.array(r)-ref)))
            assert err<2e-5
            rows.append(dict(fs=fs,mode=mode,maxErrorUv=err,chromium=browser.version))
server.shutdown()
out = Path('research/ablation/results')
out.mkdir(exist_ok=True)
(out / 'browser.json').write_text(json.dumps(rows,indent=2)+'\n')
