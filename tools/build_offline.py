"""Embed NeuroClean's local modules, model, and assets in the offline HTML."""
import base64
import json
import mimetypes
import re
from functools import cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def data_url(mime, content):
    return f'data:{mime};base64,' + base64.b64encode(content).decode('ascii')


@cache
def bundle_module(path):
    def embed_import(match):
        dependency = (path.parent / match.group(1)).resolve()
        return 'from "' + data_url('text/javascript', bundle_module(dependency).encode()) + '"'

    return re.sub(r'from ["\'](\.{1,2}/[^"\']+\.js)["\']', embed_import, path.read_text())


def replace_once(source, token, replacement):
    if source.count(token) != 1:
        raise ValueError(f'Expected one occurrence of {token!r}')
    return source.replace(token, replacement)


if __name__ == '__main__':
    # Both worker entry points need the same lazy fallback for offline use.
    app = bundle_module(ROOT / 'app.js')
    for name, suffix in [('worker', '?v=2'), ('reader', '')]:
        worker = bundle_module(ROOT / (name + '.js'))
        url = name + 'URL'
        token = f'new URL("./{name}.js{suffix}", import.meta.url)'
        app = replace_once(app, token, f'offline{name}()')
        prefix = f'let {url};\nconst offline{name} = () => {url} ??= URL.createObjectURL(new Blob(['
        app = prefix + json.dumps(worker) + '], {type:"text/javascript"}));\n' + app
    weights = (ROOT / 'model/spectral-mask.json').read_text()
    app = replace_once(app, 'let spectralModel = null;', 'let spectralModel = ' + weights + ';')
    def embed_assets(source):
        def embed_file(match):
            path = ROOT / match.group(0)
            mime = mimetypes.guess_type(path)[0]
            return data_url(mime, path.read_bytes())
        return re.sub(r'\./assets/[a-zA-Z0-9.-]+', embed_file, source)

    css = embed_assets((ROOT / 'styles.css').read_text())
    page = embed_assets((ROOT / 'index.html').read_text())
    licenses = [path.read_text() for path in sorted((ROOT / 'assets').glob('*-OFL.txt'))]
    licenses.append((ROOT / 'model/EEGdenoiseNet-LICENSE.txt').read_text())
    page = page.replace('</head>', '<!--\n' + '\n'.join(licenses) + '\n-->\n</head>')
    page = replace_once(page, '<link rel="stylesheet" href="./styles.css" />', '<style>' + css + '</style>')
    page = replace_once(page, '<script type="module" src="./app.js"></script>', '<script type="module">' + app + '</script>')
    (ROOT / 'standalone/NeuroClean-Offline.html').write_text(page)
