import type { FxDefinition, FxParamValues, FxTextureRequest } from '../../types.ts';
import { ACES_DIRECTIONS, buildAcesLut, type AcesDirection } from './model.ts';
import { ACES_TRANSFORM_FRAGMENT, acesTransformUniforms } from './shader.ts';

export const ACES_TRANSFORM_ID = 'avpe.aces-transform';

const direction = (values: FxParamValues): AcesDirection => {
  const v = Math.round(Number(values.direction ?? 0));
  return (v >= 0 && v <= 3 ? v : 0) as AcesDirection;
};

/** Input directions sample this LUT; output directions run analytically but still bind it. */
const inputLut = (values: FxParamValues) => buildAcesLut((direction(values) & 2) as AcesDirection);

const lutTextures = (values: FxParamValues): FxTextureRequest[] => {
  const lut = inputLut(values);
  const dir = direction(values) & 2;
  return (['t_lutR', 't_lutG', 't_lutB'] as const).map((uniform, channel) => ({
    uniform,
    key: `aces:${dir}:${lut.size}:${channel}`,
    width: lut.size * lut.size,
    height: lut.size,
    build: () => lut.planes[channel],
  }));
};

/*
 * Put an "Input" instance first in a clip's stack and an "Output" instance
 * after the grade: everything between runs in ACEScct, as in a Resolve ACES
 * (ACEScct) project with a Rec.709 output transform. Lens and texture effects
 * that model a display-referred picture (Optics Lab, AI Photorealizer) belong
 * after the Output instance.
 */
export const ACES_TRANSFORM: FxDefinition = {
  id: ACES_TRANSFORM_ID,
  name: 'ACES Transform',
  vendor: 'AI Video Production Editor',
  version: '1.0.0',
  category: 'color',
  description:
    'ACES 1.3 colour management: brings display-referred Rec.709/sRGB footage into ACEScct through the inverse output transform, and renders ACEScct back to Rec.709/sRGB through the RRT + ODT (100 nits, dim surround). Input → grade → Output round-trips an ungraded clip unchanged.',
  groups: [{ id: 'aces', label: 'ACES' }],
  params: [
    {
      id: 'direction',
      label: 'Transform',
      type: 'choice',
      default: 0,
      options: [...ACES_DIRECTIONS],
      group: 'aces',
      hint: 'Input at the top of the stack, Output after the grade.',
    },
  ],
  presets: [
    { id: 'input-rec709', name: 'Input · Rec.709 → ACEScct', values: { direction: 0 } },
    { id: 'output-rec709', name: 'Output · ACEScct → Rec.709', values: { direction: 1 } },
    { id: 'input-srgb', name: 'Input · sRGB → ACEScct', values: { direction: 2 } },
    { id: 'output-srgb', name: 'Output · ACEScct → sRGB', values: { direction: 3 } },
  ],
  passes: [
    {
      id: 'aces',
      fragment: ACES_TRANSFORM_FRAGMENT,
      uniforms: (values) => acesTransformUniforms(direction(values), inputLut(values)),
      textures: (values) => lutTextures(values),
    },
  ],
};
