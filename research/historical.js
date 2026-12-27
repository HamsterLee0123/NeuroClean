// Fixed comparison weights. Never imported by the interactive app.
import { mask } from "../model/mask.js";
import { weights } from "../model/deep-weights.js";
import { models } from "../model/lab-weights.js";

export const historical = {
  ...models,
  cnn: { layers: weights.cnn },
  unet: { layers: weights.unet },
  mlp: { layers: mask },
};
