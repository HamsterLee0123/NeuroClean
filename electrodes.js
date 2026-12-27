// Schematic locations only. Do not interpolate voltages or infer missing positions.
export const compactRows = [
  ["FP1", "FPZ", "FP2"],
  ["F7", "F3", "FZ", "F4", "F8"],
  ["T7", "C3", "CZ", "C4", "T8"],
  ["P7", "P3", "PZ", "P4", "P8"],
  ["O1", "OZ", "O2"],
];

// Schematic 10–10 rows, from the nose to the occiput. Coordinates are
// percentages of the drawing, never used as spatial evidence by the detector.
export const positions = new Map();
function row(labels, y, step) {
  const ids = labels.split(" ");
  ids.forEach((id, i) =>
    positions.set(id, [50 + step * (i - (ids.length - 1) / 2), y]),
  );
}
row("FP1 FPZ FP2", 13, 12);
row("AF9 AF7 AF5 AF3 AF1 AFZ AF2 AF4 AF6 AF8 AF10", 22, 6.8);
row("F9 F7 F5 F3 F1 FZ F2 F4 F6 F8 F10", 31, 7.6);
row("FT9 FT7 FC5 FC3 FC1 FCZ FC2 FC4 FC6 FT8 FT10", 41, 8);
row("T9 T7 C5 C3 C1 CZ C2 C4 C6 T8 T10", 51, 8);
row("TP9 TP7 CP5 CP3 CP1 CPZ CP2 CP4 CP6 TP8 TP10", 61, 8);
row("P9 P7 P5 P3 P1 PZ P2 P4 P6 P8 P10", 71, 7.6);
row("PO9 PO7 PO5 PO3 PO1 POZ PO2 PO4 PO6 PO8 PO10", 80, 6.8);
row("O1 OZ O2", 89, 12);
