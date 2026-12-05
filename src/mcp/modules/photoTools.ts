/**
 * MCP tools: Photo editor (PHOTO page). Documents, the layer stack, history
 * and selection live inside the PhotoWorkspace component, so every tool goes
 * through a live command the page registers while it is mounted; the tool
 * opens the PHOTO page first when needed.
 *
 * Layer addressing: `layerId` (from photo_layers_list); omitted = active layer.
 * Stack `index` 0 = bottom layer.
 */
import { createFxInstance, getFxDefinition } from '../../fx/registry.ts';
import { INPAINT_MODEL_IDS } from '../../workspaces/photo-pro/inpaintModels.ts';
import { loadOfxDefinitions } from '../../fx/ofx.ts';
import type { FxParamValues } from '../../fx/types.ts';
import { SHOT_MATCH_LIVE } from '../../workspaces/photo-pro/shotMatch.ts';
import { ADJUSTMENT_TYPES, BLEND_MODE_IDS, PHOTO_LIVE, adjustmentFromArgs, parseBlendMode, parseLayerMaskArgs, parseOpacity } from '../../workspaces/photo-pro/mcpModel.ts';
import { LAYER_MASK_ACTIONS } from '../../workspaces/photo-pro/layerMask.ts';
import { invokeLiveCommand } from '../liveCommands.ts';
import { numArg, registerStudioToolModule, str, type JsonSchema, type StudioToolContext, type StudioToolModule } from '../toolModules.ts';

const live = (ctx: StudioToolContext, name: string, args: Record<string, unknown> = {}, timeoutMs = 5000) =>
  invokeLiveCommand(name, args, { openWorkspace: () => ctx.actions.setActiveWorkspace('PHOTO'), workspace: 'PHOTO', timeoutMs }) as Promise<Record<string, unknown>>;

const layerId: JsonSchema = { type: 'string', description: 'Layer id from photo_layers_list (active layer when omitted).' };
const rect: JsonSchema = {
  type: 'object',
  description: 'Rectangle in document pixels.',
  properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } },
  required: ['x', 'y', 'width', 'height'],
};
const layerFields: Record<string, JsonSchema> = {
  opacity: { type: 'number', minimum: 0, maximum: 100, description: 'Layer opacity 0…1 (values above 1 are read as percent).' },
  blendMode: { type: 'string', enum: BLEND_MODE_IDS, description: 'Blend mode (canvas composite operation).' },
  visible: { type: 'boolean' },
  locked: { type: 'boolean' },
  name: { type: 'string' },
  x: { type: 'number', description: 'Raster/text layer position (document px).' },
  y: { type: 'number' },
};

const fxValues = (raw: unknown): FxParamValues => {
  if (!raw || typeof raw !== 'object') return {};
  const out: FxParamValues = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') out[key] = value;
  }
  return out;
};

const pass = (name: string) => (args: Record<string, unknown>, ctx: StudioToolContext) => live(ctx, name, args);

