import { Type, type FunctionDeclaration } from '@google/genai';
import { runGeminiAgentStep } from '../../services/geminiService';
import { PHOTO_LIVE } from './mcpModel.ts';
import { INPAINT_MODELS } from './inpaintModels.ts';

/**
 * Photo Copilot: a voice/text agent inside the photo editor. Gemini plans and calls
 * the editor's own commands (the same live commands Claude uses over MCP). Each
 * command hands the work to a specialist model — SAM 3 finds objects, the selection
 * brush paints, GPT Image / FLUX Fill / Nano Banana / Seedream / Bria fill the area —
 * so the language model orchestrates the image models instead of drawing itself.
 */

export type CopilotImage = { base64: string; mimeType: string };

export type CopilotHost = {
  /** Small JPEG of the current composite, for the model to see where things are. */
  preview: () => Promise<CopilotImage | null>;
  /** Short JSON-able state: size, layers, selection, tool, busy. */
  state: () => Record<string, unknown>;
  /** Runs one photo live command by name. */
  invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>;
};

export type CopilotStep = { tool: string; label: string; ok: boolean; detail?: string };

const MODEL_IDS = INPAINT_MODELS.map((m) => m.id);

export const COPILOT_TOOLS: FunctionDeclaration[] = [
  {
    name: 'select_by_description',
    description: 'Select objects or regions with the SAM 3 segmentation model: by description ("the sky", "the woman on the right", "all cars"), by click points on the object (label 1) or off it (label 0), and/or a box around it. Points and box are normalized 0..1 on the preview. Use points/box when a description is ambiguous or found nothing.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        prompt: { type: Type.STRING, description: 'What to select, a few English words. Optional with points or box.' },
        points: { type: Type.ARRAY, items: { type: Type.ARRAY, items: { type: Type.NUMBER } }, description: '[[x, y, label], …]; label 1 = on the object, 0 = not.' },
        box: { type: Type.ARRAY, items: { type: Type.NUMBER }, description: '[x0, y0, x1, y1].' },
        combine: { type: Type.STRING, enum: ['new', 'add', 'subtract', 'intersect'] },
      },
    },
  },
  {
    name: 'paint_selection',
    description: 'Paint the selection with the purple selection brush, stroke by stroke, like a person would. Coordinates are normalized 0..1 on the preview (x right, y down). Use for loose areas (a patch of wall, a spot on a shirt) or to refine a selection; mode subtract paints selection away.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        strokes: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              points: { type: Type.ARRAY, items: { type: Type.ARRAY, items: { type: Type.NUMBER } }, description: '[[x, y], …] normalized.' },
              size: { type: Type.NUMBER, description: 'Brush diameter as a fraction of the long image side, e.g. 0.06.' },
            },
            required: ['points'],
          },
        },
        mode: { type: Type.STRING, enum: ['add', 'subtract'] },
      },
      required: ['strokes'],
    },
  },
  {
    name: 'select_polygon',
    description: 'Polygon lasso: select the area inside the points (normalized, at least 3, in order). For hard-edged areas like a wall, a window or the sky above a roofline.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        points: { type: Type.ARRAY, items: { type: Type.ARRAY, items: { type: Type.NUMBER } } },
        combine: { type: Type.STRING, enum: ['new', 'add', 'subtract', 'intersect'] },
      },
      required: ['points'],
    },
  },
  {
    name: 'select_color',
    description: 'Magic wand / colour range: select pixels similar in colour to the one at point. contiguous true = connected area only, false = everywhere in the image. tolerance 0..255 (default 32).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        point: { type: Type.ARRAY, items: { type: Type.NUMBER } },
        tolerance: { type: Type.NUMBER },
        contiguous: { type: Type.BOOLEAN },
        combine: { type: Type.STRING, enum: ['new', 'add', 'subtract', 'intersect'] },
      },
      required: ['point'],
    },
  },
  {
    name: 'modify_selection',
    description: 'Refine the selection: grow (px > 0) or shrink (px < 0), feather in px, invert. Grow a few px before generative_fill so new content blends over the edge.',
    parameters: { type: Type.OBJECT, properties: { grow: { type: Type.NUMBER }, feather: { type: Type.NUMBER }, invert: { type: Type.BOOLEAN } } },
  },
  {
    name: 'select_shape',
    description: 'Rectangle or ellipse selection in normalized coordinates.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        shape: { type: Type.STRING, enum: ['rect', 'ellipse'] },
        x: { type: Type.NUMBER }, y: { type: Type.NUMBER }, width: { type: Type.NUMBER }, height: { type: Type.NUMBER },
        combine: { type: Type.STRING, enum: ['new', 'add', 'subtract', 'intersect'] },
      },
      required: ['shape', 'x', 'y', 'width', 'height'],
    },
  },
  {
    name: 'selection',
    description: 'Selection commands: all, none (clear), invert, reselect, subject (main subject via background removal).',
    parameters: { type: Type.OBJECT, properties: { action: { type: Type.STRING, enum: ['all', 'none', 'invert', 'reselect', 'subject'] } }, required: ['action'] },
  },
  {
    name: 'generative_fill',
    description: `Change only the selected area with an image model (result is a new layer with the whole generated image and the selection as its layer mask). Pick the model for the job: gpt-image-26-flare-fal for precise realistic changes; gpt-image-26-sunburst-fal for maximum detail; qwen-inpaint-fal or ideogram-v3-fal for text and signs; bria-eraser-fal to remove something (no prompt); flux-pro-fill-fal for seamless texture and backgrounds; nano-banana-2-fal for natural context-aware changes; seedream-v55-fal for anatomy, creatures and materials. Models: ${MODEL_IDS.join(', ')}.`,
    parameters: {
      type: Type.OBJECT,
      properties: {
        prompt: { type: Type.STRING, description: 'What the area should show, in English, concrete and visual.' },
        model: { type: Type.STRING, enum: MODEL_IDS },
      },
      required: ['model'],
    },
  },
  {
    name: 'heal_selection',
    description: 'Reconstruct the selected area so it blends in (removes blemishes and small distractions).',
    parameters: { type: Type.OBJECT, properties: { model: { type: Type.STRING, enum: MODEL_IDS } } },
  },
  {
    name: 'expand_canvas',
    description: 'Grow the canvas on every side by padding pixels and fill the new border with the model.',
    parameters: { type: Type.OBJECT, properties: { padding: { type: Type.NUMBER }, prompt: { type: Type.STRING }, model: { type: Type.STRING, enum: MODEL_IDS } }, required: ['padding'] },
  },
  {
    name: 'layer_mask',
    description: 'Adjust the layer mask of the active layer without generating again (fill, heal and expand layers keep the whole generated image). add_selection reveals more of the fill in the current selection, subtract_selection hides it there, grow widens (amount > 0) or narrows (amount < 0) the visible edge in px, invert, reveal_all, hide_all, apply (bake in), delete.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, enum: ['add_selection', 'subtract_selection', 'intersect_selection', 'from_selection', 'grow', 'feather', 'invert', 'reveal_all', 'hide_all', 'apply', 'delete'] },
        amount: { type: Type.NUMBER, description: 'grow: px (> 0 widen, < 0 narrow).' },
        feather: { type: Type.NUMBER, description: 'Soft edge in px.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'history',
    description: 'Undo or redo the last step.',
    parameters: { type: Type.OBJECT, properties: { action: { type: Type.STRING, enum: ['undo', 'redo'] } }, required: ['action'] },
  },
];

