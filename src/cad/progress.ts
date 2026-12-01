// Progress of a CAD build, reported by stage so the page can show a real percentage and what is happening.
export type ProgressSink = (label: string, overall: number) => void;
let sink: ProgressSink | null = null;
export const setProgressSink = (f: ProgressSink | null) => { sink = f; };

/** Stages of a build and the share of the whole each takes (measured on typical coaster, stand and vase builds). */
const STAGES: Record<string, [number, number]> = {
  'Preparing': [0, 0.02],
  'Tracing pattern outlines': [0.02, 0.1],
  'Shaping pockets': [0.1, 0.45],
  'Fusing shapes': [0.45, 0.5],
  'Trimming at the border': [0.5, 0.7],
  'Cutting the plate': [0.7, 0.85],
  'Building the case': [0.85, 0.92],
  'Fitting surfaces': [0.1, 0.5],
  'Building the solid': [0.5, 0.85],
  'Assembling the stand': [0.1, 0.85],
  'Meshing the model': [0.92, 1],
  'Writing the file': [0.92, 1],
};
/** Report that `label` is `frac` (0..1) done. Unknown labels are shown without moving the bar. */
export function progress(label: string, frac = 0) {
  const r = STAGES[label];
  sink?.(label, r ? r[0] + (r[1] - r[0]) * Math.min(1, Math.max(0, frac)) : -1);
}
