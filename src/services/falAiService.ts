import { MediaItem } from '../types';
import { getVideoDuration } from '../utils/helpers';
import { recordUsage } from '../utils/usageTracker';
import { getFalVideoCatalogEntry, pickCatalogAspect, pickCatalogDuration } from './falVideoCatalog';
import { byokProxyJson, shouldUseByokProxy } from './byokProxyClient';
import { startTask, type TaskKind } from './taskCenter';
import { generateImageWithBytePlusSeedream, generateVideoWithBytePlusSeedance25, shouldUseBytePlus } from './byteplusService';

const MODELS = {
    GROK_IMAGINE_IMAGE_T2I: 'xai/grok-imagine-image',
    QWEN_IMAGE_MAX_T2I: 'fal-ai/qwen-image-max/text-to-image',
    QWEN_IMAGE_MAX_EDIT: 'fal-ai/qwen-image-max/edit',
    QWEN_IMAGE_21_T2I: 'fal-ai/qwen-image-2.1',
    QWEN_IMAGE_21_EDIT: 'fal-ai/qwen-image-2.1/edit',
    GPT_IMAGE_2_T2I: 'openai/gpt-image-2',
    GPT_IMAGE_2_EDIT: 'openai/gpt-image-2/edit',
    GPT_IMAGE_25_FLARE_T2I: 'openai/gpt-image-2.5/flare/text-to-image',
    GPT_IMAGE_25_FLARE_EDIT: 'openai/gpt-image-2.5/flare/edit',
    GPT_IMAGE_25_SUNBURST_T2I: 'openai/gpt-image-2.5/sunburst/text-to-image',
    GPT_IMAGE_25_SUNBURST_EDIT: 'openai/gpt-image-2.5/sunburst/edit',
    GPT_IMAGE_26_FLARE_T2I: 'openai/gpt-image-2.6/flare/text-to-image',
    GPT_IMAGE_26_FLARE_EDIT: 'openai/gpt-image-2.6/flare/edit',
    GPT_IMAGE_26_SUNBURST_T2I: 'openai/gpt-image-2.6/sunburst/text-to-image',
    GPT_IMAGE_26_SUNBURST_EDIT: 'openai/gpt-image-2.6/sunburst/edit',
    NANO_BANANA_2_T2I: 'fal-ai/nano-banana-2',
    NANO_BANANA_2_EDIT: 'fal-ai/nano-banana-2/edit',
    NANO_BANANA_21_T2I: 'google/nano-banana-2.1',
    NANO_BANANA_21_EDIT: 'google/nano-banana-2.1/edit',
    SEEDREAM_V5_LITE_T2I: 'fal-ai/bytedance/seedream/v5/lite/text-to-image',
    WAN_V27_PRO_T2I: 'fal-ai/wan/v2.7/pro/text-to-image',
    WAN_V27_PRO_EDIT: 'fal-ai/wan/v2.7/pro/edit',
    WAN_V27_T2V: 'fal-ai/wan/v2.7/text-to-video',
    WAN_V27_I2V: 'fal-ai/wan/v2.7/image-to-video',
    WAN_30_T2V: 'alibaba/wan-3.0/text-to-video',
    WAN_30_I2V: 'alibaba/wan-3.0/image-to-video',
    HAPPY_HORSE_T2V: 'alibaba/happy-horse/text-to-video',
    HAPPY_HORSE_I2V: 'alibaba/happy-horse/image-to-video',
    GROK_IMAGINE_IMAGE_EDIT: 'xai/grok-imagine-image/edit',
    LUMA_RAY_2_REFRAME: 'fal-ai/luma-dream-machine/ray-2/reframe',
    KLING_O3_PRO_I2V: 'fal-ai/kling-video/o3/pro/image-to-video',
    KLING_O3_PRO_REFERENCE_V2V: 'fal-ai/kling-video/o3/pro/reference-to-video',
    KLING_V3_PRO_I2V: 'fal-ai/kling-video/v3/pro/image-to-video',
    KLING_V3_PRO_T2V: 'fal-ai/kling-video/v3/pro/text-to-video',
    SEEDANCE_2_I2V: 'bytedance/seedance-2.0/image-to-video',
    SEEDANCE_2_REFERENCE: 'bytedance/seedance-2.0/reference-to-video',
    PIXVERSE_C1_REFERENCE_TO_VIDEO: 'fal-ai/pixverse/c1/reference-to-video',
    CREATIFY_AURORA: 'fal-ai/creatify/aurora',
    GROK_IMAGINE_I2V: 'xai/grok-imagine-video/image-to-video',
    SEEDANCE_25_T2V: 'bytedance/seedance-2.5/text-to-video',
    SEEDANCE_25_I2V: 'bytedance/seedance-2.5/image-to-video',
    SEEDANCE_25_REFERENCE: 'bytedance/seedance-2.5/reference-to-video',
    MINIMAX_H3_REFERENCE: 'minimax/h3/reference-to-video',
    SEEDREAM_V5_PRO_T2I: 'bytedance/seedream/v5/pro/text-to-image',
    SEEDREAM_V5_PRO_EDIT: 'bytedance/seedream/v5/pro/edit',
    SEEDREAM_V55_T2I: 'bytedance/seedream/v5.5/text-to-image',
    SEEDREAM_V55_EDIT: 'bytedance/seedream/v5.5/edit',
    KREA_2_LARGE_T2I: 'krea/v2/large/text-to-image',
    KREA_2_TURBO_T2I: 'fal-ai/krea-2/turbo',
    KREA_3_T2I: 'krea/v3/text-to-image',
    KREA_3_EDIT: 'krea/v3/edit',
    FLUX_3_T2I: 'blackforestlabs/flux-3/text-to-image',
    FLUX_3_EDIT: 'blackforestlabs/flux-3/edit-image',
    FLUX_3_KLEIN_T2I: 'blackforestlabs/flux-3/klein/text-to-image',
    FLUX_3_KLEIN_EDIT: 'blackforestlabs/flux-3/klein/edit-image',
    FLUX_3_T2V: 'blackforestlabs/flux-3/text-to-video',
    FLUX_3_I2V: 'blackforestlabs/flux-3/image-to-video',
    IDEOGRAM_V4_T2I: 'ideogram/v4',
    HUNYUAN3D_V3_IMAGE_TO_3D: 'fal-ai/hunyuan3d-v3/image-to-3d',
    TRELLIS_2_IMAGE_TO_3D: 'fal-ai/trellis-2',
    RODIN_V25_IMAGE_TO_3D: 'fal-ai/hyper3d/rodin/v2.5',
    MESHY_V75_IMAGE_TO_3D: 'meshy/v7.5/image-to-3d',
};

export const FAL_MODEL_IDS = MODELS;

const getFalKeyOptional = () => {
    return localStorage.getItem('fal_api_key');
};

