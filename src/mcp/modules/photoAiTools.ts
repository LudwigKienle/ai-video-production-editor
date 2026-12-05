/**
 * MCP tools: Photo page AI and canvas extras (photo_ai_*). Complements the
 * photo_* tools: generative fill with a chosen model resolution, canvas expand
 * without AI, expand + fill, neural looks, image size and PNG export. Runs
 * through usePhotoAiLiveCommands in PhotoWorkspace.
 */
import { INPAINT_MODEL_IDS, INPAINT_REFERENCE_MODEL_IDS, inpaintModelInfo, inpaintReferenceLimit } from '../../workspaces/photo-pro/inpaintModels.ts';
import { createLivePageModule } from '../livePageTools.ts';
import { CONFIRM_PROP, requireConfirm } from '../paidGuard.ts';
import { registerStudioToolModule, type StudioToolContext, type StudioToolModule } from '../toolModules.ts';

const INPAINT_MODELS = INPAINT_MODEL_IDS;
const RESOLUTIONS = ['1K', '2K', '4K', 'match_input_image', '0.5 MP', '1 MP', '2 MP', '4 MP'];
const NEURAL_PRESETS = ['harmonize', 'portrait_balance', 'cinematic_pop', 'dehaze', 'soft_skin', 'custom_prompt'];
const FREE_PRESETS = new Set(['dehaze', 'soft_skin']);
const MAX_REFERENCES = Math.max(...INPAINT_REFERENCE_MODEL_IDS.map((id) => inpaintReferenceLimit(id)));

export type InpaintReferenceArg = { url: string; name?: string };

/**
 * Checks photo_ai_inpaint's referenceImages and turns each entry ({path|url|mediaId, name})
 * into { url, name } for the page: local paths become file:// URLs, media bin ids the
 * item's URL. Returns undefined when the argument is missing (the page then uses the
 * references already in its panel; [] clears them).
 */
export function normalizeInpaintReferences(
  raw: unknown,
  opts: { model: string; heal?: boolean; ctx?: Pick<StudioToolContext, 'getState'> },
): InpaintReferenceArg[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new Error('referenceImages must be an array of { path | url | mediaId, name }.');
  const refs = raw.map((entry, index): InpaintReferenceArg => {
    const item = typeof entry === 'string' ? { path: entry } : (entry ?? {}) as Record<string, unknown>;
    if (typeof item !== 'object') throw new Error(`referenceImages[${index}] must be an object.`);
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : undefined;
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    const path = typeof item.path === 'string' ? item.path.trim() : '';
    const mediaId = typeof item.mediaId === 'string' ? item.mediaId.trim() : '';
    if ([url, path, mediaId].filter(Boolean).length !== 1) throw new Error(`referenceImages[${index}] needs exactly one of path, url or mediaId.`);
    if (url) {
      if (!/^(https?:|data:image\/|file:|blob:)/i.test(url)) throw new Error(`referenceImages[${index}].url must be https, data:image, file or blob.`);
      return { url, name };
    }
    if (path) {
      if (/^[a-z]+:/i.test(path)) return { url: path, name };
      if (!path.startsWith('/') && !path.startsWith('~')) throw new Error(`referenceImages[${index}].path must be absolute.`);
      return { url: `file://${encodeURI(path)}`, name: name ?? path.split('/').pop()?.replace(/\.[a-z0-9]{2,5}$/i, '') };
    }
    const media = opts.ctx?.getState().mediaItems.find((m) => m.id === mediaId);
    if (!media) throw new Error(`referenceImages[${index}]: media item ${mediaId} not found.`);
    if (media.type && media.type !== 'image') throw new Error(`referenceImages[${index}]: media item ${mediaId} is ${media.type}, not an image.`);
    return { url: media.url, name: name ?? media.name };
  });
  if (refs.length === 0) return refs;
  if (opts.heal) throw new Error('referenceImages only work with generative fill, not heal:true.');
  const limit = inpaintReferenceLimit(opts.model);
  if (!limit) throw new Error(`${inpaintModelInfo(opts.model).label} takes no reference images. Models with references: ${INPAINT_REFERENCE_MODEL_IDS.join(', ')}.`);
  if (refs.length > limit) throw new Error(`${inpaintModelInfo(opts.model).label} takes at most ${limit} reference images (got ${refs.length}).`);
  return refs;
}

