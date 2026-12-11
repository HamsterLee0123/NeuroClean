"""Embed NeuroClean's local modules, model, and assets in the offline HTML."""
import base64
import json
import re
from functools import cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def data_url(mime, content):
    return f'data:{mime};base64,' + base64.b64encode(content).decode('ascii')


@cache
def bundle_module(path):
    def embed_import(match):
        dependency = path.parent / match.group(1)
        return 'from "' + data_url('text/javascript', bundle_module(dependency).encode()) + '"'

    return re.sub(r'from ["\'](\./[^"\']+\.js)["\']', embed_import, path.read_text())


def replace_once(source, token, replacement):
    if source.count(token) != 1:
        raise ValueError(f'Expected one occurrence of {token!r}')
    return source.replace(token, replacement)


if __name__ == '__main__':
    worker = bundle_module(ROOT / 'worker.js')
    # Create the blob lazily within tryWorker so a blocked Blob/Worker API can
    # fall back to the page engine, including when opened directly from disk.
    app = 'let localWorkerURL;\n'
    app += 'const offlineWorker = () => localWorkerURL ??= URL.createObjectURL(new Blob([' + json.dumps(worker) + '], {type:"text/javascript"}));\n'
    app += replace_once(bundle_module(ROOT / 'app.js'), 'new URL("./worker.js?v=2", import.meta.url)', 'offlineWorker()')
    weights = (ROOT / 'model/spectral-mask.json').read_text()
    app = replace_once(app, 'let spectralModel = null;', 'let spectralModel = ' + weights + ';')
    css = (ROOT / 'styles.css').read_text().replace('./assets/cortical-mesh.webp', data_url('image/webp', (ROOT / 'assets/cortical-mesh.webp').read_bytes()))
    page = (ROOT / 'index.html').read_text().replace('./assets/mark.svg', data_url('image/svg+xml', (ROOT / 'assets/mark.svg').read_bytes()))
    page = replace_once(page, '<link rel="stylesheet" href="./styles.css" />', '<style>' + css + '</style>')
    page = replace_once(page, '<script type="module" src="./app.js"></script>', '<script type="module">' + app + '</script>')
    (ROOT / 'standalone/NeuroClean-Offline.html').write_text(page)
