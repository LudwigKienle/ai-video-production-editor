/** CPU reference of the ACES Transform effect: same LUT lookup (input) and same analytic RRT + ODT (output) as the shader. */
import { acesTransformPixel, buildAcesLut, sampleAcesLut, type AcesDirection, type V3 } from './model.ts';

export type FloatImage = { width: number; height: number; data: Float32Array };

export function renderAcesTransformCpu(image: FloatImage, direction: AcesDirection): FloatImage {
  const lut = direction % 2 === 0 ? buildAcesLut(direction) : null;
  const out = new Float32Array(image.data.length);
  for (let i = 0; i < image.data.length; i += 4) {
    const px: V3 = [image.data[i], image.data[i + 1], image.data[i + 2]];
    const rgb = lut ? sampleAcesLut(lut, px) : acesTransformPixel(px, direction);
    out[i] = rgb[0];
    out[i + 1] = rgb[1];
    out[i + 2] = rgb[2];
    out[i + 3] = image.data[i + 3];
  }
  return { width: image.width, height: image.height, data: out };
}