const base = createLivePageModule({
  id: 'photo_ai',
  label: 'Edit: Photo AI & canvas extras',
  prefix: 'photo_ai_',
  ns: 'photo_ai',
  workspace: 'PHOTO',
  pageName: 'Photo',
  settingsHelp: 'Keys: inpaintPrompt, expandPadding (px per side), expandPrompt, neuralIntensity 0-100 (opacity of the look layer), neuralPrompt (custom look).',
  actions: [
    {
      name: 'inpaint',
      description: `Generative fill of the current selection with an explicit model and resolution (nano-banana-*: 1K|2K|4K, flux-2-pro: match_input_image|0.5-4 MP, the others: automatic; gpt-image-26-flare-fal is the default). heal:true reconstructs the area instead ("Bereich reparieren"). Adds a layer that keeps the whole generated image, masked to the selection by an editable layer mask (photo_layer_mask widens or narrows it without a new generation). photo_generative_fill does the same at fixed 2K. referenceImages (e.g. an approved character sheet) make the model reproduce that person or object exactly in the selection; only ${INPAINT_REFERENCE_MODEL_IDS.join(', ')} take them (up to ${MAX_REFERENCES}), other models refuse. They also appear in the page's reference panel; omit referenceImages to use the panel's references, pass [] to clear them.`,
      cost: 'paid',
      parameters: {
        prompt: { type: 'string' },
        model: { type: 'string', enum: INPAINT_MODELS },
        resolution: { type: 'string', enum: RESOLUTIONS },
        heal: { type: 'boolean' },
        referenceImages: {
          type: 'array',
          description: `Reference images for the filled area, in order, at most ${MAX_REFERENCES}. Each: exactly one of path (absolute local file), url (https/data/file) or mediaId (media bin image), plus an optional name that is quoted in the prompt (e.g. "Rolando sheet").`,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Absolute local file path.' },
              url: { type: 'string', description: 'https, data:image, file or blob URL.' },
              mediaId: { type: 'string', description: 'Id of an image in the media bin.' },
              name: { type: 'string', description: 'Short label, e.g. "Rolando character sheet".' },
            },
          },
        },
      },
    },
    { name: 'expand_canvas', description: 'Grow the canvas by padding px on every side and select the new border, without AI ("Arbeitsfläche erweitern").', parameters: { padding: { type: 'number', minimum: 1 } } },
    { name: 'expand_and_fill', description: 'Expand by settings.expandPadding and fill the new border generatively with settings.expandPrompt ("Erweitern und füllen").', cost: 'paid' },
    { name: 'set_neural_reference', description: 'Load the reference image for the "harmonize" look (empty clears it).', parameters: { url: { type: 'string' }, imagePath: { type: 'string' } } },
    { name: 'resize_image', description: 'Set the image size in pixels (Bild › Bildgröße).', parameters: { width: { type: 'number' }, height: { type: 'number' } }, required: ['width', 'height'] },
    { name: 'export_png', description: 'Return the flattened image as PNG data URL (instead of the download button; photo_export_to_media saves it to the media bin).', writes: false },
  ],
});

const neuralLook: StudioToolModule['tools'][number] = {
  name: 'photo_ai_neural_look',
  description:
    'Apply a neural look as adjustment layer with opacity = settings.neuralIntensity: harmonize (match a reference, see photo_ai_set_neural_reference), portrait_balance, cinematic_pop, custom_prompt (Gemini, spends credits: requires confirm: true), dehaze and soft_skin (local, free). Runs the Photo page handler.',
  writes: true,
  cost: 'paid',
  parameters: {
    type: 'object',
    properties: { preset: { type: 'string', enum: NEURAL_PRESETS }, prompt: { type: 'string', description: 'custom_prompt: the look to grade towards.' }, ...CONFIRM_PROP },
    required: ['preset'],
  },
  handler: async (args, ctx) => {
    if (!FREE_PRESETS.has(String(args.preset))) requireConfirm(args, 'photo_ai_neural_look');
    const { confirm: _confirm, ...rest } = args;
    const { invokeLiveCommand } = await import('../liveCommands.ts');
    return (await invokeLiveCommand('photo_ai.action', { action: 'neural_look', args: rest }, {
      openWorkspace: () => ctx.actions.setActiveWorkspace('PHOTO'),
      workspace: 'PHOTO',
      timeoutMs: 10000,
    })) as Record<string, unknown>;
  },
};

// photo_ai_inpaint: check and resolve referenceImages before the page runs.
const tools = base.tools.map((tool) => {
  if (tool.name !== 'photo_ai_inpaint') return tool;
  const run = tool.handler;
  return {
    ...tool,
    handler: async (args: Record<string, unknown>, ctx: StudioToolContext) => {
      if (args.referenceImages === undefined) return run(args, ctx);
      requireConfirm(args, 'photo_ai_inpaint'); // refuse unpaid calls before opening the page
      const model = String(args.model ?? (await currentInpaintModel(ctx)));
      const referenceImages = normalizeInpaintReferences(args.referenceImages, { model, heal: args.heal === true, ctx });
      return run({ ...args, referenceImages }, ctx);
    },
  };
});

/** The page's current model when the call names none (for the reference check). */
async function currentInpaintModel(ctx: StudioToolContext): Promise<string> {
  try {
    const { invokeLiveCommand } = await import('../liveCommands.ts');
    const state = (await invokeLiveCommand('photo_ai.get', {}, { openWorkspace: () => ctx.actions.setActiveWorkspace('PHOTO'), workspace: 'PHOTO', timeoutMs: 10000 })) as { info?: { inpaintModel?: string } };
    return state.info?.inpaintModel || INPAINT_MODEL_IDS[0];
  } catch {
    return INPAINT_MODEL_IDS[0];
  }
}

export const PHOTO_AI_TOOL_MODULE: StudioToolModule = { ...base, tools: [...tools, neuralLook] };
registerStudioToolModule(PHOTO_AI_TOOL_MODULE);
