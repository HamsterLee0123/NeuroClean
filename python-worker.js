// Classic worker, also embedded in the downloadable single-file build.
const cdn = "https://cdn.jsdelivr.net/pyodide/v0.27.7/full/";
let py;
async function init(url, indexURL = cdn) {
  importScripts(indexURL + "pyodide.js");
  py = await loadPyodide({ indexURL });
  self.postMessage({ progress: "加载 MNE、SciPy 与 scikit-learn…" });
  await py.loadPackage(["mne", "scikit-learn", "matplotlib", "tqdm", "jinja2"]);
  self.postMessage({ progress: "初始化 MNE-Python…" });
  const response = await fetch(url);
  if (!response.ok) throw Error("无法读取 MNE 处理脚本");
  await py.runPythonAsync(await response.text());
  return py.runPython("mne.__version__");
}

self.onmessage = async ({ data: { action, params, files, channels } }) => {
  const paths = [];
  try {
    if (action === "init") {
      self.postMessage({ action, version: await init(params.url, params.runtime) });
      return;
    }
    if (action === "import") {
      params.fileNames = {};
      for (const ext of ["vhdr", "vmrk", "eeg"]) {
        const matches = files.filter(f => f.name.toLowerCase().endsWith("." + ext));
        if (matches.length !== 1) throw Error("请同时选择一组 .vhdr、.vmrk 和 .eeg 文件。");
        params.fileNames[ext] = matches[0].name;
        const path = "/tmp/input." + ext;
        paths.push(path);
        py.FS.writeFile(path, new Uint8Array(await matches[0].arrayBuffer()), { canOwn: true });
      }
    }
    py.globals.set("request_json", JSON.stringify([action, params]));
    py.globals.set("samples", channels || null);
    const result = JSON.parse(py.runPython(
      "json.dumps(execute(*json.loads(request_json), samples.to_py() if samples is not None else None), allow_nan=False)"
    ));
    if (action === "copy") result.markers = params.events;
    if (action === "save") {
      paths.push("/tmp/neuroclean_raw.fif");
      result.file = py.FS.readFile(paths[0]);
    }
    self.postMessage({ action, result });
  } catch (e) {
    self.postMessage({ action, error: e.message.trim().split("\n").slice(-2).join(" ") });
  } finally {
    if (py) {
      if (py.globals.has("samples")) py.globals.delete("samples");
      for (const path of paths) if (py.FS.analyzePath(path).exists) py.FS.unlink(path);
    }
  }
};
