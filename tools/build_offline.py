"""Build a self-contained NeuroClean.html from the repository root with esbuild."""
import base64
import html
import json
import mimetypes
from pathlib import Path
import re
import subprocess


def bundle(src):
    return subprocess.check_output(
        ["esbuild", "--bundle", "--minify", "--format=esm", "--target=es2022"],
        input=src, text=True, encoding="utf-8",
    )


def asset(match):
    path = Path(match.group())
    mime = mimetypes.guess_type(path)[0] or "application/octet-stream"
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode()


def worker(match):
    name = match.group(1)
    script = bundle(Path(name).read_text(encoding="utf-8"))
    # Create each blob URL lazily and reuse it throughout the page lifetime.
    return f'(urls["{name}"] ??= URL.createObjectURL(new Blob([{json.dumps(script)}],{{type:"text/javascript"}})))'


page = Path("index.html").read_text(encoding="utf-8")
style = Path("styles.css").read_text(encoding="utf-8")
page = page.replace('<link rel="stylesheet" href="./styles.css" />', f"<style>{style}</style>")
page = re.sub(r'\./assets/[\w.-]+', asset, page)
app = Path("app.js").read_text(encoding="utf-8")
engine = base64.b64encode(Path("mne-engine.py").read_bytes()).decode()
app = app.replace('new URL("./mne-engine.py", import.meta.url)', json.dumps("data:text/plain;base64," + engine))
app = re.sub(r'new URL\("\./([\w-]+\.js)[^"]*", import.meta.url\)', worker, app)
js = bundle("const urls = {};\n" + app)
page = page.replace('<script type="module" src="./app.js"></script>', f'<script type="module">{js}</script>')
licenses = "\n".join(
    path.name + "\n" + path.read_text(encoding="utf-8")
    for folder in ("model", "assets") for path in sorted(Path(folder).glob("*.txt"))
)
page = page.replace("</body>", f"<pre hidden>{html.escape(licenses)}</pre></body>")
Path("NeuroClean.html").write_text(page, encoding="utf-8")
