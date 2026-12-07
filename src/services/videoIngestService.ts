import { MediaItem } from '../types';

const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'm4v', 'webm', 'avi', 'mkv', 'mxf', 'mts', 'm2ts']);
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac']);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'tif', 'tiff', 'exr']);
const PROXY_PREFERRED_VIDEO_EXTENSIONS = new Set(['mov', 'mxf', 'mkv', 'avi', 'mts', 'm2ts']);
const LARGE_VIDEO_PROXY_THRESHOLD_BYTES = 1024 * 1024 * 1024;

const getFileExtension = (name: string) => {
    const idx = name.lastIndexOf('.');
    return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
};

export const inferImportedMediaType = (file: File): MediaItem['type'] => {
    const ext = getFileExtension(file.name);

    if (file.type.startsWith('video/') || VIDEO_EXTENSIONS.has(ext)) {
        return 'video';
    }
    if (file.type.startsWith('audio/') || AUDIO_EXTENSIONS.has(ext)) {
        return 'audio';
    }
    if (file.type.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) {
        return 'image';
    }

    return 'image';
};

export const shouldCreateDesktopVideoProxy = (file: File) => {
    const desktopPath = (file as File & { path?: string }).path;
    if (!desktopPath || !window.electron?.project?.prepareVideoForEditing) {
        return false;
    }

    const ext = getFileExtension(file.name);
    return (
        file.type === 'video/quicktime'
        || PROXY_PREFERRED_VIDEO_EXTENSIONS.has(ext)
        || (!file.type && VIDEO_EXTENSIONS.has(ext))
        || file.size >= LARGE_VIDEO_PROXY_THRESHOLD_BYTES
    );
};

export const prepareDesktopVideoForEditing = async (file: File) => {
    const filePath = (file as File & { path?: string }).path;
    if (!filePath || !window.electron?.project?.prepareVideoForEditing) {
        return null;
    }

    const result = await window.electron.project.prepareVideoForEditing({
        filePath,
        fileName: file.name,
    });

    return {
        previewUrl: result.proxyUrl || result.sourceUrl,
        sourceUrl: result.sourceUrl,
        durationSeconds: typeof result.durationSeconds === 'number' ? result.durationSeconds : null,
    };
};

/** Local file path for a file:// URL, or null for any other URL. */
export const fileUrlToLocalPath = (url: string | null | undefined): string | null => {
    if (!url || !/^file:\/\//i.test(url)) return null;
    try {
        const pathname = decodeURIComponent(new URL(url).pathname);
        return /^\/[a-zA-Z]:\//.test(pathname) ? pathname.slice(1) : pathname;
    } catch {
        return null;
    }
};

/** True when a local video (by name) should get an editing proxy because Chromium can't decode it reliably (ProRes .mov, MXF, …). */
export const shouldProxyLocalVideoPath = (filePath: string | null | undefined) => {
    if (!filePath || !window.electron?.project?.prepareVideoForEditing) return false;
    return PROXY_PREFERRED_VIDEO_EXTENSIONS.has(getFileExtension(filePath));
};

/**
 * Path/URL imports (Media page, MCP media_import, library) skip the File-based drag-drop path,
 * so they never got a proxy: ProRes .mov clips then stay black in the viewer and only the
 * lowest (H.264) track was visible. Proxy them the same way.
 */
export const prepareLocalVideoUrlForEditing = async (url: string, fileName?: string) => {
    const filePath = fileUrlToLocalPath(url);
    if (!filePath || !shouldProxyLocalVideoPath(filePath)) return null;
    const result = await window.electron!.project!.prepareVideoForEditing!({ filePath, fileName });
    return {
        previewUrl: result.proxyUrl || result.sourceUrl,
        sourceUrl: result.sourceUrl,
        durationSeconds: typeof result.durationSeconds === 'number' ? result.durationSeconds : null,
    };
};