export const PHOTO_TOOL_MODULE: StudioToolModule = {
  id: 'photo',
  label: 'Photo editor',
  tools: [
    {
      name: 'photo_state',
      description: 'Read the photo editor: open documents, active document (size, selection), active tool, layers and the history list (Protokoll) with the current index.',
      parameters: { type: 'object', properties: {} },
      handler: (_args, ctx) => live(ctx, PHOTO_LIVE.state),
    },
    {
      name: 'photo_open',
      description: 'Open an image as a new document (or place it as a layer with asLayer: needs an open document, it never opens a new one instead). Pass mediaId (Media Bin item) or url (https, data, blob or file URL).',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          mediaId: { type: 'string', description: 'Media Bin item id (image).' },
          url: { type: 'string' },
          name: { type: 'string', description: 'Document/layer name.' },
          asLayer: { type: 'boolean', description: 'Place into the active document as a new layer.' },
        },
      },
      handler: (args, ctx) => {
        let url = typeof args.url === 'string' ? args.url : '';
        let name = typeof args.name === 'string' ? args.name : '';
        if (typeof args.mediaId === 'string' && args.mediaId) {
          const item = ctx.getState().mediaItems.find((entry) => entry.id === args.mediaId);
          if (!item) throw new Error(`Media item ${args.mediaId} not found.`);
          if (item.type !== 'image') throw new Error(`Media item ${item.id} is not an image.`);
          url = item.url;
          name ||= item.name;
        }
        if (!url) throw new Error('Pass mediaId or url.');
        return live(ctx, PHOTO_LIVE.open, { url, name: name || 'Bild.png', asLayer: Boolean(args.asLayer) }, 15000);
      },
    },
    {
      name: 'photo_new_document',
      description: 'Create a new empty document (width × height px, background white, black or transparent).',
      writes: true,
      parameters: {
        type: 'object',
        properties: { width: { type: 'integer', minimum: 1, maximum: 16000 }, height: { type: 'integer', minimum: 1, maximum: 16000 }, background: { type: 'string', description: '"#ffffff", "#000000", any hex colour or "transparent".' }, name: { type: 'string' } },
        required: ['width', 'height'],
      },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.newDocument, { width: Math.round(numArg(args, 'width')), height: Math.round(numArg(args, 'height')), background: str(args, 'background', '#ffffff'), name: str(args, 'name', 'Unbenannt-1') }),
    },
    {
      name: 'photo_layers_list',
      description: 'List the layers of the active document, top first (id, stack index with 0 = bottom, kind raster/text/adjustment, visibility, lock, opacity, blend mode, smart filters, text or adjustment values).',
      parameters: { type: 'object', properties: {} },
      handler: (_args, ctx) => live(ctx, PHOTO_LIVE.layersList),
    },
    {
      name: 'photo_layer_add',
      description: 'Add a layer above the active one: kind "raster" (empty pixel layer), "text" (text, x, y, fontSize, color, fontFamily, bold, italic, align) or "adjustment" (adjustmentType + values).',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['raster', 'text', 'adjustment'] },
          name: { type: 'string' },
          text: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' },
          fontSize: { type: 'number' },
          fontFamily: { type: 'string' },
          color: { type: 'string', description: 'Hex colour, e.g. #ffffff.' },
          bold: { type: 'boolean' },
          italic: { type: 'boolean' },
          align: { type: 'string', enum: ['left', 'center', 'right'] },
          adjustmentType: { type: 'string', enum: ADJUSTMENT_TYPES },
          values: { type: 'object', description: 'Adjustment values (see photo_adjustment_add).' },
          opacity: layerFields.opacity,
          blendMode: layerFields.blendMode,
        },
        required: ['kind'],
      },
      handler: (args, ctx) => {
        const kind = str(args, 'kind');
        if (!['raster', 'text', 'adjustment'].includes(kind)) throw new Error('kind must be raster, text or adjustment.');
        const payload: Record<string, unknown> = { ...args };
        if (kind === 'adjustment') payload.adjustment = adjustmentFromArgs(args.adjustmentType, args.values);
        if (kind === 'text' && !(typeof args.text === 'string' && args.text.trim())) throw new Error('text is required for a text layer.');
        if (args.opacity !== undefined) payload.opacity = parseOpacity(args.opacity);
        if (args.blendMode !== undefined) payload.blendMode = parseBlendMode(args.blendMode);
        return live(ctx, PHOTO_LIVE.layerAdd, payload);
      },
    },
    {
      name: 'photo_layer_remove',
      description: 'Delete a layer (not when locked).',
      writes: true,
      parameters: { type: 'object', properties: { layerId } },
      handler: pass(PHOTO_LIVE.layerRemove),
    },
    {
      name: 'photo_layer_reorder',
      description: 'Move a layer in the stack: index (0 = bottom) or delta (+1 = one step up).',
      writes: true,
      parameters: { type: 'object', properties: { layerId, index: { type: 'integer', minimum: 0 }, delta: { type: 'integer' } } },
      handler: (args, ctx) => {
        if (args.index === undefined && args.delta === undefined) throw new Error('Pass index or delta.');
        return live(ctx, PHOTO_LIVE.layerReorder, args);
      },
    },
    {
      name: 'photo_layer_set',
      description: 'Change layer properties: opacity, blendMode, visible, locked, name, x/y; text layers also text, fontSize, fontFamily, color, bold, italic, align; adjustment layers `adjustment` values; raster layers smartFiltersEnabled. select: true makes it the active layer.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          layerId,
          ...layerFields,
          select: { type: 'boolean' },
          text: { type: 'string' },
          fontSize: { type: 'number' },
          fontFamily: { type: 'string' },
          color: { type: 'string' },
          bold: { type: 'boolean' },
          italic: { type: 'boolean' },
          align: { type: 'string', enum: ['left', 'center', 'right'] },
          adjustment: { type: 'object', description: 'Adjustment values to merge (see photo_adjustment_add).' },
          smartFiltersEnabled: { type: 'boolean' },
        },
      },
      handler: pass(PHOTO_LIVE.layerSet),
    },
    {
      name: 'photo_layer_mask',
      description: 'Edit the layer mask of a raster layer (non-destructive, like Photoshop). Generative fill / heal / expand layers keep the WHOLE generated image and get the selection as their mask, so a fill can be widened or narrowed later without generating again: build a selection (photo_selection_set / _paint / _polygon / SAM) and use add_selection to reveal more of the generation there, subtract_selection to hide it there, or grow with amount (px, negative shrinks) to widen/narrow the whole edge. Actions: add (new mask from the selection, or reveal all without one), from_selection (replace mask by the selection), add_selection, subtract_selection, intersect_selection, reveal_all, hide_all, invert, grow (amount px), feather (feather px), enable, disable, toggle, apply (bake into the pixels, removes the mask), delete (remove mask, whole layer visible), describe (read-only: coverage, and hiddenChangedShare = share of the hidden area where the layer would look different from the image below; near 0 means revealing more shows nothing new because the model only reproduced the original there). feather softens the selection edge for the selection actions. Returns coverage (visible share 0…1) and the layers.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: [...LAYER_MASK_ACTIONS] },
          layerId,
          amount: { type: 'number', minimum: -200, maximum: 200, description: 'grow: px to widen (> 0) or narrow (< 0) the visible area.' },
          feather: { type: 'number', minimum: 0, description: 'Soft edge in px (selection actions, grow, feather).' },
        },
        required: ['action'],
      },
      handler: (args, ctx) => {
        parseLayerMaskArgs(args);
        return live(ctx, PHOTO_LIVE.layerMask, args, 60000);
      },
    },
    {
      name: 'photo_adjustment_add',
      description: 'Add a non-destructive adjustment layer above the active layer. Types and values: brightnessContrast {brightness −150…150, contrast −50…100}, hueSaturation {hue −180…180, saturation/lightness −100…100}, exposure {exposure −5…5 stops, offset −0.5…0.5, gamma 0.01…9.99}, curves {points [[x,y],…] 0…255}, colorBalance {shadows/midtones/highlights [cyan-red, magenta-green, yellow-blue] −100…100, preserveLuminosity}, invert {}, look {brightness/contrast/saturate % 50…150, hue °, blur px}.',
      writes: true,
      parameters: {
        type: 'object',
        properties: { type: { type: 'string', enum: ADJUSTMENT_TYPES }, values: { type: 'object' }, opacity: layerFields.opacity, blendMode: layerFields.blendMode, name: { type: 'string' } },
        required: ['type'],
      },
      handler: (args, ctx) => {
        const adjustment = adjustmentFromArgs(args.type, args.values);
        return live(ctx, PHOTO_LIVE.adjustmentAdd, {
          adjustment,
          name: typeof args.name === 'string' ? args.name : undefined,
          opacity: args.opacity !== undefined ? parseOpacity(args.opacity) : undefined,
          blendMode: args.blendMode !== undefined ? parseBlendMode(args.blendMode) : undefined,
        });
      },
    },
    {
      name: 'photo_smart_filter_add',
      description: 'Add a Lens & Film FX effect as a smart filter to a raster layer (e.g. effectId "buckswood-post-plugins.optics-lab", preset id from fx_list_effects, params overrides, mix 0…1). Rendered live on the GPU and in exports.',
      writes: true,
      parameters: {
        type: 'object',
        properties: { layerId, effectId: { type: 'string' }, preset: { type: 'string' }, params: { type: 'object' }, mix: { type: 'number', minimum: 0, maximum: 1 } },
        required: ['effectId'],
      },
      handler: async (args, ctx) => {
        const effectId = str(args, 'effectId');
        if (effectId.startsWith('ofx:')) await loadOfxDefinitions();
        const definition = getFxDefinition(effectId);
        if (!definition) throw new Error(`Unknown effect ${effectId}.`);
        const preset = typeof args.preset === 'string' ? definition.presets?.find((entry) => entry.id === args.preset) : undefined;
        if (typeof args.preset === 'string' && !preset) throw new Error(`Unknown preset ${args.preset}.`);
        const instance = createFxInstance(effectId, { ...(preset?.values ?? {}), ...fxValues(args.params) });
        if (args.mix !== undefined) instance.mix = Math.min(1, Math.max(0, numArg(args, 'mix')));
        return live(ctx, PHOTO_LIVE.smartFilterAdd, { layerId: args.layerId, instance, effectName: definition.name });
      },
    },
    {
      name: 'photo_smart_filter_remove',
      description: 'Remove a smart filter (instanceId from photo_layers_list) from a raster layer.',
      writes: true,
      parameters: { type: 'object', properties: { layerId, instanceId: { type: 'string' } }, required: ['instanceId'] },
      handler: pass(PHOTO_LIVE.smartFilterRemove),
    },
    {
      name: 'photo_smart_filter_apply',
      description: 'Bake the smart filters of a raster layer into its pixels ("Effekte ins Bild übernehmen").',
      writes: true,
      parameters: { type: 'object', properties: { layerId } },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.smartFilterApply, args, 30000),
    },
    {
      name: 'photo_selection_set',
      description: 'Change the selection: mode "all", "none", "invert", "reselect", "rect" / "ellipse" (rect required, combine new/add/subtract/intersect, feather px) or "subject" (AI subject selection via Replicate, spends credits).',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['all', 'none', 'invert', 'reselect', 'rect', 'ellipse', 'subject'] },
          rect,
          combine: { type: 'string', enum: ['new', 'add', 'subtract', 'intersect'] },
          feather: { type: 'number', minimum: 0 },
        },
        required: ['mode'],
      },
      handler: (args, ctx) => {
        const mode = str(args, 'mode');
        if ((mode === 'rect' || mode === 'ellipse') && !args.rect) throw new Error('rect is required for rect/ellipse selections.');
        return live(ctx, PHOTO_LIVE.selectionSet, args, mode === 'subject' ? 120000 : 5000);
      },
    },
    {
      name: 'photo_selection_describe',
      description: 'Select with SAM 3 segmentation (fal, about $0.005 per call) by description ("the sky", "all windows"), OR by click points (points [[x, y, 1 = include | 0 = exclude], …]) and/or a box [x0, y0, x1, y1]. When points or a box are given the prompt is not sent (SAM 3 would ignore the geometry and take the first match anywhere), and a box limits the result to itself. Coordinates are normalized 0..1 unless units is "pixels". Look first with photo_view to place points precisely. combine adds to, subtracts from or intersects the current selection. The selection shows as the purple quick mask.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'What to select, in a few words (English works best). Not used when points or box are given.' },
          points: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: 'Click prompts [[x, y, label], …]; label 1 = on the object (default), 0 = not on it.' },
          box: { type: 'array', items: { type: 'number' }, description: 'Bounding box [x0, y0, x1, y1] around the object.' },
          units: { type: 'string', enum: ['normalized', 'pixels'] },
          combine: { type: 'string', enum: ['new', 'add', 'subtract', 'intersect'] },
          feather: { type: 'number', minimum: 0, description: 'Soft edge in px (default 1.5).' },
          maxMasks: { type: 'integer', minimum: 1, maximum: 10 },
        },
      },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.selectionDescribe, args, 120000),
    },
    {
      name: 'photo_selection_polygon',
      description: 'Polygon lasso: select the area inside the given points (at least 3, normalized 0..1 unless units is "pixels"). Good for hard-edged areas (walls, sky above a roofline, a window). combine with the current selection; feather softens the edge in px.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          points: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: '[[x, y], …] corners in order.' },
          units: { type: 'string', enum: ['normalized', 'pixels'] },
          combine: { type: 'string', enum: ['new', 'add', 'subtract', 'intersect'] },
          feather: { type: 'number', minimum: 0 },
        },
        required: ['points'],
      },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.selectionPolygon, args, 30000),
    },
    {
      name: 'photo_selection_color',
      description: 'Magic wand / colour range on the visible image: picks the colour at point and selects similar pixels within tolerance (0..255, default 32). contiguous true = only the connected area (magic wand), false = every matching pixel in the image (colour range). Free, runs locally.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          point: { type: 'array', items: { type: 'number' }, description: '[x, y] sample point.' },
          units: { type: 'string', enum: ['normalized', 'pixels'] },
          tolerance: { type: 'number', minimum: 0, maximum: 255 },
          contiguous: { type: 'boolean' },
          combine: { type: 'string', enum: ['new', 'add', 'subtract', 'intersect'] },
          feather: { type: 'number', minimum: 0 },
        },
        required: ['point'],
      },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.selectionColor, args, 60000),
    },
    {
      name: 'photo_selection_modify',
      description: 'Refine the current selection: grow (px > 0) or shrink (px < 0), feather (soft edge in px) and/or invert. Grow a few px before generative fill so the new content blends over the old edge.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          grow: { type: 'number', minimum: -200, maximum: 200 },
          feather: { type: 'number', minimum: 0 },
          invert: { type: 'boolean' },
        },
      },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.selectionModify, args, 60000),
    },
    {
      name: 'photo_selection_paint',
      description: 'Paint the selection with the selection brush, visibly, stroke by stroke (purple quick mask). Points are normalized 0..1 of the image by default (units "pixels" for document pixels). size is the brush diameter (0..1 of the long side, or px). mode "subtract" paints selection away. Follow with photo_generative_fill to change only that area.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          strokes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                points: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: '[[x, y], …] along the stroke.' },
                size: { type: 'number' },
                mode: { type: 'string', enum: ['add', 'subtract'] },
              },
              required: ['points'],
            },
          },
          units: { type: 'string', enum: ['normalized', 'pixels'] },
          size: { type: 'number', description: 'Default brush size for strokes without one.' },
          mode: { type: 'string', enum: ['add', 'subtract'] },
        },
        required: ['strokes'],
      },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.selectionPaint, args, 120000),
    },
    {
      name: 'photo_view',
      description: 'Look at the current image: returns a JPEG preview of all visible layers (max side maxSize px, default 1024) plus the document size. Normalized coordinates for photo_selection_paint refer to this picture.',
      parameters: { type: 'object', properties: { maxSize: { type: 'integer', minimum: 256, maximum: 2048 } } },
      handler: async (args, ctx) => {
        const view = await live(ctx, PHOTO_LIVE.view, args, 30000);
        return {
          width: view.width,
          height: view.height,
          __mcpContent: [
            { type: 'text', text: `Document ${view.width}×${view.height}px (preview ${view.previewWidth}×${view.previewHeight}).` },
            { type: 'image', data: String(view.base64), mimeType: String(view.mimeType || 'image/jpeg') },
          ],
        };
      },
    },
    {
      name: 'photo_paint',
      description: 'Paint yourself, visibly, stroke by stroke: tool "brush" (colour), "eraser", "dodge" (lighten), "burn" (darken) or "clone-stamp" (copies from source [x, y] with the stroke offset). Points are normalized 0..1 of the image (units "pixels" for document px); size is the brush diameter (0..1 of the long side, or px), hardness/opacity/flow 0..1; every stroke can override size, color, opacity, hardness, flow. Paints on the active raster layer, layerId, or a new empty layer (newLayer: true, recommended so it stays editable). Respects the current selection. Check the result with photo_view.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          tool: { type: 'string', enum: ['brush', 'eraser', 'dodge', 'burn', 'clone-stamp'] },
          strokes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                points: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: '[[x, y], …] along the stroke; one point = a dab.' },
                size: { type: 'number' },
                color: { type: 'string', description: 'CSS colour, e.g. #ffcc88 (brush only).' },
                opacity: { type: 'number' },
                hardness: { type: 'number' },
                flow: { type: 'number' },
              },
              required: ['points'],
            },
          },
          color: { type: 'string', description: 'Default brush colour (the foreground colour when omitted).' },
          size: { type: 'number' },
          hardness: { type: 'number', minimum: 0, maximum: 1 },
          opacity: { type: 'number', minimum: 0, maximum: 1 },
          flow: { type: 'number', minimum: 0, maximum: 1 },
          units: { type: 'string', enum: ['normalized', 'pixels'] },
          source: { type: 'array', items: { type: 'number' }, description: 'clone-stamp source point [x, y] (same units).' },
          layerId,
          newLayer: { type: 'boolean' },
          layerName: { type: 'string' },
          animate: { type: 'boolean', description: 'false paints instantly (default: visible, stroke by stroke).' },
        },
        required: ['strokes'],
      },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.paint, args, 300000),
    },
    {
      name: 'photo_fill',
      description: 'Fill the current selection (the whole layer without one) on the active raster layer (or layerId) with a colour. Combine with photo_selection_set rect/ellipse or photo_selection_paint to paint shapes.',
      writes: true,
      parameters: { type: 'object', properties: { color: { type: 'string' }, layerId } },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.fill, args, 30000),
    },
    {
      name: 'photo_copilot_run',
      description: 'Hand a request to the in-app Photo Copilot (Gemini orchestrating SAM 3, the selection brush and the inpaint models), e.g. "Mach den Himmel zu einem Sonnenuntergang". The panel opens, the user watches and hears each step; returns the reply and the steps. Spends provider credits.',
      writes: true,
      cost: 'paid',
      parameters: { type: 'object', properties: { text: { type: 'string', description: 'The request, in the user\'s words.' } }, required: ['text'] },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.copilotRun, args, 600000),
    },
    {
      name: 'photo_generative_fill',
      description: 'Generative fill of the current selection (or heal: true to reconstruct it) with Nano Banana Pro / Nano Banana 2 (FAL) / Flux 2 Pro / Z-Turbo; the result is added as a new layer with the whole generated image and the (slightly feathered) selection as its layer mask – adjust the visible area later with photo_layer_mask instead of generating again. expandPadding > 0 first grows the canvas and fills the new border. Spends provider credits.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string' },
          heal: { type: 'boolean' },
          model: { type: 'string', enum: INPAINT_MODEL_IDS, description: 'Inpaint model. Real-mask models (gpt-image-26-*, flux-pro-fill-fal, qwen-inpaint-fal, ideogram-v3-fal, bria-eraser-fal) change only the selection; marked models (nano-banana-2-fal, nano-banana-21-fal, seedream-v55-fal) see the area tinted. The result is masked to the selection by an editable layer mask (photo_layer_mask).' },
          expandPadding: { type: 'integer', minimum: 0 },
        },
      },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.generativeFill, args, 300000),
    },
    {
      name: 'photo_crop',
      description: 'Crop the document to rect (document px) or to the selection bounds (toSelection: true).',
      writes: true,
      parameters: { type: 'object', properties: { rect, toSelection: { type: 'boolean' } } },
      handler: (args, ctx) => {
        if (!args.rect && !args.toSelection) throw new Error('Pass rect or toSelection: true.');
        return live(ctx, PHOTO_LIVE.crop, args);
      },
    },
    {
      name: 'photo_merge_down',
      description: 'Merge the layer (active when omitted) into the layer below ("Auf eine Ebene reduzieren").',
      writes: true,
      parameters: { type: 'object', properties: { layerId } },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.mergeDown, args, 30000),
    },
    {
      name: 'photo_flatten',
      description: 'Flatten the image onto a white background layer, or merge only the visible layers (visibleOnly: true).',
      writes: true,
      parameters: { type: 'object', properties: { visibleOnly: { type: 'boolean' } } },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.flatten, args, 30000),
    },
    {
      name: 'photo_history_undo',
      description: 'Step back in the history (Protokoll) by steps (default 1).',
      writes: true,
      parameters: { type: 'object', properties: { steps: { type: 'integer', minimum: 1 } } },
      handler: pass(PHOTO_LIVE.historyUndo),
    },
    {
      name: 'photo_history_redo',
      description: 'Step forward in the history by steps (default 1).',
      writes: true,
      parameters: { type: 'object', properties: { steps: { type: 'integer', minimum: 1 } } },
      handler: pass(PHOTO_LIVE.historyRedo),
    },
    {
      name: 'photo_history_jump',
      description: 'Jump to a history state by index (0 = opened document), like clicking an entry in the Protokoll panel.',
      writes: true,
      parameters: { type: 'object', properties: { index: { type: 'integer', minimum: 0 } }, required: ['index'] },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.historyJump, { index: Math.round(numArg(args, 'index')) }),
    },
    {
      name: 'photo_shot_match',
      description: 'Shot-Matcher: grade the active document like a reference frame (another shot). Matches black/white point and the luminance curve (quantile histogram match), the colour cast in shadows/midtones/highlights and the saturation, and adds three editable adjustment layers on top: "Shot-Match: Kurve" (curves), "Shot-Match: Farbbalance" (colorBalance) and "Shot-Match: Sättigung" (hueSaturation). Running it again replaces those layers. Letterbox bars are ignored. Runs locally, free. Reference: referenceMediaId (Media Bin image), referenceUrl (https/data/file URL or absolute path), imagePath (local file) or referenceDocumentId (another open photo document, id from photo_state). strength 0…1 (default 1) scales every value. Check the result with photo_view.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          referenceMediaId: { type: 'string', description: 'Media Bin image id.' },
          referenceUrl: { type: 'string', description: 'Image URL (https, data, file) or an absolute local path.' },
          imagePath: { type: 'string', description: 'Local reference image file.' },
          referenceDocumentId: { type: 'string', description: 'Another open document of the photo editor (photo_state documents[].id).' },
          strength: { type: 'number', minimum: 0, maximum: 100, description: '0…1 (values above 1 are read as percent). Default 1.' },
        },
      },
      handler: async (args, ctx) => {
        let url = '';
        let referenceName = '';
        if (typeof args.referenceMediaId === 'string' && args.referenceMediaId) {
          const item = ctx.getState().mediaItems.find((entry) => entry.id === args.referenceMediaId);
          if (!item) throw new Error(`Media item ${args.referenceMediaId} not found.`);
          if (item.type !== 'image') throw new Error(`Media item ${item.id} is not an image.`);
          url = item.url;
          referenceName = item.name;
        } else {
          const raw = typeof args.referenceUrl === 'string' && args.referenceUrl.trim() ? args.referenceUrl.trim() : typeof args.imagePath === 'string' ? args.imagePath.trim() : '';
          url = raw.startsWith('/') ? `file://${encodeURI(raw)}` : raw;
          referenceName = decodeURIComponent(raw.split(/[?#]/)[0].split('/').pop() || '');
        }
        const documentId = typeof args.referenceDocumentId === 'string' ? args.referenceDocumentId : '';
        if (!url && !documentId) throw new Error('Pass referenceMediaId, referenceUrl, imagePath or referenceDocumentId.');
        let strength = args.strength === undefined ? 1 : numArg(args, 'strength');
        if (strength > 1) strength /= 100;
        const out = await live(ctx, SHOT_MATCH_LIVE, { url: documentId ? undefined : url, documentId: documentId || undefined, referenceName: referenceName || undefined, strength }, 60000);
        const result = out.result as Record<string, unknown> | undefined;
        return {
          layerIds: out.layerIds,
          replacedLayerIds: out.replacedLayerIds,
          reference: out.referenceName,
          strength: result?.strength,
          curves: result?.curves,
          colorBalance: result?.colorBalance,
          hueSaturation: result?.hueSaturation,
          stats: result?.stats,
          message: 'Added Shot-Match adjustment layers on top of the stack. Look at the result with photo_view; tweak the layers with photo_layer_set or lower their opacity.',
        };
      },
    },
    {
      name: 'photo_export_to_media',
      description: 'Flatten the active document (layers, adjustments and smart filters at full resolution) and save it as a PNG into the Media Bin. Returns the media item id.',
      writes: true,
      parameters: { type: 'object', properties: { name: { type: 'string', description: 'File name for the Media Bin item.' } } },
      handler: (args, ctx) => live(ctx, PHOTO_LIVE.exportToMedia, args, 60000),
    },
  ],
};

registerStudioToolModule(PHOTO_TOOL_MODULE);