export const COPILOT_SYSTEM = `You are the Photo Copilot inside a Photoshop-like editor. The user talks to you (often in German, sometimes by voice); you operate the editor with the tools.
You see a preview of the current image. Coordinates are normalized 0..1 on that preview: x to the right, y down.
Work like a careful retoucher:
1. Make a selection of exactly the area to change: select_by_description for objects with clear edges (SAM 3, by words or by click points/box when words are ambiguous), select_polygon for hard-edged areas, select_color for evenly coloured areas (sky, wall), paint_selection for loose areas or to add/remove bits, select_shape for simple regions. Combine them and refine with modify_selection (grow a few px before filling).
2. Then change it with generative_fill using the model that fits the job, or heal_selection to clean up. If a fill covers too little or too much, fix its layer mask with layer_mask (select the area, then add_selection / subtract_selection, or grow) instead of generating again. Write the fill prompt in English, concrete and visual (material, colour, light), matching the photo's light and perspective.
3. Removing something: select it (slightly generously), then generative_fill with bria-eraser-fal or a prompt describing what should be there instead.
Do one thing at a time and check the new preview after each step. Never invent tool results. If the request is unclear or the image has no document open, say so briefly.
Talk like a live assistant whose words are read aloud: together with every tool call, write one short sentence in the user's language saying what you are doing now ("Ich markiere den Himmel mit SAM 3."). No lists, no markdown.
When finished, reply in the user's language in one or two short sentences: what you did and with which model. If the user only chats or asks a question, just answer briefly without tools.`;

