import { prepareECG } from "./cardiac.js";
import { limits, inspect } from "./quality.js";
import { readText } from "./text-eeg.js";
import { readEDF, readBrainVision } from "./biomedical.js";
import { readMAT } from "./matlab.js";
import { readCNT, readFIF, readXDF } from "./streams.js";

// Check magic bytes before treating an upload as a delimited table. Do not
// decode an entire binary recording as UTF-8 when its suffix was changed.
async function signature(file) {
  const bytes = new Uint8Array(await file.slice(0, 256).arrayBuffer());
  const head = new TextDecoder("windows-1252").decode(bytes);
  if (head.startsWith("ÿBIOSEMI")) return readEDF;
  if (
    /^0 {7}/.test(head) &&
    head.length === 256 &&
    Number(head.slice(184, 192)) >= 512
  )
    return readEDF;
  if (head.startsWith("XDF:")) return readXDF;
  if (/^MATLAB (5\.0|7\.3) MAT-file/.test(head)) return readMAT;
  if (
    bytes.length >= 8 &&
    new DataView(bytes.buffer).getUint32(0) === 100 &&
    new DataView(bytes.buffer).getUint32(4) === 31
  )
    return readFIF;
  if (/Brain\s*Vision.*Header.*File/i.test(head.split("\n")[0]))
    return readBrainVision;
}

export async function readRecording(files, options = {}) {
  if (!files.length) throw Error("请选择数据文件。");
  if (files.some((f) => !f.size)) throw Error("选中的文件为空。");
  const roots = files.filter((f) => !/\.(eeg|vmrk|fdt)$/i.test(f.name));
  if (roots.length !== 1)
    throw Error(
      roots.length
        ? "一次只载入一份记录及其配套文件。"
        : "请同时选择 .vhdr 和 .eeg、.vmrk，或 .set 和 .fdt。",
    );
  const file = roots[0],
    ext = file.name.toLowerCase().split(".").pop();
  const formats = new Map([
    ["edf", readEDF],
    ["bdf", readEDF],
    ["vhdr", readBrainVision],
    ["mat", readMAT],
    ["set", readMAT],
    ["fif", readFIF],
    ["cnt", readCNT],
    ["xdf", readXDF],
  ]);
  const found = await signature(file);
  if (found && formats.has(ext) && found !== formats.get(ext))
    throw Error("文件头与扩展名不匹配，请确认源文件格式。");
  const read = found || formats.get(ext);
  // BrainVision reads only a bounded slice of the companion EEG file.
  if (
    read !== readBrainVision &&
    files.reduce((s, f) => s + f.size, 0) > limits.bytes
  )
    throw Error("单次所选文件上限为 256 MiB，请先分段。");
  if (
    (read !== readBrainVision && read !== readMAT && files.length > 1) ||
    files.length > 3
  )
    throw Error("请选择同一记录所需的配套文件。");
  if (!read && !["txt", "csv", "tsv"].includes(ext))
    throw Error("暂不支持此格式。请导出为连续 EDF+ 或带通道名的 CSV。");
  try {
    const data = read
      ? await read(file, files, options)
      : await readText(file, options);
    if (found && !formats.has(ext)) {
      data.notes ??= [];
      data.notes.push("按文件头识别为 " + data.format + "。");
    }
    data.name = data.segment
      ? file.name.replace(/(\.[^.]+)$/, "_part" + data.segment.number + "$1")
      : file.name;
    return prepareECG(inspect(data, options), options.ecgName, options.bads);
  } catch (e) {
    if (e instanceof RangeError || e instanceof TypeError)
      throw Error("文件内容、长度或编码与所选格式不符，请检查文件是否完整。");
    throw e;
  }
}