const proxyFalUrl = (url: string) => {
    const isElectron = navigator.userAgent.toLowerCase().includes(' electron/');
    return isElectron ? url : `https://corsproxy.io/?${encodeURIComponent(url)}`;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const toDataUri = (image: { base64: string; mimeType: string }) => {
    return image.base64.startsWith('data:')
        ? image.base64
        : `data:${image.mimeType};base64,${image.base64}`;
};

type FalKlingMultiPrompt = {
    prompt: string;
    duration?: number;
};

type FalKlingElement = {
    type?: 'image' | 'video' | 'text';
    prompt?: string;
    image?: { base64: string; mimeType: string };
    video?: { base64: string; mimeType: string };
    imageUrls?: Array<{ base64: string; mimeType: string }>;
    weight?: number;
};

const toFalMultiPrompt = (multiPrompt?: FalKlingMultiPrompt[]) => {
    if (!Array.isArray(multiPrompt) || multiPrompt.length === 0) return undefined;
    const mapped = multiPrompt
        .map((entry) => ({
            prompt: String(entry?.prompt || '').trim(),
            duration: Number(entry?.duration) > 0 ? Number(entry.duration) : undefined,
        }))
        .filter((entry) => !!entry.prompt);
    return mapped.length > 0 ? mapped : undefined;
};

const toFalElements = (elements?: FalKlingElement[]) => {
    if (!Array.isArray(elements) || elements.length === 0) return undefined;
    const mapped = elements
        .map((element) => {
            const prompt = typeof element?.prompt === 'string' ? element.prompt.trim() : '';
            const type = element?.type || (element?.video ? 'video' : element?.image ? 'image' : prompt ? 'text' : undefined);
            const payload: Record<string, any> = {};
            if (type) payload.type = type;
            if (prompt) payload.prompt = prompt;
            if (element?.image) payload.image_url = toDataUri(element.image);
            if (element?.video) payload.video_url = toDataUri(element.video);
            if (Array.isArray(element?.imageUrls) && element.imageUrls.length > 0) {
                payload.image_urls = element.imageUrls.map((img) => toDataUri(img));
            }
            if (typeof element?.weight === 'number' && Number.isFinite(element.weight)) {
                payload.weight = element.weight;
            }
            return payload;
        })
        .filter((payload) => Object.keys(payload).length > 0);
    return mapped.length > 0 ? mapped : undefined;
};

const normalizeVoiceIds = (voiceIds?: string[]) => {
    if (!Array.isArray(voiceIds)) return undefined;
    const ids = voiceIds.map((id) => String(id || '').trim()).filter(Boolean);
    return ids.length > 0 ? ids : undefined;
};

const clampDurationSeconds = (value: number | undefined, fallback = 5) => {
    return clampDurationRange(value, fallback, 3, 15);
};

const clampDurationRange = (value: number | undefined, fallback: number, min: number, max: number) => {
    if (!Number.isFinite(value)) return fallback;
    const rounded = Math.round(value as number);
    return Math.min(max, Math.max(min, rounded));
};

export const collectFalImageUrls = (payload: any): string[] => {
    if (!payload) return [];
    if (typeof payload === 'string') return [payload];
    if (Array.isArray(payload)) return payload.flatMap(collectFalImageUrls);

    if (typeof payload === 'object') {
        if (typeof payload.url === 'string') return [payload.url];
        if (typeof payload.image_url === 'string') return [payload.image_url];
        if (typeof payload.image === 'string') return [payload.image];
        if (Array.isArray(payload.images)) return collectFalImageUrls(payload.images);
        if (Array.isArray(payload.output)) return collectFalImageUrls(payload.output);
        if (Array.isArray(payload.result)) return collectFalImageUrls(payload.result);
        if (payload.data) return collectFalImageUrls(payload.data);
    }

    return [];
};

const collectFalVideoUrls = (payload: any): string[] => {
    if (!payload) return [];
    if (typeof payload === 'string') return [payload];
    if (Array.isArray(payload)) return payload.flatMap(collectFalVideoUrls);

    if (typeof payload === 'object') {
        if (payload.video && typeof payload.video.url === 'string') return [payload.video.url];
        if (typeof payload.url === 'string' && typeof payload.content_type === 'string' && payload.content_type.startsWith('video/')) {
            return [payload.url];
        }
        if (Array.isArray(payload.videos)) return payload.videos.flatMap(collectFalVideoUrls);
        if (Array.isArray(payload.output)) return collectFalVideoUrls(payload.output);
        if (Array.isArray(payload.result)) return collectFalVideoUrls(payload.result);
        if (payload.data) return collectFalVideoUrls(payload.data);
    }

    return [];
};

const inferFalKind = (model: string): 'video' | 'edit' | 'image' => {
    const normalized = (model || '').toLowerCase();
    if (normalized === MODELS.MESHY_V75_IMAGE_TO_3D) return 'edit';
    if (
        normalized.includes('video')
        || normalized.includes('kling')
        || normalized.includes('aurora')
        || normalized.includes('reframe')
        || normalized.includes('luma')
        || normalized.includes('ray-2')
    ) {
        return 'video';
    }
    if (normalized.includes('edit') || normalized.includes('multi-angle') || normalized.includes('multiangle')) {
        return 'edit';
    }
    return 'image';
};

const toOptionalInteger = (value: number | undefined) => {
    if (!Number.isFinite(value)) return undefined;
    return Math.round(value as number);
};


const describeFalModel = (model: string) => {
    const tail = model.split('/').filter(Boolean);
    const name = tail.slice(-3).join(' / ').replace(/-/g, ' ');
    return name.charAt(0).toUpperCase() + name.slice(1);
};

const falTaskKind = (model: string): TaskKind => {
    const normalized = model.toLowerCase();
    if (normalized.includes('3d') || normalized.includes('trellis') || normalized.includes('rodin')) return '3d';
    const kind = inferFalKind(model);
    if (kind === 'video' && !/video-to-audio/.test(normalized)) return 'video';
    if (/sam-audio|mirelo|sfx|video-to-audio|text-to-audio|music|speech|tts/.test(normalized)) return 'audio';
    return kind === 'video' ? 'video' : 'image';
};

const falEstimateMs = (model: string) => {
    const kind = falTaskKind(model);
    if (kind === 'video') return 150_000;
    if (kind === '3d') return 120_000;
    return 25_000;
};

const runFalInner = async (model: string, input: Record<string, any>) => {
    const token = getFalKeyOptional();
    const url = `https://fal.run/${model}`;
    if (!token && shouldUseByokProxy('fal')) {
        return byokProxyJson<any>({
            provider: 'fal',
            url,
            method: 'POST',
            body: input,
            usage: {
                kind: inferFalKind(model),
                model,
                units: 1,
            },
            meta: {
                billable: true,
                note: `FAL request ${model}`,
            },
        });
    }
    if (!token) {
        throw new Error('FAL API key is missing. Add it in Settings.');
    }

    const response = await fetch(proxyFalUrl(url), {
        method: 'POST',
        headers: {
            'Authorization': `Key ${token}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(input),
    });

    if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        throw new Error(`FAL API Error (${response.status}): ${errorText || response.statusText}`);
    }

    return response.json();
};

type FalQueueStatus = {
    request_id?: string;
    status?: string;
    response_url?: string;
    status_url?: string;
    cancel_url?: string;
    error?: string;
};

const runFal = async (model: string, input: Record<string, any>) => {
    const task = startTask({ label: describeFalModel(model), kind: falTaskKind(model), provider: 'fal', estimatedMs: falEstimateMs(model), message: 'Generating…' });
    try {
        const output = await runFalInner(model, input);
        task.complete();
        return output;
    } catch (error) {
        task.fail(error);
        throw error;
    }
};

const runFalQueueInner = async (
    model: string,
    input: Record<string, any>,
    opts?: { pollIntervalMs?: number; maxChecks?: number },
    onStatus?: (status: string, checks: number) => void,
    control?: { onQueued?: (cancelUrl: string | null) => void; isCancelled?: () => boolean },
) => {
    const token = getFalKeyOptional();
    const url = `https://queue.fal.run/${model}`;
    const proxyHeaders = model === MODELS.MESHY_V75_IMAGE_TO_3D
        ? { 'User-Agent': 'ai-video-production-editor' }
        : undefined;
    const start = token
        ? (await (async () => {
            const response = await fetch(proxyFalUrl(url), {
                method: 'POST',
                headers: {
                    'Authorization': `Key ${token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(input),
            });

            if (!response.ok) {
                const errorText = await response.text().catch(() => '');
                throw new Error(`FAL Queue Error (${response.status}): ${errorText || response.statusText}`);
            }
            return response.json().catch(() => ({}));
        })()) as FalQueueStatus
        : shouldUseByokProxy('fal')
            ? await byokProxyJson<FalQueueStatus>({
                provider: 'fal',
                url,
                method: 'POST',
                headers: proxyHeaders,
                body: input,
                usage: {
                    kind: inferFalKind(model),
                    model,
                    units: 1,
                },
                meta: {
                    billable: true,
                    note: `FAL queue request ${model}`,
                },
            })
            : (() => { throw new Error('FAL API key is missing. Add it in Settings.'); })();

    const requestId = start.request_id;
    if (!requestId) {
        throw new Error('FAL Queue did not return a request_id.');
    }
    control?.onQueued?.(start.cancel_url || (token ? `https://queue.fal.run/${model}/requests/${requestId}/cancel` : null));

    let status = (start.status || '').toUpperCase();
    let responseUrl = start.response_url;
    let statusUrl = start.status_url || `https://queue.fal.run/${model}/requests/${requestId}/status`;

    const pollIntervalMs = opts?.pollIntervalMs ?? 5000;
    const maxChecks = opts?.maxChecks ?? 120;

    let checks = 0;
    while (checks < maxChecks) {
        if (status === 'COMPLETED') {
            break;
        }
        if (status === 'FAILED' || status === 'ERROR' || status === 'CANCELED') {
            throw new Error(`FAL Queue failed (${status}).`);
        }
        checks += 1;
        onStatus?.(status, checks);
        if (control?.isCancelled?.()) {
            throw new Error('Cancelled.');
        }
        await sleep(pollIntervalMs);

        const statusBody = token
            ? (await (async () => {
                const statusResponse = await fetch(proxyFalUrl(statusUrl), {
                    headers: {
                        'Authorization': `Key ${token}`,
                    },
                });
                if (!statusResponse.ok) {
                    const errorText = await statusResponse.text().catch(() => '');
                    throw new Error(`FAL Queue status error (${statusResponse.status}): ${errorText || statusResponse.statusText}`);
                }
                return statusResponse.json().catch(() => ({}));
            })()) as FalQueueStatus
            : await byokProxyJson<FalQueueStatus>({
                provider: 'fal',
                url: statusUrl,
                method: 'GET',
                headers: proxyHeaders,
                usage: {
                    kind: 'other',
                    model: `${model}/status`,
                    units: 1,
                },
                meta: {
                    billable: false,
                    note: `FAL queue status ${model}`,
                },
            });

        status = (statusBody.status || status).toUpperCase();
        if (statusBody.response_url) {
            responseUrl = statusBody.response_url;
        }
        if (statusBody.status_url) {
            statusUrl = statusBody.status_url;
        }
        if (statusBody.error) {
            throw new Error(`FAL Queue error: ${statusBody.error}`);
        }
    }

    if (status !== 'COMPLETED') {
        throw new Error('FAL Queue timed out before completion.');
    }

    const resultUrl = responseUrl || `https://queue.fal.run/${model}/requests/${requestId}`;
    if (!token) {
        return byokProxyJson<any>({
            provider: 'fal',
            url: resultUrl,
            method: 'GET',
            headers: proxyHeaders,
            usage: {
                kind: 'other',
                model: `${model}/result`,
                units: 1,
            },
            meta: {
                billable: false,
                note: `FAL queue result ${model}`,
            },
        });
    }

    const resultResponse = await fetch(proxyFalUrl(resultUrl), {
        headers: {
            'Authorization': `Key ${token}`,
        },
    });

    if (!resultResponse.ok) {
        const errorText = await resultResponse.text().catch(() => '');
        throw new Error(`FAL Queue result error (${resultResponse.status}): ${errorText || resultResponse.statusText}`);
    }

    return resultResponse.json();
};

export const runFalQueue = async (
    model: string,
    input: Record<string, any>,
    opts?: { pollIntervalMs?: number; maxChecks?: number }
) => {
    // Cancel from the Activity drawer: flag the poll loop and tell fal's queue to drop the request.
    let cancelUrl: string | null = null;
    let cancelled = false;
    const task = startTask({
        label: describeFalModel(model),
        kind: falTaskKind(model),
        provider: 'fal',
        estimatedMs: falEstimateMs(model),
        message: 'Queued…',
        cancel: () => {
            cancelled = true;
            const token = getFalKeyOptional();
            if (cancelUrl && token) {
                fetch(proxyFalUrl(cancelUrl), { method: 'PUT', headers: { Authorization: `Key ${token}` } }).catch(() => undefined);
            }
        },
    });
    try {
        const output = await runFalQueueInner(model, input, opts, (status) => {
            task.update({ message: status === 'IN_PROGRESS' ? 'Rendering…' : status === 'IN_QUEUE' ? 'Waiting in queue…' : status ? status.toLowerCase() : 'Working…' });
        }, { onQueued: (url) => { cancelUrl = url; }, isCancelled: () => cancelled });
        task.complete();
        return output;
    } catch (error) {
        task.fail(error);
        throw error;
    }
};

export const editImageWithFalQwenMultiAngle = async (
    prompt: string,
    image: { base64: string; mimeType: string } | Array<{ base64: string; mimeType: string }>,
    opts?: { numOutputs?: number }
): Promise<MediaItem[]> => {
    const images = Array.isArray(image) ? image : [image];
    const imageUrls = images
        .filter((item) => !!item?.base64)
        .map((item) => toDataUri(item));
    if (imageUrls.length === 0) {
        throw new Error('FAL Qwen Image Max Edit requires at least one reference image.');
    }

    const input: Record<string, any> = {
        prompt,
        image_urls: imageUrls,
    };
    if (opts?.numOutputs) {
        input.num_images = opts.numOutputs;
    }

    const output = await runFalQueue(MODELS.QWEN_IMAGE_MAX_EDIT, input);
    const urls = Array.from(new Set(collectFalImageUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Qwen Image Max Edit returned no images.');
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.QWEN_IMAGE_MAX_EDIT,
        kind: 'edit',
        units: 1,
        unitLabel: 'request',
        note: 'FAL Qwen Image Max edit',
    });

    return urls.map((url, index) => ({
        id: `fal-qwen-max-${Date.now()}-${index}`,
        name: `fal_qwen_max_${prompt.slice(0, 10)}_${index + 1}.png`,
        type: 'image',
        url,
        source: 'generated',
    }));
};

export const editImageWithFalGptImage2 = async (
    prompt: string,
    image: { base64: string; mimeType: string } | Array<{ base64: string; mimeType: string }>,
    opts?: {
        aspectRatio?: '16:9' | '9:16' | '1:1' | '4:3' | '3:4';
        numOutputs?: number;
        quality?: 'low' | 'medium' | 'high';
        outputFormat?: 'jpeg' | 'png' | 'webp';
    }
): Promise<MediaItem[]> => {
    const images = Array.isArray(image) ? image : [image];
    const imageUrls = images
        .filter((item) => !!item?.base64)
        .map((item) => toDataUri(item));
    if (imageUrls.length === 0) {
        throw new Error('FAL GPT Image 2 Edit requires at least one reference image.');
    }

    const input: Record<string, any> = {
        prompt,
        image_urls: imageUrls,
        quality: opts?.quality || 'high',
        output_format: opts?.outputFormat || 'png',
    };
    if (opts?.aspectRatio) {
        input.image_size = mapQwenMaxImageSize(opts.aspectRatio);
    }
    if (opts?.numOutputs) {
        input.num_images = opts.numOutputs;
    }

    const output = await runFalQueue(MODELS.GPT_IMAGE_2_EDIT, input);
    const urls = Array.from(new Set(collectFalImageUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL GPT Image 2 Edit returned no images.');
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.GPT_IMAGE_2_EDIT,
        kind: 'edit',
        units: 1,
        unitLabel: 'request',
        note: 'FAL GPT Image 2 edit',
    });

    return urls.map((url, index) => ({
        id: `fal-gpt-image-2-edit-${Date.now()}-${index}`,
        name: `fal_gpt_image_2_edit_${prompt.slice(0, 10)}_${index + 1}.png`,
        type: 'image',
        url,
        source: 'generated',
    }));
};

export const generateImageWithFalGptImage2 = async (
    prompt: string,
    opts?: {
        aspectRatio?: '16:9' | '9:16' | '1:1' | '4:3' | '3:4';
        numOutputs?: number;
        quality?: 'low' | 'medium' | 'high';
        outputFormat?: 'jpeg' | 'png' | 'webp';
    }
): Promise<MediaItem> => {
    const input: Record<string, any> = {
        prompt,
        image_size: mapQwenMaxImageSize(opts?.aspectRatio),
        quality: opts?.quality || 'high',
        output_format: opts?.outputFormat || 'png',
    };
    if (opts?.numOutputs) {
        input.num_images = opts.numOutputs;
    }

    const output = await runFalQueue(MODELS.GPT_IMAGE_2_T2I, input);
    const urls = Array.from(new Set(collectFalImageUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL GPT Image 2 text-to-image returned no images.');
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.GPT_IMAGE_2_T2I,
        kind: 'image',
        units: 1,
        unitLabel: 'image',
        note: 'FAL GPT Image 2 text-to-image',
    });

    return {
        id: `fal-gpt-image-2-t2i-${Date.now()}`,
        name: `fal_gpt_image_2_t2i_${prompt.slice(0, 16) || 'image'}.png`,
        type: 'image',
        url: urls[0],
        source: 'generated',
    };
};

const mapQwenMaxImageSize = (aspectRatio?: '16:9' | '9:16' | '1:1' | '4:3' | '3:4') => {
    switch (aspectRatio) {
        case '16:9':
            return 'landscape_16_9';
        case '9:16':
            return 'portrait_16_9';
        case '4:3':
            return 'landscape_4_3';
        case '3:4':
            return 'portrait_4_3';
        case '1:1':
        default:
            return 'square_hd';
    }
};

const mapSeedreamV5LiteImageSize = (aspectRatio?: '16:9' | '9:16' | '1:1' | '4:3' | '3:4') => {
    switch (aspectRatio) {
        case '16:9':
            return 'landscape_16_9';
        case '9:16':
            return 'portrait_16_9';
        case '4:3':
            return 'landscape_4_3';
        case '3:4':
            return 'portrait_4_3';
        case '1:1':
        default:
            return 'square_hd';
    }
};

type FalWanImageAspectRatio = '16:9' | '9:16' | '1:1' | '4:3' | '3:4';
type FalWanVideoAspectRatio = FalWanImageAspectRatio;
type FalWanVideoResolution = '720p' | '1080p';
type FalHappyHorseAspectRatio = FalWanImageAspectRatio;
type FalHappyHorseResolution = '720p' | '1080p';
type FalSeedanceVideoAspectRatio = 'auto' | '21:9' | '16:9' | '4:3' | '1:1' | '3:4' | '9:16';
type FalSeedanceVideoResolution = '480p' | '720p';
type FalPixverseAspectRatio = '16:9' | '4:3' | '1:1' | '3:4' | '9:16' | '2:3' | '3:2' | '21:9';
type FalPixverseResolution = '360p' | '540p' | '720p' | '1080p';
type FalPixverseReferenceType = 'subject' | 'background';

const normalizeFalSeedanceDuration = (value: number | 'auto' | undefined): 'auto' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | '11' | '12' | '13' | '14' | '15' => {
    if (value === 'auto') return 'auto';
    const normalized = clampDurationRange(typeof value === 'number' ? value : undefined, 10, 4, 15);
    return String(normalized) as '4' | '5' | '6' | '7' | '8' | '9' | '10' | '11' | '12' | '13' | '14' | '15';
};

const mapWanV27ImageSize = (aspectRatio?: FalWanImageAspectRatio) => {
    switch (aspectRatio) {
        case '16:9':
            return 'landscape_16_9';
        case '9:16':
            return 'portrait_16_9';
        case '4:3':
            return 'landscape_4_3';
        case '3:4':
            return 'portrait_4_3';
        case '1:1':
        default:
            return 'square_hd';
    }
};

type FalNanoBananaAspectRatio =
    | '21:9'
    | '16:9'
    | '3:2'
    | '4:3'
    | '5:4'
    | '1:1'
    | '4:5'
    | '3:4'
    | '2:3'
    | '9:16'
    | 'auto';

type FalNanoBananaResolution = '0.5K' | '1K' | '2K' | '4K';

const normalizeFalNanoBananaAspectRatio = (aspectRatio?: string): FalNanoBananaAspectRatio => {
    const allowed = new Set<FalNanoBananaAspectRatio>([
        '21:9',
        '16:9',
        '3:2',
        '4:3',
        '5:4',
        '1:1',
        '4:5',
        '3:4',
        '2:3',
        '9:16',
        'auto',
    ]);
    const value = String(aspectRatio || '').trim() as FalNanoBananaAspectRatio;
    return allowed.has(value) ? value : 'auto';
};

const normalizeFalNanoBananaResolution = (resolution?: string, version: FalNanoBananaVersion = '2'): FalNanoBananaResolution => {
    switch (resolution) {
        case '0.5K':
            return version === '2.1' ? '1K' : '0.5K';
        case '2K':
        case '4K':
            return resolution;
        default:
            return '1K';
    }
};

export type FalNanoBananaVersion = '2' | '2.1';

const falNanoBananaEndpoint = (version: FalNanoBananaVersion, kind: 't2i' | 'edit') => {
    if (version === '2.1') return kind === 't2i' ? MODELS.NANO_BANANA_21_T2I : MODELS.NANO_BANANA_21_EDIT;
    return kind === 't2i' ? MODELS.NANO_BANANA_2_T2I : MODELS.NANO_BANANA_2_EDIT;
};

export const generateImageWithFalNanoBanana2 = async (
    prompt: string,
    opts?: {
        aspectRatio?: FalNanoBananaAspectRatio;
        resolution?: FalNanoBananaResolution;
        numOutputs?: number;
        enableWebSearch?: boolean;
        version?: FalNanoBananaVersion;
    }
): Promise<MediaItem> => {
    const version = opts?.version || '2';
    const endpoint = falNanoBananaEndpoint(version, 't2i');
    const label = `FAL Nano Banana ${version}`;
    const input: Record<string, any> = {
        prompt,
        aspect_ratio: normalizeFalNanoBananaAspectRatio(opts?.aspectRatio),
        resolution: normalizeFalNanoBananaResolution(opts?.resolution, version),
    };
    if (opts?.numOutputs) {
        input.num_images = opts.numOutputs;
    }
    if (typeof opts?.enableWebSearch === 'boolean') {
        input.enable_web_search = opts.enableWebSearch;
    }

    const output = await runFal(endpoint, input);
    const urls = Array.from(new Set(collectFalImageUrls(output)));

    if (urls.length === 0) {
        throw new Error(`${label} text-to-image returned no images.`);
    }

    const url = urls[0];
    recordUsage({
        provider: 'fal',
        model: endpoint,
        kind: 'image',
        units: 1,
        unitLabel: 'image',
        note: `${label} text-to-image`,
    });

    const slug = version === '2.1' ? 'nano_banana_2_1' : 'nano_banana_2';
    return {
        id: `fal-${slug.replace(/_/g, '-')}-t2i-${Date.now()}`,
        name: `fal_${slug}_${prompt.slice(0, 16) || 'image'}.png`,
        type: 'image',
        url,
        source: 'generated',
    };
};

export const editImageWithFalNanoBanana2 = async (
    prompt: string,
    image: { base64: string; mimeType: string } | Array<{ base64: string; mimeType: string }>,
    opts?: {
        aspectRatio?: FalNanoBananaAspectRatio;
        resolution?: FalNanoBananaResolution;
        numOutputs?: number;
        enableWebSearch?: boolean;
        version?: FalNanoBananaVersion;
    }
): Promise<MediaItem[]> => {
    const version = opts?.version || '2';
    const endpoint = falNanoBananaEndpoint(version, 'edit');
    const label = `FAL Nano Banana ${version} Edit`;
    const maxImages = version === '2.1' ? 14 : Number.POSITIVE_INFINITY;
    const images = Array.isArray(image) ? image : [image];
    const imageUrls = images
        .filter((item) => !!item?.base64)
        .slice(0, maxImages)
        .map((item) => toDataUri(item));
    if (imageUrls.length === 0) {
        throw new Error(`${label} requires at least one reference image.`);
    }

    const input: Record<string, any> = {
        prompt,
        image_urls: imageUrls,
        aspect_ratio: normalizeFalNanoBananaAspectRatio(opts?.aspectRatio),
        resolution: normalizeFalNanoBananaResolution(opts?.resolution, version),
    };
    if (opts?.numOutputs) {
        input.num_images = opts.numOutputs;
    }
    if (typeof opts?.enableWebSearch === 'boolean') {
        input.enable_web_search = opts.enableWebSearch;
    }

    const output = await runFal(endpoint, input);
    const urls = Array.from(new Set(collectFalImageUrls(output)));

    if (urls.length === 0) {
        throw new Error(`${label} returned no images.`);
    }

    recordUsage({
        provider: 'fal',
        model: endpoint,
        kind: 'edit',
        units: 1,
        unitLabel: 'request',
        note: label,
    });

    const slug = version === '2.1' ? 'nano_banana_2_1' : 'nano_banana_2';
    return urls.map((url, index) => ({
        id: `fal-${slug.replace(/_/g, '-')}-edit-${Date.now()}-${index}`,
        name: `fal_${slug}_edit_${prompt.slice(0, 10)}_${index + 1}.png`,
        type: 'image',
        url,
        source: 'generated',
    }));
};

export const generateImageWithFalQwenImageMax = async (
    prompt: string,
    opts?: { aspectRatio?: '16:9' | '9:16' | '1:1' | '4:3' | '3:4'; numOutputs?: number }
): Promise<MediaItem> => {
    const input: Record<string, any> = {
        prompt,
        image_size: mapQwenMaxImageSize(opts?.aspectRatio),
    };
    if (opts?.numOutputs) {
        input.num_images = opts.numOutputs;
    }

    const output = await runFal(MODELS.QWEN_IMAGE_MAX_T2I, input);
    const urls = Array.from(new Set(collectFalImageUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Qwen Image Max text-to-image returned no images.');
    }

    const url = urls[0];
    recordUsage({
        provider: 'fal',
        model: MODELS.QWEN_IMAGE_MAX_T2I,
        kind: 'image',
        units: 1,
        unitLabel: 'image',
        note: 'FAL Qwen Image Max text-to-image',
    });

    return {
        id: `fal-qwen-max-t2i-${Date.now()}`,
        name: `fal_qwen_max_t2i_${prompt.slice(0, 16) || 'image'}.png`,
        type: 'image',
        url,
        source: 'generated',
    };
};

type FalQwen21Aspect = '16:9' | '9:16' | '1:1' | '4:3' | '3:4';
export type FalQwenImage21Options = {
    aspectRatio?: FalQwen21Aspect;
    /** 1K uses fal's size presets; 2K and 4K ask for a ~2K frame (the model's native ceiling). */
    imageSize?: '1K' | '2K' | '4K';
    negativePrompt?: string;
    numOutputs?: number;
};

const QWEN_21_2K_SIZES: Record<FalQwen21Aspect, { width: number; height: number }> = {
    '16:9': { width: 2048, height: 1152 },
    '9:16': { width: 1152, height: 2048 },
    '1:1': { width: 1536, height: 1536 },
    '4:3': { width: 1792, height: 1344 },
    '3:4': { width: 1344, height: 1792 },
};

/** Request fields shared by Qwen Image 2.1 text-to-image and edit, plus the billed megapixels (fal: $0.02/MP, rounded up). */
const qwenImage21Input = (prompt: string, opts?: FalQwenImage21Options) => {
    const aspect = opts?.aspectRatio || '16:9';
    const large = opts?.imageSize === '2K' || opts?.imageSize === '4K';
    const input: Record<string, any> = {
        prompt,
        image_size: large ? QWEN_21_2K_SIZES[aspect] : mapQwenMaxImageSize(aspect),
        output_format: 'png',
    };
    if (opts?.negativePrompt) input.negative_prompt = opts.negativePrompt;
    if (opts?.numOutputs) input.num_images = opts.numOutputs;
    const size = large ? QWEN_21_2K_SIZES[aspect] : { width: 1024, height: 1024 };
    return { input, megapixels: Math.max(1, Math.ceil((size.width * size.height) / 1_000_000)) };
};

export const generateImageWithFalQwenImage21 = async (
    prompt: string,
    opts?: FalQwenImage21Options
): Promise<MediaItem> => {
    const { input, megapixels } = qwenImage21Input(prompt, opts);
    const output = await runFalQueue(MODELS.QWEN_IMAGE_21_T2I, input);
    const urls = Array.from(new Set(collectFalImageUrls(output)));
    if (urls.length === 0) {
        throw new Error('FAL Qwen Image 2.1 returned no images.');
    }
    recordUsage({
        provider: 'fal',
        model: MODELS.QWEN_IMAGE_21_T2I,
        kind: 'image',
        units: megapixels * urls.length,
        unitLabel: 'image',
        note: 'FAL Qwen Image 2.1 text-to-image (units = billed megapixels)',
    });
    return {
        id: `fal-qwen-21-t2i-${Date.now()}`,
        name: `fal_qwen_image_2_1_${prompt.slice(0, 16) || 'image'}.png`,
        type: 'image',
        url: urls[0],
        source: 'generated',
    };
};

/** Qwen Image 2.1 edit: combines up to 10 ordered reference images following the prompt. */
export const editImageWithFalQwenImage21 = async (
    prompt: string,
    image: { base64: string; mimeType: string } | Array<{ base64: string; mimeType: string }>,
    opts?: FalQwenImage21Options
): Promise<MediaItem[]> => {
    const images = Array.isArray(image) ? image : [image];
    const imageUrls = images
        .filter((item) => !!item?.base64)
        .slice(0, 10)
        .map((item) => toDataUri(item));
    if (imageUrls.length === 0) {
        throw new Error('FAL Qwen Image 2.1 Edit requires at least one reference image.');
    }
    const { input, megapixels } = qwenImage21Input(prompt, opts);
    input.image_urls = imageUrls;
    const output = await runFalQueue(MODELS.QWEN_IMAGE_21_EDIT, input);
    const urls = Array.from(new Set(collectFalImageUrls(output)));
    if (urls.length === 0) {
        throw new Error('FAL Qwen Image 2.1 Edit returned no images.');
    }
    recordUsage({
        provider: 'fal',
        model: MODELS.QWEN_IMAGE_21_EDIT,
        kind: 'edit',
        units: megapixels * urls.length,
        unitLabel: 'request',
        note: 'FAL Qwen Image 2.1 edit (units = billed megapixels)',
    });
    return urls.map((url, index) => ({
        id: `fal-qwen-21-edit-${Date.now()}-${index}`,
        name: `fal_qwen_image_2_1_edit_${prompt.slice(0, 10)}_${index + 1}.png`,
        type: 'image',
        url,
        source: 'generated',
    }));
};

export const generateImageWithFalSeedreamV5Lite = async (
    prompt: string,
    opts?: { aspectRatio?: '16:9' | '9:16' | '1:1' | '4:3' | '3:4'; numOutputs?: number }
): Promise<MediaItem> => {
    const input: Record<string, any> = {
        prompt,
        image_size: mapSeedreamV5LiteImageSize(opts?.aspectRatio),
    };
    if (opts?.numOutputs) {
        input.num_images = opts.numOutputs;
    }

    const output = await runFal(MODELS.SEEDREAM_V5_LITE_T2I, input);
    const urls = Array.from(new Set(collectFalImageUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Seedream v5 Lite text-to-image returned no images.');
    }

    const url = urls[0];
    recordUsage({
        provider: 'fal',
        model: MODELS.SEEDREAM_V5_LITE_T2I,
        kind: 'image',
        units: 1,
        unitLabel: 'image',
        note: 'FAL Seedream v5 Lite text-to-image',
    });

    return {
        id: `fal-seedream-v5-lite-t2i-${Date.now()}`,
        name: `fal_seedream_v5_lite_t2i_${prompt.slice(0, 16) || 'image'}.png`,
        type: 'image',
        url,
        source: 'generated',
    };
};

export const generateImageWithFalWanV27Pro = async (
    prompt: string,
    opts?: {
        aspectRatio?: FalWanImageAspectRatio;
        numOutputs?: number;
        negativePrompt?: string;
        enablePromptExpansion?: boolean;
    }
): Promise<MediaItem> => {
    const input: Record<string, any> = {
        prompt,
        image_size: mapWanV27ImageSize(opts?.aspectRatio),
    };
    if (opts?.numOutputs) {
        input.num_images = opts.numOutputs;
    }
    if (opts?.negativePrompt) {
        input.negative_prompt = opts.negativePrompt;
    }
    if (typeof opts?.enablePromptExpansion === 'boolean') {
        input.enable_prompt_expansion = opts.enablePromptExpansion;
    }

    const output = await runFalQueue(MODELS.WAN_V27_PRO_T2I, input, {
        pollIntervalMs: 4000,
        maxChecks: 180,
    });
    const urls = Array.from(new Set(collectFalImageUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL WAN 2.7 Pro text-to-image returned no images.');
    }

    const url = urls[0];
    recordUsage({
        provider: 'fal',
        model: MODELS.WAN_V27_PRO_T2I,
        kind: 'image',
        units: 1,
        unitLabel: 'image',
        note: 'FAL WAN 2.7 Pro text-to-image',
    });

    return {
        id: `fal-wan-v27-pro-t2i-${Date.now()}`,
        name: `fal_wan_v27_pro_${prompt.slice(0, 16) || 'image'}.png`,
        type: 'image',
        url,
        source: 'generated',
    };
};

export const editImageWithFalWanV27Pro = async (
    prompt: string,
    image: { base64: string; mimeType: string } | Array<{ base64: string; mimeType: string }>,
    opts?: {
        aspectRatio?: FalWanImageAspectRatio;
        numOutputs?: number;
        negativePrompt?: string;
        enablePromptExpansion?: boolean;
    }
): Promise<MediaItem[]> => {
    const images = Array.isArray(image) ? image : [image];
    const imageUrls = images
        .filter((item) => !!item?.base64)
        .map((item) => toDataUri(item));
    if (imageUrls.length === 0) {
        throw new Error('FAL WAN 2.7 Pro Edit requires at least one reference image.');
    }

    const input: Record<string, any> = {
        prompt,
        image_urls: imageUrls,
        image_size: mapWanV27ImageSize(opts?.aspectRatio),
    };
    if (opts?.numOutputs) {
        input.num_images = opts.numOutputs;
    }
    if (opts?.negativePrompt) {
        input.negative_prompt = opts.negativePrompt;
    }
    if (typeof opts?.enablePromptExpansion === 'boolean') {
        input.enable_prompt_expansion = opts.enablePromptExpansion;
    }

    const output = await runFalQueue(MODELS.WAN_V27_PRO_EDIT, input, {
        pollIntervalMs: 4000,
        maxChecks: 180,
    });
    const urls = Array.from(new Set(collectFalImageUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL WAN 2.7 Pro Edit returned no images.');
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.WAN_V27_PRO_EDIT,
        kind: 'edit',
        units: 1,
        unitLabel: 'request',
        note: 'FAL WAN 2.7 Pro edit',
    });

    return urls.map((url, index) => ({
        id: `fal-wan-v27-pro-edit-${Date.now()}-${index}`,
        name: `fal_wan_v27_pro_edit_${prompt.slice(0, 10)}_${index + 1}.png`,
        type: 'image',
        url,
        source: 'generated',
    }));
};

export const generateImageWithFalGrokImagine = async (
    prompt: string,
    opts?: { aspectRatio?: '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '3:2' | '2:3' | 'auto' }
): Promise<MediaItem> => {
    const input: Record<string, any> = { prompt };
    if (opts?.aspectRatio) {
        input.aspect_ratio = opts.aspectRatio;
    }

    const output = await runFal(MODELS.GROK_IMAGINE_IMAGE_T2I, input);
    const urls = Array.from(new Set(collectFalImageUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Grok Imagine text-to-image returned no images.');
    }

    const url = urls[0];
    recordUsage({
        provider: 'fal',
        model: MODELS.GROK_IMAGINE_IMAGE_T2I,
        kind: 'image',
        units: 1,
        unitLabel: 'image',
        note: 'FAL Grok Imagine text-to-image',
    });

    return {
        id: `fal-grok-t2i-${Date.now()}`,
        name: `fal_grok_t2i_${prompt.slice(0, 16) || 'image'}.png`,
        type: 'image',
        url,
        source: 'generated',
    };
};

export const editImageWithFalGrokImagine = async (
    prompt: string,
    image: { base64: string; mimeType: string }
): Promise<MediaItem> => {
    const input: Record<string, any> = {
        prompt,
        image_url: toDataUri(image),
    };

    const output = await runFal(MODELS.GROK_IMAGINE_IMAGE_EDIT, input);
    const urls = Array.from(new Set(collectFalImageUrls(output)));
    if (urls.length === 0) {
        throw new Error('FAL Grok Imagine Image Edit returned no images.');
    }

    const url = urls[0];

    recordUsage({
        provider: 'fal',
        model: MODELS.GROK_IMAGINE_IMAGE_EDIT,
        kind: 'edit',
        units: 1,
        unitLabel: 'request',
        note: 'FAL Grok Imagine image edit',
    });

    return {
        id: `fal-grok-edit-${Date.now()}`,
        name: `fal_grok_edit_${prompt.slice(0, 16) || 'image'}.png`,
        type: 'image',
        url,
        source: 'generated',
    };
};

export type FalLumaRay2ReframeAspectRatio = '1:1' | '16:9' | '9:16' | '4:3' | '3:4' | '21:9' | '9:21';

export const generateVideoWithFalLumaRay2Reframe = async (
    video: { base64: string; mimeType: string },
    opts?: {
        aspectRatio?: FalLumaRay2ReframeAspectRatio;
        prompt?: string;
        image?: { base64: string; mimeType: string };
        gridPositionX?: number;
        gridPositionY?: number;
        xStart?: number;
        xEnd?: number;
        yStart?: number;
        yEnd?: number;
    }
): Promise<MediaItem> => {
    const input: Record<string, any> = {
        video_url: toDataUri(video),
        aspect_ratio: opts?.aspectRatio || '9:16',
    };
    const prompt = typeof opts?.prompt === 'string' ? opts.prompt.trim() : '';
    if (prompt) {
        input.prompt = prompt;
    }
    if (opts?.image) {
        input.image_url = toDataUri(opts.image);
    }

    const integerFields: Array<[string, number | undefined]> = [
        ['grid_position_x', opts?.gridPositionX],
        ['grid_position_y', opts?.gridPositionY],
        ['x_start', opts?.xStart],
        ['x_end', opts?.xEnd],
        ['y_start', opts?.yStart],
        ['y_end', opts?.yEnd],
    ];
    integerFields.forEach(([key, value]) => {
        const normalized = toOptionalInteger(value);
        if (normalized !== undefined) {
            input[key] = normalized;
        }
    });

    const output = await runFalQueue(MODELS.LUMA_RAY_2_REFRAME, input, {
        pollIntervalMs: 5000,
        maxChecks: 180,
    });
    const urls = Array.from(new Set(collectFalVideoUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Luma Ray 2 Reframe returned no video.');
    }

    const videoUrl = urls[0];
    let resolvedDuration = 0;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        resolvedDuration = 0;
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.LUMA_RAY_2_REFRAME,
        kind: 'video',
        units: resolvedDuration || 0,
        unitLabel: 'second',
        note: 'FAL Luma Ray 2 Reframe video',
    });

    return {
        id: `fal-luma-reframe-${Date.now()}`,
        name: `fal_luma_reframe_${Date.now()}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration || undefined,
    };
};

export const generateVideoWithFalKlingO3 = async (
    prompt: string,
    image: { base64: string; mimeType: string },
    opts?: {
        endImage?: { base64: string; mimeType: string };
        duration?: number;
        generateAudio?: boolean;
        aspectRatio?: '16:9' | '9:16' | '1:1';
        multiPrompt?: FalKlingMultiPrompt[];
        shotType?: 'static' | 'dynamic';
        referenceImages?: Array<{ base64: string; mimeType: string }>;
        elements?: FalKlingElement[];
        referenceVideo?: { base64: string; mimeType: string };
    }
): Promise<MediaItem> => {
    const duration = clampDurationSeconds(opts?.duration, 5);
    const multiPrompt = toFalMultiPrompt(opts?.multiPrompt);
    const elements = toFalElements(opts?.elements);
    const referenceImageUrls = Array.isArray(opts?.referenceImages) && opts.referenceImages.length > 0
        ? opts.referenceImages.map((img) => toDataUri(img))
        : undefined;

    const input: Record<string, any> = {
        prompt,
        image_url: toDataUri(image),
        duration,
        generate_audio: opts?.generateAudio ?? true,
    };
    if (opts?.endImage) {
        input.end_image_url = toDataUri(opts.endImage);
    }
    if (multiPrompt) {
        input.multi_prompt = multiPrompt;
    }
    if (opts?.shotType) {
        input.shot_type = opts.shotType;
    }
    if (referenceImageUrls) {
        input.image_urls = referenceImageUrls;
    }
    if (elements) {
        input.elements = elements;
    }

    let model = MODELS.KLING_O3_PRO_I2V;
    let output: any;
    if (opts?.referenceVideo) {
        model = MODELS.KLING_O3_PRO_REFERENCE_V2V;
        const referenceInput: Record<string, any> = {
            prompt,
            start_image_url: toDataUri(image),
            duration,
            generate_audio: opts?.generateAudio ?? true,
            aspect_ratio: opts?.aspectRatio || '16:9',
        };
        if (opts?.endImage) {
            referenceInput.end_image_url = toDataUri(opts.endImage);
        }
        if (multiPrompt) {
            referenceInput.multi_prompt = multiPrompt;
        }
        if (opts?.shotType) {
            referenceInput.shot_type = opts.shotType;
        }
        if (referenceImageUrls) {
            referenceInput.image_urls = referenceImageUrls;
        }
        const referenceElements = [
            ...(elements || []),
            { type: 'video', video_url: toDataUri(opts.referenceVideo) },
        ];
        referenceInput.elements = referenceElements;
        output = await runFalQueue(model, referenceInput);
    } else {
        output = await runFal(model, input);
    }
    const urls = Array.from(new Set(collectFalVideoUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Kling O3 Pro returned no video.');
    }

    const videoUrl = urls[0];
    let resolvedDuration = duration;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch (e) {
        resolvedDuration = duration;
    }

    recordUsage({
        provider: 'fal',
        model,
        kind: 'video',
        units: resolvedDuration || duration,
        unitLabel: 'second',
        note: 'FAL Kling O3 Pro video',
    });

    return {
        id: `fal-kling-o3-${Date.now()}`,
        name: `fal_kling_o3_${prompt.slice(0, 15)}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration,
    };
};

export const generateVideoWithFalKlingV3Image = async (
    prompt: string,
    image: { base64: string; mimeType: string },
    opts?: {
        endImage?: { base64: string; mimeType: string };
        duration?: number;
        aspectRatio?: '16:9' | '9:16' | '1:1';
        generateAudio?: boolean;
        negativePrompt?: string;
        cfgScale?: number;
        voiceIds?: string[];
        multiPrompt?: FalKlingMultiPrompt[];
        shotType?: 'static' | 'dynamic' | 'customize' | 'intelligent';
        elements?: FalKlingElement[];
        referenceImages?: Array<{ base64: string; mimeType: string }>;
    }
): Promise<MediaItem> => {
    const duration = clampDurationSeconds(opts?.duration, 5);
    const input: Record<string, any> = {
        prompt,
        start_image_url: toDataUri(image),
        duration: String(duration),
        aspect_ratio: opts?.aspectRatio || '16:9',
        generate_audio: opts?.generateAudio ?? true,
    };
    if (opts?.endImage) {
        input.end_image_url = toDataUri(opts.endImage);
    }
    if (opts?.negativePrompt) {
        input.negative_prompt = opts.negativePrompt;
    }
    if (typeof opts?.cfgScale === 'number' && Number.isFinite(opts.cfgScale)) {
        input.cfg_scale = opts.cfgScale;
    }
    const voiceIds = normalizeVoiceIds(opts?.voiceIds);
    if (voiceIds) {
        input.voice_ids = voiceIds;
    }
    const multiPrompt = toFalMultiPrompt(opts?.multiPrompt);
    if (multiPrompt) {
        input.multi_prompt = multiPrompt;
    }
    if (opts?.shotType) {
        input.shot_type = opts.shotType;
    }
    const elements = toFalElements(opts?.elements);
    if (elements) {
        input.elements = elements;
    }
    if (Array.isArray(opts?.referenceImages) && opts.referenceImages.length > 0) {
        input.image_urls = opts.referenceImages.map((img) => toDataUri(img));
    }

    const output = await runFalQueue(MODELS.KLING_V3_PRO_I2V, input);
    const urls = Array.from(new Set(collectFalVideoUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Kling v3 Pro I2V returned no video.');
    }

    const videoUrl = urls[0];
    let resolvedDuration = duration;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        resolvedDuration = duration;
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.KLING_V3_PRO_I2V,
        kind: 'video',
        units: resolvedDuration || duration,
        unitLabel: 'second',
        note: 'FAL Kling v3 Pro I2V video',
    });

    return {
        id: `fal-kling-v3-i2v-${Date.now()}`,
        name: `fal_kling_v3_i2v_${prompt.slice(0, 15)}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration,
    };
};

export const generateVideoWithFalKlingV3Text = async (
    prompt: string,
    opts?: {
        duration?: number;
        aspectRatio?: '16:9' | '9:16' | '1:1';
        generateAudio?: boolean;
        negativePrompt?: string;
        cfgScale?: number;
        voiceIds?: string[];
        multiPrompt?: FalKlingMultiPrompt[];
        shotType?: 'static' | 'dynamic' | 'customize' | 'intelligent';
        elements?: FalKlingElement[];
        referenceImages?: Array<{ base64: string; mimeType: string }>;
    }
): Promise<MediaItem> => {
    const duration = clampDurationSeconds(opts?.duration, 5);
    const input: Record<string, any> = {
        prompt,
        duration: String(duration),
        aspect_ratio: opts?.aspectRatio || '16:9',
        generate_audio: opts?.generateAudio ?? true,
    };
    if (opts?.negativePrompt) {
        input.negative_prompt = opts.negativePrompt;
    }
    if (typeof opts?.cfgScale === 'number' && Number.isFinite(opts.cfgScale)) {
        input.cfg_scale = opts.cfgScale;
    }
    const voiceIds = normalizeVoiceIds(opts?.voiceIds);
    if (voiceIds) {
        input.voice_ids = voiceIds;
    }
    const multiPrompt = toFalMultiPrompt(opts?.multiPrompt);
    if (multiPrompt) {
        input.multi_prompt = multiPrompt;
    }
    if (opts?.shotType) {
        input.shot_type = opts.shotType;
    }
    const elements = toFalElements(opts?.elements);
    if (elements) {
        input.elements = elements;
    }
    if (Array.isArray(opts?.referenceImages) && opts.referenceImages.length > 0) {
        input.image_urls = opts.referenceImages.map((img) => toDataUri(img));
    }

    const output = await runFalQueue(MODELS.KLING_V3_PRO_T2V, input);
    const urls = Array.from(new Set(collectFalVideoUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Kling v3 Pro T2V returned no video.');
    }

    const videoUrl = urls[0];
    let resolvedDuration = duration;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        resolvedDuration = duration;
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.KLING_V3_PRO_T2V,
        kind: 'video',
        units: resolvedDuration || duration,
        unitLabel: 'second',
        note: 'FAL Kling v3 Pro T2V video',
    });

    return {
        id: `fal-kling-v3-t2v-${Date.now()}`,
        name: `fal_kling_v3_t2v_${prompt.slice(0, 15)}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration,
    };
};

export const generateVideoWithFalCreatifyAurora = async (
    image: { base64: string; mimeType: string },
    audio: { base64: string; mimeType: string },
    opts?: {
        prompt?: string;
        guidanceScale?: number;
        audioGuidanceScale?: number;
        resolution?: '480p' | '720p';
    }
): Promise<MediaItem> => {
    const input: Record<string, any> = {
        image_url: toDataUri(image),
        audio_url: toDataUri(audio),
        resolution: opts?.resolution || '720p',
    };
    if (opts?.prompt) {
        input.prompt = opts.prompt;
    }
    if (typeof opts?.guidanceScale === 'number') {
        input.guidance_scale = opts.guidanceScale;
    }
    if (typeof opts?.audioGuidanceScale === 'number') {
        input.audio_guidance_scale = opts.audioGuidanceScale;
    }

    const output = await runFal(MODELS.CREATIFY_AURORA, input);
    const urls = Array.from(new Set(collectFalVideoUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Creatify Aurora returned no video.');
    }

    const videoUrl = urls[0];
    let resolvedDuration = 0;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        resolvedDuration = 0;
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.CREATIFY_AURORA,
        kind: 'video',
        units: resolvedDuration || 0,
        unitLabel: 'second',
        note: 'FAL Creatify Aurora video',
    });

    return {
        id: `fal-aurora-${Date.now()}`,
        name: `fal_aurora_${Date.now()}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration || undefined,
    };
};

export const generateVideoWithFalGrokImagineI2V = async (
    prompt: string,
    image: { base64: string; mimeType: string },
    opts?: {
        duration?: number;
        aspectRatio?: 'auto' | '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '3:2' | '2:3';
        resolution?: '480p' | '720p';
    }
): Promise<MediaItem> => {
    const duration = clampDurationSeconds(opts?.duration, 6);
    const input: Record<string, any> = {
        prompt,
        image_url: toDataUri(image),
        duration,
        aspect_ratio: opts?.aspectRatio || 'auto',
        resolution: opts?.resolution || '720p',
    };

    const output = await runFal(MODELS.GROK_IMAGINE_I2V, input);
    const urls = Array.from(new Set(collectFalVideoUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Grok Imagine I2V returned no video.');
    }

    const videoUrl = urls[0];
    let resolvedDuration = duration;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        resolvedDuration = duration;
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.GROK_IMAGINE_I2V,
        kind: 'video',
        units: resolvedDuration || duration,
        unitLabel: 'second',
        note: 'FAL Grok Imagine I2V video',
    });

    return {
        id: `fal-grok-i2v-${Date.now()}`,
        name: `fal_grok_i2v_${prompt.slice(0, 16) || 'clip'}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration,
    };
};

export const generateVideoWithFalSeedanceImage = async (
    prompt: string,
    image: { base64: string; mimeType: string },
    opts?: {
        endImage?: { base64: string; mimeType: string };
        duration?: number | 'auto';
        aspectRatio?: FalSeedanceVideoAspectRatio;
        resolution?: FalSeedanceVideoResolution;
        generateAudio?: boolean;
    }
): Promise<MediaItem> => {
    const duration = normalizeFalSeedanceDuration(opts?.duration);
    const input: Record<string, any> = {
        prompt,
        image_url: toDataUri(image),
        resolution: opts?.resolution || '720p',
        duration,
        aspect_ratio: opts?.aspectRatio || 'auto',
        generate_audio: opts?.generateAudio ?? true,
    };

    if (opts?.endImage) {
        input.end_image_url = toDataUri(opts.endImage);
    }

    const output = await runFalQueue(MODELS.SEEDANCE_2_I2V, input, {
        pollIntervalMs: 5000,
        maxChecks: 240,
    });
    const urls = Array.from(new Set(collectFalVideoUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Seedance 2.0 Image-to-Video returned no video.');
    }

    const videoUrl = urls[0];
    let resolvedDuration = duration === 'auto' ? 10 : Number(duration);
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        resolvedDuration = duration === 'auto' ? 10 : Number(duration);
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.SEEDANCE_2_I2V,
        kind: 'video',
        units: resolvedDuration || (duration === 'auto' ? 10 : Number(duration)),
        unitLabel: 'second',
        note: 'FAL Seedance 2.0 image-to-video',
    });

    return {
        id: `fal-seedance-2-i2v-${Date.now()}`,
        name: `fal_seedance_2_i2v_${prompt.slice(0, 15) || 'clip'}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration,
    };
};

export const generateVideoWithFalSeedanceReference = async (
    prompt: string,
    opts?: {
        images?: Array<{ base64: string; mimeType: string }>;
        videos?: Array<{ base64: string; mimeType: string }>;
        audios?: Array<{ base64: string; mimeType: string }>;
        duration?: number | 'auto';
        aspectRatio?: FalSeedanceVideoAspectRatio;
        resolution?: FalSeedanceVideoResolution;
        generateAudio?: boolean;
    }
): Promise<MediaItem> => {
    const images = Array.isArray(opts?.images) ? opts.images.slice(0, 9) : [];
    const videos = Array.isArray(opts?.videos) ? opts.videos.slice(0, 3) : [];
    const audios = Array.isArray(opts?.audios) ? opts.audios.slice(0, 3) : [];
    if (images.length === 0 && videos.length === 0) {
        throw new Error('Seedance 2.0 reference mode needs at least one image or video reference.');
    }

    const duration = normalizeFalSeedanceDuration(opts?.duration);
    const input: Record<string, any> = {
        prompt,
        resolution: opts?.resolution || '720p',
        duration,
        aspect_ratio: opts?.aspectRatio || 'auto',
        generate_audio: opts?.generateAudio ?? true,
    };
    if (images.length > 0) {
        input.image_urls = images.map((image) => toDataUri(image));
    }
    if (videos.length > 0) {
        input.video_urls = videos.map((video) => toDataUri(video));
    }
    if (audios.length > 0) {
        input.audio_urls = audios.map((audio) => toDataUri(audio));
    }

    const output = await runFalQueue(MODELS.SEEDANCE_2_REFERENCE, input, {
        pollIntervalMs: 5000,
        maxChecks: 240,
    });
    const urls = Array.from(new Set(collectFalVideoUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Seedance 2.0 Reference-to-Video returned no video.');
    }

    const videoUrl = urls[0];
    let resolvedDuration = duration === 'auto' ? 10 : Number(duration);
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        resolvedDuration = duration === 'auto' ? 10 : Number(duration);
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.SEEDANCE_2_REFERENCE,
        kind: 'video',
        units: resolvedDuration || (duration === 'auto' ? 10 : Number(duration)),
        unitLabel: 'second',
        note: 'FAL Seedance 2.0 reference-to-video',
    });

    return {
        id: `fal-seedance-2-reference-${Date.now()}`,
        name: `fal_seedance_2_reference_${prompt.slice(0, 15) || 'clip'}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration,
    };
};

export const generateVideoWithFalPixverseC1Reference = async (
    prompt: string,
    imageReferences: Array<{
        refName: string;
        type: FalPixverseReferenceType;
        image: { base64: string; mimeType: string };
    }>,
    opts?: {
        aspectRatio?: FalPixverseAspectRatio;
        resolution?: FalPixverseResolution;
        duration?: number;
        generateAudio?: boolean;
    }
): Promise<MediaItem> => {
    const refs = imageReferences
        .map((entry) => ({
            ref_name: String(entry?.refName || '').trim(),
            type: entry?.type || 'background',
            image_url: entry?.image ? toDataUri(entry.image) : undefined,
        }))
        .filter((entry) => entry.ref_name && entry.image_url);
    if (refs.length === 0) {
        throw new Error('PixVerse C1 reference mode needs at least one image reference.');
    }

    const duration = clampDurationRange(opts?.duration, 5, 1, 15);
    const input: Record<string, any> = {
        prompt,
        aspect_ratio: opts?.aspectRatio || '16:9',
        resolution: opts?.resolution || '720p',
        duration,
        generate_audio_switch: opts?.generateAudio ?? false,
        image_references: refs,
    };

    const output = await runFalQueue(MODELS.PIXVERSE_C1_REFERENCE_TO_VIDEO, input, {
        pollIntervalMs: 5000,
        maxChecks: 240,
    });
    const urls = Array.from(new Set(collectFalVideoUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL PixVerse C1 Reference-to-Video returned no video.');
    }

    const videoUrl = urls[0];
    let resolvedDuration = duration;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        resolvedDuration = duration;
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.PIXVERSE_C1_REFERENCE_TO_VIDEO,
        kind: 'video',
        units: resolvedDuration || duration,
        unitLabel: 'second',
        note: 'FAL PixVerse C1 reference-to-video',
    });

    return {
        id: `fal-pixverse-c1-reference-${Date.now()}`,
        name: `fal_pixverse_c1_reference_${prompt.slice(0, 15) || 'clip'}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration,
    };
};

export const generateVideoWithFalWanV27Text = async (
    prompt: string,
    opts?: {
        duration?: number;
        aspectRatio?: FalWanVideoAspectRatio;
        resolution?: FalWanVideoResolution;
        audio?: { base64: string; mimeType: string };
        negativePrompt?: string;
        enablePromptExpansion?: boolean;
    }
): Promise<MediaItem> => {
    const duration = clampDurationRange(opts?.duration, 5, 2, 15);
    const input: Record<string, any> = {
        prompt,
        aspect_ratio: opts?.aspectRatio || '16:9',
        resolution: opts?.resolution || '1080p',
        duration,
    };
    if (opts?.audio) {
        input.audio_url = toDataUri(opts.audio);
    }
    if (opts?.negativePrompt) {
        input.negative_prompt = opts.negativePrompt;
    }
    if (typeof opts?.enablePromptExpansion === 'boolean') {
        input.enable_prompt_expansion = opts.enablePromptExpansion;
    }

    const output = await runFalQueue(MODELS.WAN_V27_T2V, input, {
        pollIntervalMs: 5000,
        maxChecks: 240,
    });
    const urls = Array.from(new Set(collectFalVideoUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL WAN 2.7 Text-to-Video returned no video.');
    }

    const videoUrl = urls[0];
    let resolvedDuration = duration;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        resolvedDuration = duration;
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.WAN_V27_T2V,
        kind: 'video',
        units: resolvedDuration || duration,
        unitLabel: 'second',
        note: 'FAL WAN 2.7 text-to-video',
    });

    return {
        id: `fal-wan-v27-t2v-${Date.now()}`,
        name: `fal_wan_v27_t2v_${prompt.slice(0, 15) || 'clip'}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration,
    };
};

export const generateVideoWithFalWanV27Image = async (
    prompt: string,
    image: { base64: string; mimeType: string },
    opts?: {
        endImage?: { base64: string; mimeType: string };
        duration?: number;
        aspectRatio?: FalWanVideoAspectRatio;
        resolution?: FalWanVideoResolution;
        audio?: { base64: string; mimeType: string };
        negativePrompt?: string;
        enablePromptExpansion?: boolean;
        video?: { base64: string; mimeType: string };
    }
): Promise<MediaItem> => {
    const duration = clampDurationRange(opts?.duration, 5, 2, 15);
    const input: Record<string, any> = {
        prompt,
        image_url: toDataUri(image),
        aspect_ratio: opts?.aspectRatio || '16:9',
        resolution: opts?.resolution || '1080p',
        duration,
    };
    if (opts?.endImage) {
        input.end_image_url = toDataUri(opts.endImage);
    }
    if (opts?.audio) {
        input.audio_url = toDataUri(opts.audio);
    }
    if (opts?.negativePrompt) {
        input.negative_prompt = opts.negativePrompt;
    }
    if (typeof opts?.enablePromptExpansion === 'boolean') {
        input.enable_prompt_expansion = opts.enablePromptExpansion;
    }
    if (opts?.video) {
        input.video_url = toDataUri(opts.video);
    }

    const output = await runFalQueue(MODELS.WAN_V27_I2V, input, {
        pollIntervalMs: 5000,
        maxChecks: 240,
    });
    const urls = Array.from(new Set(collectFalVideoUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL WAN 2.7 Image-to-Video returned no video.');
    }

    const videoUrl = urls[0];
    let resolvedDuration = duration;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        resolvedDuration = duration;
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.WAN_V27_I2V,
        kind: 'video',
        units: resolvedDuration || duration,
        unitLabel: 'second',
        note: 'FAL WAN 2.7 image-to-video',
    });

    return {
        id: `fal-wan-v27-i2v-${Date.now()}`,
        name: `fal_wan_v27_i2v_${prompt.slice(0, 15) || 'clip'}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration,
    };
};

export const generateVideoWithFalHappyHorseText = async (
    prompt: string,
    opts?: {
        duration?: number;
        aspectRatio?: FalHappyHorseAspectRatio;
        resolution?: FalHappyHorseResolution;
        seed?: number;
        enableSafetyChecker?: boolean;
    }
): Promise<MediaItem> => {
    const duration = clampDurationRange(opts?.duration, 5, 3, 15);
    const input: Record<string, any> = {
        prompt,
        aspect_ratio: opts?.aspectRatio || '16:9',
        resolution: opts?.resolution || '1080p',
        duration,
        enable_safety_checker: opts?.enableSafetyChecker ?? true,
    };
    const seed = toOptionalInteger(opts?.seed);
    if (typeof seed === 'number') {
        input.seed = seed;
    }

    const output = await runFalQueue(MODELS.HAPPY_HORSE_T2V, input, {
        pollIntervalMs: 5000,
        maxChecks: 240,
    });
    const urls = Array.from(new Set(collectFalVideoUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Happy Horse Text-to-Video returned no video.');
    }

    const videoUrl = urls[0];
    let resolvedDuration = duration;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        resolvedDuration = duration;
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.HAPPY_HORSE_T2V,
        kind: 'video',
        units: resolvedDuration || duration,
        unitLabel: 'second',
        note: 'FAL Happy Horse text-to-video',
    });

    return {
        id: `fal-happy-horse-t2v-${Date.now()}`,
        name: `fal_happy_horse_t2v_${prompt.slice(0, 15) || 'clip'}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration,
    };
};

export const generateVideoWithFalHappyHorseImage = async (
    prompt: string,
    image: { base64: string; mimeType: string },
    opts?: {
        duration?: number;
        resolution?: FalHappyHorseResolution;
        seed?: number;
        enableSafetyChecker?: boolean;
    }
): Promise<MediaItem> => {
    const duration = clampDurationRange(opts?.duration, 5, 3, 15);
    const input: Record<string, any> = {
        image_url: toDataUri(image),
        prompt,
        resolution: opts?.resolution || '1080p',
        duration,
        enable_safety_checker: opts?.enableSafetyChecker ?? true,
    };
    const seed = toOptionalInteger(opts?.seed);
    if (typeof seed === 'number') {
        input.seed = seed;
    }

    const output = await runFalQueue(MODELS.HAPPY_HORSE_I2V, input, {
        pollIntervalMs: 5000,
        maxChecks: 240,
    });
    const urls = Array.from(new Set(collectFalVideoUrls(output)));

    if (urls.length === 0) {
        throw new Error('FAL Happy Horse Image-to-Video returned no video.');
    }

    const videoUrl = urls[0];
    let resolvedDuration = duration;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        resolvedDuration = duration;
    }

    recordUsage({
        provider: 'fal',
        model: MODELS.HAPPY_HORSE_I2V,
        kind: 'video',
        units: resolvedDuration || duration,
        unitLabel: 'second',
        note: 'FAL Happy Horse image-to-video',
    });

    return {
        id: `fal-happy-horse-i2v-${Date.now()}`,
        name: `fal_happy_horse_i2v_${prompt.slice(0, 15) || 'clip'}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration,
    };
};


// ---------------------------------------------------------------------------
// Seedance 2.5 (ByteDance) - text / image / reference to video, 4-30s, up to 1080p
// ---------------------------------------------------------------------------

// '4k' exists only on BytePlus; those requests are routed there.
export type FalSeedance25Resolution = '480p' | '720p' | '1080p' | '4k';
export type FalSeedance25AspectRatio = FalSeedanceVideoAspectRatio;

const seedance25OnBytePlus = (resolution?: FalSeedance25Resolution) => {
    if (resolution === '4k' && !shouldUseBytePlus({ needs4k: true })) {
        throw new Error('Seedance 2.5 in 4K runs on BytePlus. Add a BytePlus API key in Settings → API keys, or pick 1080p.');
    }
    return shouldUseBytePlus({ needs4k: resolution === '4k' });
};

const normalizeFalSeedance25Duration = (value: number | 'auto' | undefined): 'auto' | string => {
    if (value === 'auto' || value === undefined) return 'auto';
    const normalized = clampDurationRange(typeof value === 'number' ? value : undefined, 10, 4, 30);
    return String(normalized);
};

const finalizeFalSeedance25Video = async (
    output: any,
    model: string,
    prompt: string,
    duration: 'auto' | string,
    label: string,
    idPrefix: string,
): Promise<MediaItem> => {
    const urls = Array.from(new Set(collectFalVideoUrls(output)));
    if (urls.length === 0) {
        throw new Error(`FAL ${label} returned no video.`);
    }
    const videoUrl = urls[0];
    const fallbackDuration = duration === 'auto' ? 10 : Number(duration);
    let resolvedDuration = fallbackDuration;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        resolvedDuration = fallbackDuration;
    }
    recordUsage({
        provider: 'fal',
        model,
        kind: 'video',
        units: resolvedDuration || fallbackDuration,
        unitLabel: 'second',
        note: `FAL ${label}`,
    });
    return {
        id: `${idPrefix}-${Date.now()}`,
        name: `${idPrefix.replace(/-/g, '_')}_${prompt.slice(0, 15) || 'clip'}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        generatedBy: label,
        prompt,
        duration: resolvedDuration,
    };
};

export const generateVideoWithFalSeedance25Text = async (
    prompt: string,
    opts?: {
        duration?: number | 'auto';
        aspectRatio?: FalSeedance25AspectRatio;
        resolution?: FalSeedance25Resolution;
        generateAudio?: boolean;
        highBitrate?: boolean;
    }
): Promise<MediaItem> => {
    if (seedance25OnBytePlus(opts?.resolution)) {
        return generateVideoWithBytePlusSeedance25(prompt, { duration: opts?.duration, aspectRatio: opts?.aspectRatio, resolution: opts?.resolution, generateAudio: opts?.generateAudio });
    }
    const duration = normalizeFalSeedance25Duration(opts?.duration);
    const input: Record<string, any> = {
        prompt,
        resolution: opts?.resolution || '720p',
        duration,
        aspect_ratio: opts?.aspectRatio || 'auto',
        generate_audio: opts?.generateAudio ?? true,
        bitrate_mode: opts?.highBitrate ? 'high' : 'standard',
    };
    const output = await runFalQueue(MODELS.SEEDANCE_25_T2V, input, { pollIntervalMs: 5000, maxChecks: 360 });
    return finalizeFalSeedance25Video(output, MODELS.SEEDANCE_25_T2V, prompt, duration, 'Seedance 2.5 text-to-video', 'fal-seedance-25-t2v');
};

export const generateVideoWithFalSeedance25Image = async (
    prompt: string,
    image: { base64: string; mimeType: string },
    opts?: {
        endImage?: { base64: string; mimeType: string };
        duration?: number | 'auto';
        resolution?: FalSeedance25Resolution;
        generateAudio?: boolean;
        highBitrate?: boolean;
    }
): Promise<MediaItem> => {
    if (seedance25OnBytePlus(opts?.resolution)) {
        return generateVideoWithBytePlusSeedance25(prompt, { image, endImage: opts?.endImage, duration: opts?.duration, resolution: opts?.resolution, generateAudio: opts?.generateAudio });
    }
    const duration = normalizeFalSeedance25Duration(opts?.duration);
    const input: Record<string, any> = {
        prompt,
        image_url: toDataUri(image),
        resolution: opts?.resolution || '720p',
        duration,
        aspect_ratio: 'auto',
        generate_audio: opts?.generateAudio ?? true,
        bitrate_mode: opts?.highBitrate ? 'high' : 'standard',
    };
    if (opts?.endImage) {
        input.end_image_url = toDataUri(opts.endImage);
    }
    const output = await runFalQueue(MODELS.SEEDANCE_25_I2V, input, { pollIntervalMs: 5000, maxChecks: 360 });
    return finalizeFalSeedance25Video(output, MODELS.SEEDANCE_25_I2V, prompt, duration, 'Seedance 2.5 image-to-video', 'fal-seedance-25-i2v');
};

export const generateVideoWithFalSeedance25Reference = async (
    prompt: string,
    opts?: {
        images?: Array<{ base64: string; mimeType: string }>;
        videos?: Array<{ base64: string; mimeType: string }>;
        audios?: Array<{ base64: string; mimeType: string }>;
        duration?: number | 'auto';
        aspectRatio?: FalSeedance25AspectRatio;
        resolution?: FalSeedance25Resolution;
        generateAudio?: boolean;
        highBitrate?: boolean;
    }
): Promise<MediaItem> => {
    const images = Array.isArray(opts?.images) ? opts.images.slice(0, 30) : [];
    const videos = Array.isArray(opts?.videos) ? opts.videos.slice(0, 10) : [];
    const audios = Array.isArray(opts?.audios) ? opts.audios.slice(0, 10) : [];
    if (images.length === 0 && videos.length === 0) {
        throw new Error('Seedance 2.5 reference mode needs at least one image or video reference.');
    }
    // BytePlus only takes video/audio references as hosted URLs, so those stay on fal.
    if (videos.length === 0 && audios.length === 0 && seedance25OnBytePlus(opts?.resolution)) {
        return generateVideoWithBytePlusSeedance25(prompt, { referenceImages: images, duration: opts?.duration, aspectRatio: opts?.aspectRatio, resolution: opts?.resolution, generateAudio: opts?.generateAudio });
    }
    const duration = normalizeFalSeedance25Duration(opts?.duration);
    const input: Record<string, any> = {
        prompt,
        resolution: opts?.resolution || '720p',
        duration,
        aspect_ratio: opts?.aspectRatio || 'auto',
        generate_audio: opts?.generateAudio ?? true,
        bitrate_mode: opts?.highBitrate ? 'high' : 'standard',
    };
    if (images.length > 0) input.image_urls = images.map((image) => toDataUri(image));
    if (videos.length > 0) input.video_urls = videos.map((video) => toDataUri(video));
    if (audios.length > 0) input.audio_urls = audios.map((audio) => toDataUri(audio));
    const output = await runFalQueue(MODELS.SEEDANCE_25_REFERENCE, input, { pollIntervalMs: 5000, maxChecks: 360 });
    return finalizeFalSeedance25Video(output, MODELS.SEEDANCE_25_REFERENCE, prompt, duration, 'Seedance 2.5 reference-to-video', 'fal-seedance-25-ref');
};

export type FalMinimaxH3Resolution = '480P' | '768P' | '2K' | '4K';
export type FalMinimaxH3AspectRatio = 'adaptive' | '21:9' | '16:9' | '4:3' | '1:1' | '3:4' | '9:16';

/**
 * MiniMax H3 (Hailuo 3) reference-to-video: up to 9 reference images, which the
 * prompt names as "Image 1", "Image 2" … in order. `promptExpansion: 'disabled'`
 * keeps the prompt verbatim (Burst Frame). 480P/768P are native; 2K/4K upscale a 768P base.
 */
export const generateVideoWithFalMinimaxH3Reference = async (
    prompt: string,
    opts: {
        images: Array<{ base64: string; mimeType: string }>;
        duration?: number;
        aspectRatio?: FalMinimaxH3AspectRatio;
        resolution?: FalMinimaxH3Resolution;
        promptExpansion?: 'disabled' | 'fast' | 'balanced' | 'quality';
    }
): Promise<MediaItem> => {
    const images = (opts.images || []).slice(0, 9);
    if (images.length === 0) throw new Error('MiniMax H3 reference-to-video needs at least one reference image.');
    const duration = Math.max(1, Math.round(opts.duration || 5));
    const input: Record<string, any> = {
        prompt,
        duration,
        resolution: opts.resolution || '768P',
        aspect_ratio: opts.aspectRatio || 'adaptive',
        prompt_expansion_mode: opts.promptExpansion || 'balanced',
        reference_image_urls: images.map((image) => toDataUri(image)),
    };
    const output = await runFalQueue(MODELS.MINIMAX_H3_REFERENCE, input, { pollIntervalMs: 5000, maxChecks: 360 });
    return finalizeFalSeedance25Video(output, MODELS.MINIMAX_H3_REFERENCE, prompt, String(duration), 'MiniMax H3 reference-to-video', 'fal-minimax-h3-ref');
};

// ---------------------------------------------------------------------------
// Image models: Seedream 5.0 Pro, Krea 2, Ideogram 4
// ---------------------------------------------------------------------------

type FalStandardImageAspectRatio = '16:9' | '9:16' | '1:1' | '4:3' | '3:4';

const mapStandardImageSizePreset = (aspectRatio?: FalStandardImageAspectRatio) => {
    switch (aspectRatio) {
        case '16:9':
            return 'landscape_16_9';
        case '9:16':
            return 'portrait_16_9';
        case '4:3':
            return 'landscape_4_3';
        case '3:4':
            return 'portrait_4_3';
        case '1:1':
        default:
            return 'square_hd';
    }
};

const finalizeFalImages = (
    output: any,
    model: string,
    prompt: string,
    label: string,
    idPrefix: string,
    extension: 'png' | 'jpg' = 'png',
): MediaItem[] => {
    const urls = Array.from(new Set(collectFalImageUrls(output)));
    if (urls.length === 0) {
        throw new Error(`FAL ${label} returned no images.`);
    }
    recordUsage({
        provider: 'fal',
        model,
        kind: 'image',
        units: urls.length,
        unitLabel: 'image',
        note: `FAL ${label}`,
    });
    const stamp = Date.now();
    return urls.map((url, index) => ({
        id: `${idPrefix}-${stamp}-${index}`,
        name: `${idPrefix.replace(/-/g, '_')}_${prompt.slice(0, 16) || 'image'}${index > 0 ? `_${index + 1}` : ''}.${extension}`,
        type: 'image' as const,
        url,
        source: 'generated' as const,
        generatedBy: label,
        prompt,
    }));
};

// Seedream 5.5 shares the 5.0 Pro request shape on fal; `version` picks the endpoint.
export type SeedreamVersion = '5.0-pro' | '5.5';
const seedreamEndpoint = (version: SeedreamVersion | undefined, mode: 't2i' | 'edit') =>
    version === '5.5'
        ? { model: mode === 'edit' ? MODELS.SEEDREAM_V55_EDIT : MODELS.SEEDREAM_V55_T2I, label: 'Seedream 5.5', tag: 'fal-seedream-v55' }
        : { model: mode === 'edit' ? MODELS.SEEDREAM_V5_PRO_EDIT : MODELS.SEEDREAM_V5_PRO_T2I, label: 'Seedream 5.0 Pro', tag: 'fal-seedream-v5-pro' };

export const generateImageWithFalSeedreamV5Pro = async (
    prompt: string,
    opts?: { aspectRatio?: FalStandardImageAspectRatio; resolution?: '1K' | '2K'; numOutputs?: number; outputFormat?: 'png' | 'jpeg'; version?: SeedreamVersion }
): Promise<MediaItem> => {
    if (shouldUseBytePlus()) {
        const [item] = await generateImageWithBytePlusSeedream(prompt, { version: opts?.version === '5.5' ? '5.5' : '5.0-pro', aspectRatio: opts?.aspectRatio, resolution: opts?.resolution });
        return item;
    }
    const endpoint = seedreamEndpoint(opts?.version, 't2i');
    const input: Record<string, any> = {
        prompt,
        image_size: opts?.aspectRatio ? mapStandardImageSizePreset(opts.aspectRatio) : (opts?.resolution === '1K' ? 'auto_1K' : 'auto_2K'),
        num_images: opts?.numOutputs || 1,
        output_format: opts?.outputFormat || 'png',
    };
    const output = await runFalQueue(endpoint.model, input, { pollIntervalMs: 2500, maxChecks: 120 });
    return finalizeFalImages(output, endpoint.model, prompt, `${endpoint.label} text-to-image`, `${endpoint.tag}-t2i`)[0];
};

export const editImageWithFalSeedreamV5Pro = async (
    prompt: string,
    images: Array<{ base64: string; mimeType: string }>,
    opts?: { aspectRatio?: FalStandardImageAspectRatio; numOutputs?: number; outputFormat?: 'png' | 'jpeg'; version?: SeedreamVersion }
): Promise<MediaItem[]> => {
    const endpoint = seedreamEndpoint(opts?.version, 'edit');
    const refs = images.slice(0, 10);
    if (refs.length === 0) {
        throw new Error(`${endpoint.label} Edit needs at least one reference image.`);
    }
    if (shouldUseBytePlus()) {
        return generateImageWithBytePlusSeedream(prompt, { version: opts?.version === '5.5' ? '5.5' : '5.0-pro', images: refs, aspectRatio: opts?.aspectRatio });
    }
    const input: Record<string, any> = {
        prompt,
        image_urls: refs.map((image) => toDataUri(image)),
        image_size: opts?.aspectRatio ? mapStandardImageSizePreset(opts.aspectRatio) : 'auto_2K',
        num_images: opts?.numOutputs || 1,
        output_format: opts?.outputFormat || 'png',
    };
    const output = await runFalQueue(endpoint.model, input, { pollIntervalMs: 2500, maxChecks: 120 });
    return finalizeFalImages(output, endpoint.model, prompt, `${endpoint.label} edit`, `${endpoint.tag}-edit`);
};

export type FalKrea2Variant = 'large' | 'turbo';
export type FalKrea2AspectRatio = '1:1' | '4:3' | '3:2' | '16:9' | '2.35:1' | '4:5' | '2:3' | '9:16';

export const generateImageWithFalKrea2 = async (
    prompt: string,
    opts?: {
        variant?: FalKrea2Variant;
        aspectRatio?: FalKrea2AspectRatio;
        creativity?: 'raw' | 'low' | 'medium' | 'high';
        styleReferences?: Array<{ base64: string; mimeType: string }>;
        numOutputs?: number;
        seed?: number;
    }
): Promise<MediaItem> => {
    const variant = opts?.variant || 'large';
    if (variant === 'turbo') {
        const ratio = opts?.aspectRatio || '16:9';
        const preset = ratio === '9:16' ? 'portrait_16_9'
            : ratio === '4:3' ? 'landscape_4_3'
                : ratio === '1:1' ? 'square_hd'
                    : ratio === '2:3' || ratio === '4:5' ? 'portrait_4_3'
                        : 'landscape_16_9';
        const input: Record<string, any> = {
            prompt,
            image_size: preset,
            num_images: opts?.numOutputs || 1,
            output_format: 'png',
        };
        if (typeof opts?.seed === 'number') input.seed = opts.seed;
        const output = await runFalQueue(MODELS.KREA_2_TURBO_T2I, input, { pollIntervalMs: 2000, maxChecks: 90 });
        return finalizeFalImages(output, MODELS.KREA_2_TURBO_T2I, prompt, 'Krea 2 Turbo text-to-image', 'fal-krea-2-turbo')[0];
    }
    const input: Record<string, any> = {
        prompt,
        aspect_ratio: opts?.aspectRatio || '16:9',
        creativity: opts?.creativity || 'medium',
    };
    if (typeof opts?.seed === 'number') input.seed = opts.seed;
    if (Array.isArray(opts?.styleReferences) && opts.styleReferences.length > 0) {
        input.image_style_references = opts.styleReferences.slice(0, 10).map((image) => ({
            url: toDataUri(image),
            strength: 1,
        }));
    }
    const output = await runFalQueue(MODELS.KREA_2_LARGE_T2I, input, { pollIntervalMs: 2500, maxChecks: 120 });
    return finalizeFalImages(output, MODELS.KREA_2_LARGE_T2I, prompt, 'Krea 2 Large text-to-image', 'fal-krea-2-large')[0];
};

export type FalIdeogramRenderingSpeed = 'TURBO' | 'BALANCED' | 'QUALITY';

export const generateImageWithFalIdeogramV4 = async (
    prompt: string,
    opts?: {
        aspectRatio?: FalStandardImageAspectRatio;
        renderingSpeed?: FalIdeogramRenderingSpeed;
        promptExpansion?: 'None' | 'Medium' | 'Large';
        numOutputs?: number;
        seed?: number;
    }
): Promise<MediaItem> => {
    const input: Record<string, any> = {
        prompt,
        image_size: mapStandardImageSizePreset(opts?.aspectRatio),
        rendering_speed: opts?.renderingSpeed || 'BALANCED',
        expansion_model: opts?.promptExpansion || 'Medium',
        num_images: opts?.numOutputs || 1,
        output_format: 'png',
    };
    if (typeof opts?.seed === 'number') input.seed = opts.seed;
    const output = await runFalQueue(MODELS.IDEOGRAM_V4_T2I, input, { pollIntervalMs: 2500, maxChecks: 120 });
    return finalizeFalImages(output, MODELS.IDEOGRAM_V4_T2I, prompt, 'Ideogram 4 text-to-image', 'fal-ideogram-v4')[0];
};

// ---------------------------------------------------------------------------
// Image models: Krea 3, FLUX.3 (Black Forest Labs)
// ---------------------------------------------------------------------------

export type FalKrea3Variant = 'berry' | 'jam';

/** Krea 3 bills per megapixel of output plus every reference, so the size is explicit. */
export const generateImageWithFalKrea3 = async (
    prompt: string,
    opts?: { aspectRatio?: FalStandardImageAspectRatio; variant?: FalKrea3Variant; negativePrompt?: string; seed?: number }
): Promise<MediaItem> => {
    const input: Record<string, any> = {
        prompt,
        model: opts?.variant || 'berry',
        image_size: opts?.aspectRatio ? mapStandardImageSizePreset(opts.aspectRatio) : 'auto',
        output_format: 'png',
    };
    if (opts?.negativePrompt) input.negative_prompt = opts.negativePrompt;
    if (typeof opts?.seed === 'number') input.seed = opts.seed;
    const output = await runFalQueue(MODELS.KREA_3_T2I, input, { pollIntervalMs: 2500, maxChecks: 120 });
    return finalizeFalImages(output, MODELS.KREA_3_T2I, prompt, 'Krea 3 text-to-image', 'fal-krea-3-t2i')[0];
};

/** References are numbered in the prompt as <image-1> … <image-8>, in the order passed. */
export const editImageWithFalKrea3 = async (
    prompt: string,
    images: Array<{ base64: string; mimeType: string }>,
    opts?: { aspectRatio?: FalStandardImageAspectRatio; variant?: FalKrea3Variant; reasoning?: 'low' | 'medium' | 'high'; seed?: number }
): Promise<MediaItem[]> => {
    const refs = images.slice(0, 8);
    if (refs.length === 0) {
        throw new Error('Krea 3 Edit needs at least one reference image.');
    }
    const input: Record<string, any> = {
        prompt,
        image_urls: refs.map((image) => toDataUri(image)),
        model: opts?.variant || 'berry',
        image_size: opts?.aspectRatio ? mapStandardImageSizePreset(opts.aspectRatio) : 'auto',
        reasoning_level: opts?.reasoning || 'medium',
        output_format: 'png',
    };
    if (typeof opts?.seed === 'number') input.seed = opts.seed;
    const output = await runFalQueue(MODELS.KREA_3_EDIT, input, { pollIntervalMs: 2500, maxChecks: 180 });
    return finalizeFalImages(output, MODELS.KREA_3_EDIT, prompt, 'Krea 3 edit', 'fal-krea-3-edit');
};

export type FalFlux3AspectRatio = 'auto' | '21:9' | '2:1' | '16:9' | '3:2' | '7:5' | '4:3' | '5:4' | '1:1' | '4:5' | '3:4' | '5:7' | '2:3' | '9:16' | '1:2';
export type FalFlux3Resolution = '512sq' | '768sq' | '1k' | '2k' | '4k';

const FLUX_3_ASPECT_RATIOS = new Set<string>(['auto', '21:9', '2:1', '16:9', '3:2', '7:5', '4:3', '5:4', '1:1', '4:5', '3:4', '5:7', '2:3', '9:16', '1:2']);

/** The workspaces speak in 1K/2K/4K and ratios like 235:100; FLUX.3 takes its own tiers and a fixed ratio list. */
export const toFlux3Options = (aspectRatio?: string, imageSize?: '1K' | '2K' | '4K'): { aspectRatio: FalFlux3AspectRatio; resolution: FalFlux3Resolution } => {
    const ratio = aspectRatio === '235:100' || aspectRatio === '2.35:1' ? '21:9' : aspectRatio;
    return {
        aspectRatio: (ratio && FLUX_3_ASPECT_RATIOS.has(ratio) ? ratio : 'auto') as FalFlux3AspectRatio,
        resolution: imageSize === '4K' ? '4k' : imageSize === '2K' ? '2k' : '1k',
    };
};

type FalFlux3ImageOptions = {
    aspectRatio?: FalFlux3AspectRatio;
    resolution?: FalFlux3Resolution;
    promptExpansion?: boolean;
    safetyTolerance?: number;
};

const buildFlux3ImageInput = (prompt: string, opts?: FalFlux3ImageOptions) => ({
    prompt,
    aspect_ratio: opts?.aspectRatio || 'auto',
    resolution: opts?.resolution || '1k',
    enable_prompt_expansion: opts?.promptExpansion === true,
    safety_tolerance: typeof opts?.safetyTolerance === 'number' ? opts.safetyTolerance : 2,
    output_format: 'png',
});

export const generateImageWithFalFlux3 = async (prompt: string, opts?: FalFlux3ImageOptions): Promise<MediaItem> => {
    const input = buildFlux3ImageInput(prompt, opts);
    // 4k renders can take several minutes.
    const output = await runFalQueue(MODELS.FLUX_3_T2I, input, { pollIntervalMs: 3000, maxChecks: input.resolution === '4k' ? 200 : 120 });
    return finalizeFalImages(output, MODELS.FLUX_3_T2I, prompt, 'FLUX.3 text-to-image', 'fal-flux-3-t2i')[0];
};

/** Up to 10 references; the first one sets the aspect ratio when it is left on auto. */
export const editImageWithFalFlux3 = async (
    prompt: string,
    images: Array<{ base64: string; mimeType: string }>,
    opts?: FalFlux3ImageOptions
): Promise<MediaItem[]> => {
    const refs = images.slice(0, 10);
    if (refs.length === 0) {
        throw new Error('FLUX.3 Edit needs at least one reference image.');
    }
    const input = { ...buildFlux3ImageInput(prompt, opts), image_urls: refs.map((image) => toDataUri(image)) };
    const output = await runFalQueue(MODELS.FLUX_3_EDIT, input, { pollIntervalMs: 3000, maxChecks: input.resolution === '4k' ? 200 : 120 });
    return finalizeFalImages(output, MODELS.FLUX_3_EDIT, prompt, 'FLUX.3 edit', 'fal-flux-3-edit');
};

/** FLUX.3 Klein: the small open-weights model, cheap and fast; prompt expansion is on by default. */
export const generateImageWithFalFlux3Klein = async (
    prompt: string,
    opts?: { aspectRatio?: FalStandardImageAspectRatio; promptExpansion?: boolean; numOutputs?: number; seed?: number }
): Promise<MediaItem> => {
    const input: Record<string, any> = {
        prompt,
        image_size: mapStandardImageSizePreset(opts?.aspectRatio),
        enable_prompt_expansion: opts?.promptExpansion !== false,
        num_images: Math.min(4, Math.max(1, opts?.numOutputs || 1)),
        output_format: 'png',
    };
    if (typeof opts?.seed === 'number') input.seed = opts.seed;
    const output = await runFalQueue(MODELS.FLUX_3_KLEIN_T2I, input, { pollIntervalMs: 2000, maxChecks: 90 });
    return finalizeFalImages(output, MODELS.FLUX_3_KLEIN_T2I, prompt, 'FLUX.3 Klein text-to-image', 'fal-flux-3-klein-t2i')[0];
};

export const editImageWithFalFlux3Klein = async (
    prompt: string,
    images: Array<{ base64: string; mimeType: string }>,
    opts?: { aspectRatio?: FalStandardImageAspectRatio; promptExpansion?: boolean; seed?: number }
): Promise<MediaItem[]> => {
    const refs = images.slice(0, 10);
    if (refs.length === 0) {
        throw new Error('FLUX.3 Klein Edit needs at least one reference image.');
    }
    const input: Record<string, any> = {
        prompt,
        image_urls: refs.map((image) => toDataUri(image)),
        enable_prompt_expansion: opts?.promptExpansion !== false,
        output_format: 'png',
    };
    if (opts?.aspectRatio) input.image_size = mapStandardImageSizePreset(opts.aspectRatio);
    if (typeof opts?.seed === 'number') input.seed = opts.seed;
    const output = await runFalQueue(MODELS.FLUX_3_KLEIN_EDIT, input, { pollIntervalMs: 2000, maxChecks: 90 });
    return finalizeFalImages(output, MODELS.FLUX_3_KLEIN_EDIT, prompt, 'FLUX.3 Klein edit', 'fal-flux-3-klein-edit');
};

// ---------------------------------------------------------------------------
// Image-to-3D (blockouts)
// ---------------------------------------------------------------------------

export type FalImageTo3dEngine = 'hunyuan3d-v3' | 'trellis-2' | 'rodin-v2.5' | 'meshy-v7.5';

export type FalImageTo3dResult = MediaItem & {
    meshUrl: string;
    thumbnailUrl?: string;
    engine: FalImageTo3dEngine;
    format: 'glb';
};

const pickFalMeshUrl = (output: any): { meshUrl: string | null; thumbnailUrl?: string } => {
    if (!output || typeof output !== 'object') return { meshUrl: null };
    const candidates = [
        output.model_glb?.url,
        output.model_urls?.glb?.url,
        output.model_mesh?.url,
        Array.isArray(output.model_meshes) ? output.model_meshes[0]?.url : undefined,
    ].filter((value): value is string => typeof value === 'string' && value.length > 0);
    return {
        meshUrl: candidates[0] || null,
        thumbnailUrl: typeof output.thumbnail?.url === 'string' ? output.thumbnail.url : undefined,
    };
};

const finalizeFalMesh = (output: any, engine: FalImageTo3dEngine, model: string, label: string, name: string): FalImageTo3dResult => {
    const { meshUrl, thumbnailUrl } = pickFalMeshUrl(output);
    if (!meshUrl) {
        throw new Error(`FAL ${label} returned no mesh.`);
    }
    recordUsage({
        provider: 'fal',
        model,
        kind: 'edit',
        units: 1,
        unitLabel: 'request',
        note: `FAL ${label}`,
    });
    return {
        id: `fal-3d-${engine}-${Date.now()}`,
        name: `${name.replace(/[^a-z0-9_-]+/gi, '_').slice(0, 40) || 'blockout'}.glb`,
        type: 'image',
        url: meshUrl,
        source: 'generated',
        generatedBy: label,
        meshUrl,
        thumbnailUrl,
        engine,
        format: 'glb',
    };
};

export const generate3dWithFalHunyuan3dV3 = async (
    image: { base64: string; mimeType: string },
    opts?: {
        name?: string;
        lowPoly?: boolean;
        geometryOnly?: boolean;
        faceCount?: number;
        enablePbr?: boolean;
        backImage?: { base64: string; mimeType: string };
        leftImage?: { base64: string; mimeType: string };
        rightImage?: { base64: string; mimeType: string };
    }
): Promise<FalImageTo3dResult> => {
    const input: Record<string, any> = {
        input_image_url: toDataUri(image),
        generate_type: opts?.geometryOnly ? 'Geometry' : opts?.lowPoly ? 'LowPoly' : 'Normal',
        polygon_type: 'triangle',
        enable_pbr: opts?.enablePbr ?? !opts?.lowPoly,
    };
    if (typeof opts?.faceCount === 'number') {
        input.face_count = Math.min(1500000, Math.max(40000, Math.round(opts.faceCount)));
    }
    if (opts?.backImage) input.back_image_url = toDataUri(opts.backImage);
    if (opts?.leftImage) input.left_image_url = toDataUri(opts.leftImage);
    if (opts?.rightImage) input.right_image_url = toDataUri(opts.rightImage);
    const output = await runFalQueue(MODELS.HUNYUAN3D_V3_IMAGE_TO_3D, input, { pollIntervalMs: 4000, maxChecks: 240 });
    return finalizeFalMesh(output, 'hunyuan3d-v3', MODELS.HUNYUAN3D_V3_IMAGE_TO_3D, 'Hunyuan3D v3 image-to-3D', opts?.name || 'hunyuan3d_blockout');
};

export const generate3dWithFalTrellis2 = async (
    image: { base64: string; mimeType: string },
    opts?: { name?: string; resolution?: 512 | 1024 | 1536; textureSize?: 1024 | 2048 | 4096; decimationTarget?: number; seed?: number }
): Promise<FalImageTo3dResult> => {
    const input: Record<string, any> = {
        image_url: toDataUri(image),
        resolution: opts?.resolution || 1024,
        texture_size: opts?.textureSize || 2048,
    };
    if (typeof opts?.decimationTarget === 'number') input.decimation_target = Math.max(5000, Math.round(opts.decimationTarget));
    if (typeof opts?.seed === 'number') input.seed = opts.seed;
    const output = await runFalQueue(MODELS.TRELLIS_2_IMAGE_TO_3D, input, { pollIntervalMs: 4000, maxChecks: 240 });
    return finalizeFalMesh(output, 'trellis-2', MODELS.TRELLIS_2_IMAGE_TO_3D, 'Trellis 2 image-to-3D', opts?.name || 'trellis2_blockout');
};

export const generate3dWithFalRodinV25 = async (
    images: Array<{ base64: string; mimeType: string }>,
    opts?: {
        name?: string;
        prompt?: string;
        tier?: 'Gen-2.5-Low' | 'Gen-2.5-Medium' | 'Gen-2.5-High';
        material?: 'PBR' | 'Shaded' | 'All' | 'None';
        seed?: number;
    }
): Promise<FalImageTo3dResult> => {
    const refs = images.slice(0, 5);
    if (refs.length === 0) {
        throw new Error('Rodin 2.5 needs at least one reference image.');
    }
    const input: Record<string, any> = {
        prompt: opts?.prompt || '',
        image_urls: refs.map((image) => toDataUri(image)),
        tier: opts?.tier || 'Gen-2.5-Medium',
        geometry_file_format: 'glb',
        material: opts?.material || 'PBR',
        quality_mesh_option: 'Auto',
    };
    if (typeof opts?.seed === 'number') input.seed = opts.seed;
    const output = await runFalQueue(MODELS.RODIN_V25_IMAGE_TO_3D, input, { pollIntervalMs: 5000, maxChecks: 240 });
    return finalizeFalMesh(output, 'rodin-v2.5', MODELS.RODIN_V25_IMAGE_TO_3D, 'Rodin 2.5 image-to-3D', opts?.name || 'rodin_blockout');
};

export const generate3dWithFalMeshyV75 = async (
    image: { base64: string; mimeType: string },
    opts?: { name?: string }
): Promise<FalImageTo3dResult> => {
    const model = MODELS.MESHY_V75_IMAGE_TO_3D;
    const output = await runFalQueue(model, {
        image_url: toDataUri(image),
        should_texture: true,
        texture_resolution: '2k',
        // Without a remesh, Meshy 7.5 returns its full high-poly mesh, which is heavy for a set.
        should_remesh: true,
        target_polycount: 30000,
        target_formats: ['glb'],
    }, { pollIntervalMs: 5000, maxChecks: 240 });
    return finalizeFalMesh(output, 'meshy-v7.5', model, 'Meshy 7.5 image-to-3D', opts?.name || 'meshy_blockout');
};

/* ─── GPT Image 2.5 / 2.6 (Flare / Sunburst) ─── */

export type FalGptImage25Variant = 'flare' | 'sunburst';
export type FalGptImage25Quality = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type FalGptImageFlareVersion = '2.5' | '2.6';
// 2.6 only: how long the model plans the image before rendering.
export type FalGptImage26ReasoningEffort = 'low' | 'medium' | 'high';

const gptImage25Endpoint = (variant: FalGptImage25Variant, mode: 't2i' | 'edit', version: FalGptImageFlareVersion = '2.5') => {
    if (version === '2.6') {
        if (variant === 'sunburst') return mode === 'edit' ? MODELS.GPT_IMAGE_26_SUNBURST_EDIT : MODELS.GPT_IMAGE_26_SUNBURST_T2I;
        return mode === 'edit' ? MODELS.GPT_IMAGE_26_FLARE_EDIT : MODELS.GPT_IMAGE_26_FLARE_T2I;
    }
    if (variant === 'sunburst') return mode === 'edit' ? MODELS.GPT_IMAGE_25_SUNBURST_EDIT : MODELS.GPT_IMAGE_25_SUNBURST_T2I;
    return mode === 'edit' ? MODELS.GPT_IMAGE_25_FLARE_EDIT : MODELS.GPT_IMAGE_25_FLARE_T2I;
};

export const generateImageWithFalGptImage25 = async (
    prompt: string,
    opts?: {
        variant?: FalGptImage25Variant;
        version?: FalGptImageFlareVersion;
        reasoningEffort?: FalGptImage26ReasoningEffort;
        aspectRatio?: '16:9' | '9:16' | '1:1' | '4:3' | '3:4';
        numOutputs?: number;
        quality?: FalGptImage25Quality;
        outputFormat?: 'jpeg' | 'png' | 'webp';
        background?: 'auto' | 'transparent' | 'opaque';
    }
): Promise<MediaItem> => {
    const variant = opts?.variant || 'flare';
    const version = opts?.version || '2.5';
    const tag = version.replace('.', '');
    const endpoint = gptImage25Endpoint(variant, 't2i', version);
    const input: Record<string, any> = {
        prompt,
        image_size: mapQwenMaxImageSize(opts?.aspectRatio),
        quality: opts?.quality || 'high',
        output_format: opts?.outputFormat || 'png',
    };
    if (opts?.background) input.background = opts.background;
    if (opts?.numOutputs) input.num_images = opts.numOutputs;
    if (version === '2.6' && opts?.reasoningEffort) input.reasoning_effort = opts.reasoningEffort;

    const output = await runFalQueue(endpoint, input);
    const urls = Array.from(new Set(collectFalImageUrls(output)));
    if (urls.length === 0) {
        throw new Error(`FAL GPT Image ${version} ${variant} text-to-image returned no images.`);
    }

    recordUsage({
        provider: 'fal',
        model: endpoint,
        kind: 'image',
        units: 1,
        unitLabel: 'image',
        note: `FAL GPT Image ${version} ${variant} text-to-image`,
    });

    return {
        id: `fal-gpt-image-${tag}-${variant}-t2i-${Date.now()}`,
        name: `fal_gpt_image_${tag}_${variant}_${prompt.slice(0, 16) || 'image'}.png`,
        type: 'image',
        url: urls[0],
        source: 'generated',
    };
};

export const editImageWithFalGptImage25 = async (
    prompt: string,
    image: { base64: string; mimeType: string } | Array<{ base64: string; mimeType: string }>,
    opts?: {
        variant?: FalGptImage25Variant;
        version?: FalGptImageFlareVersion;
        reasoningEffort?: FalGptImage26ReasoningEffort;
        aspectRatio?: '16:9' | '9:16' | '1:1' | '4:3' | '3:4';
        numOutputs?: number;
        quality?: FalGptImage25Quality;
        outputFormat?: 'jpeg' | 'png' | 'webp';
        background?: 'auto' | 'transparent' | 'opaque';
        mask?: { base64: string; mimeType: string };
    }
): Promise<MediaItem[]> => {
    const variant = opts?.variant || 'flare';
    const version = opts?.version || '2.5';
    const tag = version.replace('.', '');
    const endpoint = gptImage25Endpoint(variant, 'edit', version);
    const images = Array.isArray(image) ? image : [image];
    const imageUrls = images.filter((item) => !!item?.base64).map((item) => toDataUri(item)).slice(0, 16);
    if (imageUrls.length === 0) {
        throw new Error(`FAL GPT Image ${version} Edit requires at least one reference image.`);
    }

    const input: Record<string, any> = {
        prompt,
        image_urls: imageUrls,
        quality: opts?.quality || 'high',
        output_format: opts?.outputFormat || 'png',
    };
    if (opts?.aspectRatio) input.image_size = mapQwenMaxImageSize(opts.aspectRatio);
    if (opts?.background) input.background = opts.background;
    if (opts?.numOutputs) input.num_images = opts.numOutputs;
    if (opts?.mask) input.mask_url = toDataUri(opts.mask);
    if (version === '2.6' && opts?.reasoningEffort) input.reasoning_effort = opts.reasoningEffort;

    const output = await runFalQueue(endpoint, input);
    const urls = Array.from(new Set(collectFalImageUrls(output)));
    if (urls.length === 0) {
        throw new Error(`FAL GPT Image ${version} ${variant} edit returned no images.`);
    }

    recordUsage({
        provider: 'fal',
        model: endpoint,
        kind: 'edit',
        units: 1,
        unitLabel: 'request',
        note: `FAL GPT Image ${version} ${variant} edit`,
    });

    return urls.map((url, index) => ({
        id: `fal-gpt-image-${tag}-${variant}-edit-${Date.now()}-${index}`,
        name: `fal_gpt_image_${tag}_${variant}_edit_${prompt.slice(0, 10)}_${index + 1}.png`,
        type: 'image',
        url,
        source: 'generated',
    }));
};

/* ─── Wan 3.0 (Alibaba) ─── */

export type FalWan30Resolution = '480p' | '720p' | '1080p';
export type FalWan30AspectRatio = 'adaptive' | '16:9' | '4:3' | '1:1' | '3:4' | '9:16';

type FalWan30Options = {
    /** 2–30 s. Omit to let the model pick a smart duration. */
    duration?: number;
    aspectRatio?: FalWan30AspectRatio;
    resolution?: FalWan30Resolution;
    /** Generate native audio alongside the picture (default true). */
    audio?: boolean;
    enablePromptExpansion?: boolean;
    enableThinking?: boolean;
    seed?: number;
};

const buildWan30Input = (prompt: string, opts?: FalWan30Options) => {
    const input: Record<string, any> = {
        prompt,
        resolution: opts?.resolution || '1080p',
        aspect_ratio: opts?.aspectRatio || '16:9',
        audio: opts?.audio !== false,
    };
    if (typeof opts?.duration === 'number') {
        input.duration = clampDurationRange(opts.duration, 5, 2, 30);
    }
    if (typeof opts?.enablePromptExpansion === 'boolean') input.enable_prompt_expansion = opts.enablePromptExpansion;
    if (typeof opts?.enableThinking === 'boolean') input.enable_thinking = opts.enableThinking;
    if (typeof opts?.seed === 'number') input.seed = opts.seed;
    return input;
};

const finishWan30Video = async (endpoint: string, output: any, prompt: string, requestedDuration: number | undefined, label: string, idPrefix: string): Promise<MediaItem> => {
    const urls = Array.from(new Set(collectFalVideoUrls(output)));
    if (urls.length === 0) {
        throw new Error(`FAL Wan 3.0 ${label} returned no video.`);
    }
    const videoUrl = urls[0];
    let resolvedDuration = typeof output?.duration === 'number' ? output.duration : requestedDuration || 5;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        /* keep reported/requested duration */
    }

    recordUsage({
        provider: 'fal',
        model: endpoint,
        kind: 'video',
        units: resolvedDuration,
        unitLabel: 'second',
        note: `FAL Wan 3.0 ${label}`,
    });

    return {
        id: `${idPrefix}-${Date.now()}`,
        name: `${idPrefix.replace(/-/g, '_')}_${prompt.slice(0, 15) || 'clip'}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration,
    };
};

export const generateVideoWithFalWan30Text = async (prompt: string, opts?: FalWan30Options): Promise<MediaItem> => {
    const input = buildWan30Input(prompt, opts);
    const output = await runFalQueue(MODELS.WAN_30_T2V, input, { pollIntervalMs: 5000, maxChecks: 360 });
    return finishWan30Video(MODELS.WAN_30_T2V, output, prompt, input.duration, 'text-to-video', 'fal-wan-30-t2v');
};

export const generateVideoWithFalWan30Image = async (
    prompt: string,
    image: { base64: string; mimeType: string },
    opts?: FalWan30Options & { endImage?: { base64: string; mimeType: string } }
): Promise<MediaItem> => {
    if (!image?.base64) {
        throw new Error('FAL Wan 3.0 Image-to-Video requires a start image.');
    }
    const input = buildWan30Input(prompt, opts);
    input.start_image_url = toDataUri(image);
    if (opts?.endImage?.base64) input.end_image_url = toDataUri(opts.endImage);
    const output = await runFalQueue(MODELS.WAN_30_I2V, input, { pollIntervalMs: 5000, maxChecks: 360 });
    return finishWan30Video(MODELS.WAN_30_I2V, output, prompt, input.duration, 'image-to-video', 'fal-wan-30-i2v');
};

// ---------------------------------------------------------------------------
// FLUX.3 video (Black Forest Labs): 5-20 s with native audio, upsampled to 4K
// ---------------------------------------------------------------------------

export type FalFlux3VideoAspectRatio = 'auto' | '21:9' | '2:1' | '16:9' | '4:3' | '1:1' | '3:4' | '9:16';
export type FalFlux3VideoResolution = '720p' | '1080p' | '1440p' | '2160p';

export type FalFlux3VideoOptions = {
    duration?: number;
    aspectRatio?: FalFlux3VideoAspectRatio;
    resolution?: FalFlux3VideoResolution;
    audio?: boolean;
};

const FLUX_3_VIDEO_ASPECT_RATIOS = new Set<string>(['auto', '21:9', '2:1', '16:9', '4:3', '1:1', '3:4', '9:16']);

const buildFlux3VideoInput = (prompt: string, opts?: FalFlux3VideoOptions) => {
    const input: Record<string, any> = {
        prompt,
        aspect_ratio: opts?.aspectRatio && FLUX_3_VIDEO_ASPECT_RATIOS.has(opts.aspectRatio) ? opts.aspectRatio : 'auto',
        resolution: opts?.resolution || '1080p',
        generate_audio: opts?.audio !== false,
        duration: typeof opts?.duration === 'number' ? Math.round(clampDurationRange(opts.duration, 5, 5, 20)) : 'auto',
    };
    return input;
};

const finishFlux3Video = async (endpoint: string, output: any, prompt: string, requestedDuration: unknown, label: string, idPrefix: string): Promise<MediaItem> => {
    const urls = Array.from(new Set(collectFalVideoUrls(output)));
    if (urls.length === 0) {
        throw new Error(`FAL FLUX.3 ${label} returned no video.`);
    }
    const videoUrl = urls[0];
    let resolvedDuration = typeof requestedDuration === 'number' ? requestedDuration : 8;
    try {
        resolvedDuration = await getVideoDuration(videoUrl);
    } catch {
        /* keep the requested duration */
    }
    recordUsage({
        provider: 'fal',
        model: endpoint,
        kind: 'video',
        units: resolvedDuration,
        unitLabel: 'second',
        note: `FAL FLUX.3 ${label}`,
    });
    return {
        id: `${idPrefix}-${Date.now()}`,
        name: `${idPrefix.replace(/-/g, '_')}_${prompt.slice(0, 15) || 'clip'}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        duration: resolvedDuration,
    };
};

export const generateVideoWithFalFlux3Text = async (prompt: string, opts?: FalFlux3VideoOptions): Promise<MediaItem> => {
    const input = buildFlux3VideoInput(prompt, opts);
    const output = await runFalQueue(MODELS.FLUX_3_T2V, input, { pollIntervalMs: 5000, maxChecks: 480 });
    return finishFlux3Video(MODELS.FLUX_3_T2V, output, prompt, input.duration, 'text-to-video', 'fal-flux-3-t2v');
};

export const generateVideoWithFalFlux3Image = async (
    prompt: string,
    image: { base64: string; mimeType: string },
    opts?: FalFlux3VideoOptions
): Promise<MediaItem> => {
    if (!image?.base64) {
        throw new Error('FAL FLUX.3 Image-to-Video requires a start image.');
    }
    const input: Record<string, any> = { ...buildFlux3VideoInput(prompt, opts), image_url: toDataUri(image) };
    const output = await runFalQueue(MODELS.FLUX_3_I2V, input, { pollIntervalMs: 5000, maxChecks: 480 });
    return finishFlux3Video(MODELS.FLUX_3_I2V, output, prompt, input.duration, 'image-to-video', 'fal-flux-3-i2v');
};

// ---------------------------------------------------------------------------
// Catalog-driven generators (see falVideoCatalog.ts). One code path for every
// vendor-namespaced fal endpoint that follows the common prompt / image_url /
// duration / aspect_ratio / resolution shape.

export const generateVideoWithFalCatalog = async (
    modelId: string,
    prompt: string,
    opts?: {
        image?: { base64: string; mimeType: string };
        endImage?: { base64: string; mimeType: string };
        duration?: number;
        aspectRatio?: string;
        resolution?: string;
        audio?: boolean;
        negativePrompt?: string;
    }
): Promise<MediaItem> => {
    const entry = getFalVideoCatalogEntry(modelId);
    if (!entry) throw new Error(`Unknown fal catalog model: ${modelId}`);
    const hasImage = Boolean(opts?.image?.base64);
    const path = hasImage ? entry.paths.image : entry.paths.text;
    if (!path) throw new Error(`${entry.label} needs ${hasImage ? 'a text-to-video' : 'an image-to-video'} endpoint, which it does not have.`);

    const duration = pickCatalogDuration(entry, opts?.duration);
    const input: Record<string, any> = { prompt, ...(entry.extra || {}) };
    if (hasImage) input[entry.imageField] = toDataUri(opts!.image!);
    if (hasImage && entry.endField && opts?.endImage?.base64) input[entry.endField] = toDataUri(opts.endImage);
    if (!entry.aspectOnlyForText || !hasImage) input.aspect_ratio = pickCatalogAspect(entry, opts?.aspectRatio);
    if (entry.resolutions) input.resolution = opts?.resolution && entry.resolutions.includes(opts.resolution) ? opts.resolution : entry.defaultResolution || entry.resolutions[0];
    if (!entry.noDuration) input.duration = entry.durationAsString ? String(duration) : duration;
    if (entry.audioField) input[entry.audioField.name] = entry.audioField.kind === 'onoff' ? (opts?.audio === false ? 'off' : 'on') : opts?.audio !== false;
    if (entry.supportsNegativePrompt && opts?.negativePrompt) input.negative_prompt = opts.negativePrompt;

    const output = await runFalQueue(path, input, { pollIntervalMs: 5000, maxChecks: 360 });
    const urls = Array.from(new Set(collectFalVideoUrls(output)));
    if (urls.length === 0) throw new Error(`${entry.label} returned no video.`);
    const videoUrl = urls[0];
    let resolvedDuration = typeof output?.duration === 'number' ? output.duration : duration;
    try { resolvedDuration = await getVideoDuration(videoUrl); } catch { /* keep requested */ }
    recordUsage({ provider: 'fal', model: path, kind: 'video', units: resolvedDuration, unitLabel: 'second', note: entry.label });
    return {
        id: `${entry.id}-${Date.now()}`,
        name: `${entry.id.replace(/[^a-z0-9]+/gi, '_')}_${prompt.slice(0, 15) || 'clip'}.mp4`,
        type: 'video',
        url: videoUrl,
        source: 'generated',
        generatedBy: entry.label,
        prompt,
        duration: resolvedDuration,
    };
};