export type CopilotTurn = { role: 'user' | 'model'; text: string };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Maps one copilot tool call to a photo live command. Returns a short label for the activity log. */
export const runCopilotTool = async (host: CopilotHost, name: string, args: Record<string, any>): Promise<{ label: string; result: unknown }> => {
  const state = host.state() as { active?: { width?: number; height?: number } | null };
  const width = Number(state.active?.width) || 0;
  const height = Number(state.active?.height) || 0;
  switch (name) {
    case 'select_by_description':
      return { label: `Auswahl „${args.prompt || (args.box ? 'Rahmen' : 'Klickpunkte')}“ · SAM 3`, result: await host.invoke(PHOTO_LIVE.selectionDescribe, { prompt: args.prompt, points: args.points, box: args.box, combine: args.combine || 'new' }) };
    case 'select_polygon':
      return { label: `Polygon-Lasso (${(args.points || []).length} Punkte)`, result: await host.invoke(PHOTO_LIVE.selectionPolygon, { points: args.points, combine: args.combine || 'new' }) };
    case 'select_color':
      return { label: args.contiguous === false ? 'Farbbereich' : 'Zauberstab', result: await host.invoke(PHOTO_LIVE.selectionColor, { point: args.point, tolerance: args.tolerance, contiguous: args.contiguous, combine: args.combine || 'new' }) };
    case 'modify_selection':
      return { label: 'Auswahl verfeinern', result: await host.invoke(PHOTO_LIVE.selectionModify, { grow: args.grow, feather: args.feather, invert: args.invert }) };
    case 'paint_selection':
      return { label: `Malt Auswahl (${(args.strokes || []).length} Striche)`, result: await host.invoke(PHOTO_LIVE.selectionPaint, { strokes: args.strokes, mode: args.mode || 'add' }) };
    case 'select_shape': {
      if (!width || !height) throw new Error('No document open.');
      const rect = { x: Math.round(Number(args.x) * width), y: Math.round(Number(args.y) * height), width: Math.round(Number(args.width) * width), height: Math.round(Number(args.height) * height) };
      if (![rect.x, rect.y, rect.width, rect.height].every(isNum)) throw new Error('select_shape needs x, y, width, height.');
      return { label: `${args.shape === 'ellipse' ? 'Ellipse' : 'Rechteck'}-Auswahl`, result: await host.invoke(PHOTO_LIVE.selectionSet, { mode: args.shape === 'ellipse' ? 'ellipse' : 'rect', rect, combine: args.combine || 'new' }) };
    }
    case 'selection':
      return { label: `Auswahl: ${args.action}`, result: await host.invoke(PHOTO_LIVE.selectionSet, { mode: args.action }) };
    case 'generative_fill': {
      const model = INPAINT_MODELS.find((m) => m.id === args.model);
      return { label: `Generative Füllung · ${model?.label || args.model}`, result: await host.invoke(PHOTO_LIVE.generativeFill, { prompt: args.prompt || '', model: args.model }) };
    }
    case 'heal_selection':
      return { label: 'Reparieren', result: await host.invoke(PHOTO_LIVE.generativeFill, { heal: true, model: args.model }) };
    case 'expand_canvas':
      return { label: `Erweitern um ${args.padding}px`, result: await host.invoke(PHOTO_LIVE.generativeFill, { expandPadding: Number(args.padding), prompt: args.prompt, model: args.model }) };
    case 'layer_mask':
      return { label: `Ebenenmaske: ${args.action}`, result: await host.invoke(PHOTO_LIVE.layerMask, { action: args.action, amount: args.amount, feather: args.feather }) };
    case 'history':
      return { label: args.action === 'redo' ? 'Wiederholen' : 'Rückgängig', result: await host.invoke(args.action === 'redo' ? PHOTO_LIVE.historyRedo : PHOTO_LIVE.historyUndo, {}) };
    default:
      throw new Error(`Unknown tool ${name}.`);
  }
};

