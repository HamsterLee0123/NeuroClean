// Only embed configuration as a JSON string. Never interpolate form input as Python.
export function localScript(template, settings) {
  const [code, worker] = template.split("# Browser adapter");
  if (!worker || !code.includes("CONFIG = None"))
    throw Error("MNE 脚本模板不可用，请重新下载完整网页。");
  const data = JSON.stringify(JSON.stringify(settings));
  return code.replace("CONFIG = None", () => "CONFIG = json.loads(" + data + ")").trimEnd() + "\n";
}
