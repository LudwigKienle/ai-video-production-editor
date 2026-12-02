/**
 * MCP tools: 3D Previs (PREVIS page). The previs lives in the PrevisWorkspace and
 * its three.js engine, so every tool goes through a live command the page
 * registers while it is mounted; the tool opens the PREVIS page first.
 */
import { PREVIS_LIVE } from '../../previs/mcpModel.ts';
import { PREVIS_ACTIONS } from '../../previs/types.ts';
import { invokeLiveCommand } from '../liveCommands.ts';
import { registerStudioToolModule, type JsonSchema, type StudioToolContext, type StudioToolModule } from '../toolModules.ts';

const live = (ctx: StudioToolContext, name: string, args: Record<string, unknown> = {}, timeoutMs = 10000) =>
  invokeLiveCommand(name, args, { openWorkspace: () => ctx.actions.setActiveWorkspace('PREVIS'), workspace: 'PREVIS', timeoutMs }) as Promise<Record<string, unknown>>;

const shotRef: Record<string, JsonSchema> = {
  shotNumber: { type: 'integer', description: 'Storyboard shot number.' },
  index: { type: 'integer', minimum: 0, description: 'Shot index in the active scene (0 = first).' },
  shotId: { type: 'string' },
};
const SIZES = ['ECU', 'CU', 'MCU', 'MS', 'MLS', 'WS', 'EWS'];

export const PREVIS_TOOL_MODULE: StudioToolModule = {
  id: 'previs',
  label: '3D Previs',
  tools: [
    {
      name: 'previs_state',
      description: 'Read the 3D previs: scenes (set, actors, props) and per shot its number, size, angle, duration, subjects and actor actions, plus the imported Mixamo clips.',
      parameters: { type: 'object', properties: {} },
      handler: (_args, ctx) => live(ctx, PREVIS_LIVE.state),
    },
    {
      name: 'previs_build_from_storyboard',
      description: 'Build the 3D previs from the Project Space storyboard: one scene per slugline, mannequins for the cast, a camera per shot (size, angle, move from the shot text) and actions from the description. Replaces existing previs scenes.',
      writes: true,
      destructive: true,
      parameters: { type: 'object', properties: {} },
      handler: (_args, ctx) => live(ctx, PREVIS_LIVE.build, {}, 20000),
    },
    {
      name: 'previs_select_scene',
      description: 'Show another previs scene (sceneId from previs_state, or index).',
      writes: true,
      parameters: { type: 'object', properties: { sceneId: { type: 'string' }, index: { type: 'integer', minimum: 0 } } },
      handler: (args, ctx) => live(ctx, PREVIS_LIVE.selectScene, args),
    },
    {
      name: 'previs_set_shot',
      description: 'Change one shot of the active scene: duration, shot size, angle, camera move, framed actors (subjects) or actor actions (beats). Changing size/angle/subjects/move recomputes the camera. Actions: ' + PREVIS_ACTIONS.join(', ') + ', or "clip:<clipId>" for an imported Mixamo clip.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          ...shotRef,
          durationS: { type: 'number', minimum: 0.5, maximum: 30 },
          size: { type: 'string', enum: SIZES },
          angle: { type: 'string', enum: ['eye', 'low', 'high', 'overhead'] },
          move: { type: 'string', enum: ['static', 'push', 'pull', 'truck', 'crane', 'orbit'] },
          description: { type: 'string' },
          subjects: { type: 'array', items: { type: 'string' }, description: 'Actor ids the camera frames.' },
          beats: { type: 'array', items: { type: 'object', properties: { actorId: { type: 'string' }, action: { type: 'string' } }, required: ['actorId', 'action'] } },
        },
      },
      handler: (args, ctx) => live(ctx, PREVIS_LIVE.setShot, args),
    },
    {
      name: 'previs_view_shot',
      description: 'Render one shot of the active scene through its camera and return the frame (at = 0..1 within the shot, default 0.5).',
      parameters: { type: 'object', properties: { ...shotRef, at: { type: 'number', minimum: 0, maximum: 1 } } },
      handler: async (args, ctx) => {
        const view = await live(ctx, PREVIS_LIVE.view, args, 20000);
        const url = String(view.url || '');
        const match = /^data:([^;]+);base64,(.*)$/.exec(url);
        if (!match) throw new Error('No frame.');
        return { __mcpContent: [{ type: 'text', text: String(view.label || '') }, { type: 'image', data: match[2], mimeType: match[1] }] };
      },
    },
    {
      name: 'previs_frames_to_storyboard',
      description: 'Render every shot of the active scene and put the frames into the storyboard as sketches (sketchUrl) with a "Previs:" note.',
      writes: true,
      parameters: { type: 'object', properties: {} },
      handler: (_args, ctx) => live(ctx, PREVIS_LIVE.framesToStoryboard, {}, 60000),
    },
    {
      name: 'previs_record_animatic',
      description: 'Record the active scene as a WebM animatic (real time, camera cuts shot to shot) into the media pool.',
      writes: true,
      parameters: { type: 'object', properties: {} },
      handler: (_args, ctx) => live(ctx, PREVIS_LIVE.recordAnimatic, {}, 600000),
    },
  ],
};

registerStudioToolModule(PREVIS_TOOL_MODULE);