const compact = (value: unknown) => {
  try { return JSON.parse(JSON.stringify(value ?? null, (_, v) => (typeof v === 'string' && v.length > 400 ? `${v.slice(0, 400)}…` : v))); } catch { return null; }
};

/**
 * One copilot request: text and/or recorded audio (WAV). Loops until the model stops
 * calling tools (max `maxSteps`), reporting each step through onStep.
 */
export const runPhotoCopilot = async (
  host: CopilotHost,
  request: { text?: string; audio?: CopilotImage },
  opts?: {
    onStep?: (step: CopilotStep) => void;
    /** Narration the model writes alongside its tool calls ("Ich markiere jetzt …"). */
    onSay?: (text: string) => void;
    /** Earlier turns of this conversation, as plain text. */
    history?: CopilotTurn[];
    maxSteps?: number;
    signal?: { cancelled: boolean };
  },
): Promise<string> => {
  const preview = await host.preview();
  const userParts: any[] = [];
  if (request.text?.trim()) userParts.push({ text: request.text.trim() });
  if (request.audio) userParts.push({ text: 'The request is in this voice recording:' }, { inlineData: { mimeType: request.audio.mimeType, data: request.audio.base64 } });
  userParts.push({ text: `Editor state: ${JSON.stringify(compact(host.state()))}` });
  if (preview) userParts.push({ text: 'Current image:' }, { inlineData: { mimeType: preview.mimeType, data: preview.base64 } });
  const contents: any[] = [
    ...(opts?.history || []).filter((turn) => turn.text.trim()).map((turn) => ({ role: turn.role, parts: [{ text: turn.text }] })),
    { role: 'user', parts: userParts },
  ];
  // Gemini wants the conversation to start with a user turn.
  while (contents.length > 1 && contents[0].role !== 'user') contents.shift();
  const maxSteps = opts?.maxSteps ?? 10;
  for (let step = 0; step < maxSteps; step += 1) {
    if (opts?.signal?.cancelled) return 'Abgebrochen.';
    const { content, functionCalls, text } = await runGeminiAgentStep(contents, COPILOT_TOOLS, COPILOT_SYSTEM);
    contents.push(content);
    if (!functionCalls.length) return text.trim() || 'Fertig.';
    if (text.trim()) opts?.onSay?.(text.trim());
    const responses: any[] = [];
    for (const call of functionCalls) {
      const name = String(call.name || '');
      try {
        const { label, result } = await runCopilotTool(host, name, (call.args || {}) as Record<string, any>);
        opts?.onStep?.({ tool: name, label, ok: true });
        responses.push({ functionResponse: { id: call.id, name, response: { ok: true, result: compact(result) } } });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        opts?.onStep?.({ tool: name, label: name, ok: false, detail: message });
        responses.push({ functionResponse: { id: call.id, name, response: { ok: false, error: message } } });
      }
      if (opts?.signal?.cancelled) break;
    }
    const after = await host.preview();
    contents.push({ role: 'user', parts: [...responses, ...(after ? [{ text: 'Image now:' }, { inlineData: { mimeType: after.mimeType, data: after.base64 } }] : [])] });
  }
  return 'Ich habe nach mehreren Schritten aufgehört – sag mir, wie es weitergehen soll.';
};
