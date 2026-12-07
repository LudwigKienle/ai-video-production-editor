
export { };



declare global {
    interface Window {
        electron: {
            fx?: {
                bakeDir: (payload: { folderPath: string; name: string; extension?: string }) => Promise<{ ok: boolean; dir?: string; path?: string; url?: string; error?: string }>;
                resolveSource: (payload: { folderPath: string; media: unknown }) => Promise<{ ok: boolean; path?: string; error?: string }>;
                bakeImage: (payload: { folderPath: string; name: string; bytes: Uint8Array; ext?: 'png' | 'exr' }) => Promise<{ ok: boolean; path?: string; url?: string; error?: string }>;
                bakeVideoBegin: (payload: { folderPath: string; name: string; width: number; height: number; fps: number; audioMedia?: unknown; audioStart?: number; audioDuration?: number }) => Promise<{ ok: boolean; sessionId?: string; error?: string }>;
                bakeVideoFrame: (payload: { sessionId: string; pixels: Uint8Array }) => Promise<{ ok: boolean; error?: string }>;
                bakeVideoEnd: (payload: { sessionId: string; cancel?: boolean }) => Promise<{ ok: boolean; path?: string; url?: string; canceled?: boolean; error?: string }>;
            };
            ofx?: import('./fx/ofx').OfxBridge;
            playback?: {
                cacheBegin: (payload: { key: string; fps: number }) => Promise<{ ok: boolean; sessionId?: string; encoder?: string; error?: string }>;
                cacheFrame: (payload: { sessionId: string; jpeg: Uint8Array | ArrayBuffer }) => Promise<{ ok: boolean; error?: string }>;
                cacheEnd: (payload: { sessionId: string; cancel?: boolean }) => Promise<{ ok: boolean; key?: string; path?: string; url?: string; canceled?: boolean; error?: string }>;
                cacheList: () => Promise<{ ok: boolean; dir?: string; entries: Array<{ key: string; path: string; url: string; bytes: number; mtimeMs: number }>; totalBytes?: number; error?: string }>;
                cacheClear: (payload?: { keys?: string[] }) => Promise<{ ok: boolean; removed?: number; error?: string }>;
                prepareMedia: (payload: { filePath: string; fileName?: string; variant: 'proxy' | 'optimized' }) => Promise<{ ok: boolean; variant?: 'proxy' | 'optimized'; sourcePath?: string; path?: string; url?: string; durationSeconds?: number | null; error?: string }>;
            };
            project: {
                selectFolder: () => Promise<string | null>;
                selectFile: () => Promise<string | null>;
                probeFolder: (payload: { folderPath: string }) => Promise<{ exists: boolean }>;
                initFolder: (payload: { folderPath: string }) => Promise<{ ok: boolean }>;
                saveProject: (payload: { folderPath: string; project: any; assets?: any[] }) => Promise<{ ok: boolean }>;
                loadProject: (payload: { folderPath: string }) => Promise<{ project: any }>;
                readFile: (payload: { filePath: string }) => Promise<Uint8Array>;
                prepareVideoForEditing?: (payload: { filePath: string; fileName?: string }) => Promise<{
                    ok: boolean;
                    sourcePath: string;
                    sourceUrl: string;
                    proxyPath: string;
                    proxyUrl: string;
                    durationSeconds?: number | null;
                }>;
                openFolder: (payload: { folderPath: string }) => Promise<{ ok: boolean; error: string | null }>;
                listSystemFonts: () => Promise<{ fonts: string[]; error?: string }>;
                exportVideo: (payload: { folderPath: string; project: any; settings: any }) => Promise<{ ok: boolean; outputPath?: string; error?: string }>;
                exportStoryboardPdf: (payload: { folderPath?: string | null; defaultFileName?: string; html: string }) => Promise<{ ok: boolean; canceled?: boolean; outputPath?: string; error?: string }>;
                onExportProgress: (callback: (progress: any) => void) => void;
                removeExportProgressListener: () => void;
            };
            mcp?: {
                init: () => Promise<{ ok: boolean; error?: string }>;
                listTools: () => Promise<any>;
                callTool: (name: string, args: any) => Promise<any>;
                listResources: () => Promise<any>;
                readResource: (uri: string) => Promise<any>;
            };
            comfyui?: {
                start: (options: { command: string; args?: string[]; cwd?: string }) => Promise<any>;
                stop: () => Promise<any>;
                status: () => Promise<any>;
                getLogs: () => Promise<{ lines: string[] }>;
                clearLogs: () => Promise<{ ok: boolean }>;
            };
            audioRemaster?: {
                status: () => Promise<{
                    ready: boolean;
                    available: boolean;
                    pythonPath?: string | null;
                    envPath?: string | null;
                    repoPath?: string | null;
                    workerPath?: string | null;
                    version?: string | null;
                    error?: string | null;
                }>;
                setup: () => Promise<{
                    ready: boolean;
                    available: boolean;
                    pythonPath?: string | null;
                    envPath?: string | null;
                    repoPath?: string | null;
                    workerPath?: string | null;
                    version?: string | null;
                    error?: string | null;
                }>;
                process: (payload: {
                    target: {
                        base64: string;
                        mimeType: string;
                        name?: string;
                    };
                    reference: {
                        base64: string;
                        mimeType: string;
                        name?: string;
                    };
                    outputName?: string;
                    projectPath?: string | null;
                }) => Promise<{
                    ok: true;
                    outputPath: string;
                    outputName: string;
                    url: string;
                    previewPath?: string | null;
                    previewUrl?: string | null;
                    logLines?: string[];
                }>;
            };
            audioMastering?: {
                status: () => Promise<{
                    ready: boolean;
                    available: boolean;
                    pythonPath?: string | null;
                    envPath?: string | null;
                    workerPath?: string | null;
                    version?: string | null;
                    error?: string | null;
                }>;
                setup: () => Promise<{
                    ready: boolean;
                    available: boolean;
                    pythonPath?: string | null;
                    envPath?: string | null;
                    workerPath?: string | null;
                    version?: string | null;
                    error?: string | null;
                }>;
                process: (payload: {
                    provider: 'local' | 'remote';
                    mode?: 'manual' | 'spotify_auto';
                    target: {
                        base64: string;
                        mimeType: string;
                        name?: string;
                    };
                    reference?: {
                        base64: string;
                        mimeType: string;
                        name?: string;
                    } | null;
                    compressionStrength: number;
                    stereoWidthPercent: number;
                    targetLufs: number;
                    advanced?: {
                        eqMatchAmount?: number;
                        limiterCeilingDbtp?: number;
                        lowMidCrossoverHz?: number;
                        midHighCrossoverHz?: number;
                    };
                    projectPath?: string | null;
                }) => Promise<{
                    ok: true;
                    outputPath: string;
                    outputName: string;
                    url: string;
                    beforeLufs: number | null;
                    afterLufs: number | null;
                    beforeTruePeakDbtp: number | null;
                    afterTruePeakDbtp: number | null;
                    spotifyReady?: boolean;
                    autoProfile?: string | null;
                    correctionApplied?: boolean;
                    warnings?: string[];
                    processingSummary?: string | null;
                    logLines?: string[];
                }>;
            };
            midjourney?: {
                status: (payload?: { refresh?: boolean }) => Promise<{ connected: boolean; checkedAt: number; error?: string | null; url?: string; visible?: boolean; busy?: boolean }>;
                connect: () => Promise<{ connected: boolean; error?: string | null }>;
                disconnect: () => Promise<{ connected: boolean }>;
                toggleWindow: (payload: { show: boolean }) => Promise<{ visible: boolean }>;
                generate: (payload: {
                    prompt: string;
                    aspectRatio?: string;
                    refs?: Array<{ base64: string; mimeType: string; name?: string; role: 'character' | 'style' | 'image' }>;
                    folderPath?: string | null;
                    extraParams?: string;
                }) => Promise<{ ok: true; jobId: string; prompt: string; images: Array<{ index: number; url: string; cdnUrl: string; relativePath: string | null }> }>;
                onEvent: (callback: (event: any) => void) => () => void;
            };
            corridorKey?: {
                status: (payload?: { repoPath?: string | null }) => Promise<{
                    ready: boolean;
                    available: boolean;
                    repoPath?: string | null;
                    uvPath?: string | null;
                    workerPath?: string | null;
                    version?: string | null;
                    error?: string | null;
                }>;
                setup: (payload: { repoPath?: string | null }) => Promise<{
                    ready: boolean;
                    available: boolean;
                    repoPath?: string | null;
                    uvPath?: string | null;
                    workerPath?: string | null;
                    version?: string | null;
                    error?: string | null;
                }>;
                process: (payload: {
                    repoPath: string;
                    projectPath?: string | null;
                    source: {
                        base64: string;
                        mimeType: string;
                        name?: string;
                    };
                    alpha: {
                        base64: string;
                        mimeType: string;
                        name?: string;
                    };
                    options?: {
                        device?: 'auto' | 'cuda' | 'mps' | 'cpu';
                        backend?: 'auto' | 'torch' | 'mlx';
                        inputColorSpace?: 'srgb' | 'linear';
                        despill?: number;
                        autoDespeckle?: boolean;
                        despeckleSize?: number;
                        refiner?: number;
                        imageSize?: 512 | 1024 | 2048;
                        maxFrames?: number | null;
                        generateComp?: boolean;
                        gpuPost?: boolean;
                        tiledInference?: boolean;
                    };
                }) => Promise<{
                    ok: true;
                    outputPath?: string | null;
                    outputName: string;
                    outputFolder: string;
                    url?: string | null;
                    mediaType?: 'video' | 'image' | 'folder';
                    logLines?: string[];
                }>;
            };
            surfaceMaps?: {
                status: (payload?: { repoPath?: string | null }) => Promise<{
                    ready: boolean;
                    available: boolean;
                    repoPath?: string | null;
                    pythonPath?: string | null;
                    runPath?: string | null;
                    version?: string | null;
                    canvasReady?: boolean;
                    depthGradientReady?: boolean;
                    error?: string | null;
                }>;
                setup: (payload: { repoPath?: string | null }) => Promise<{
                    ready: boolean;
                    available: boolean;
                    repoPath?: string | null;
                    pythonPath?: string | null;
                    runPath?: string | null;
                    version?: string | null;
                    canvasReady?: boolean;
                    depthGradientReady?: boolean;
                    error?: string | null;
                }>;
                process: (payload: {
                    repoPath?: string | null;
                    projectPath?: string | null;
                    source: {
                        base64: string;
                        mimeType: string;
                        name?: string;
                    };
                    options?: {
                        kind?: 'depth' | 'normal';
                        engine?: 'depth-anything-v2' | 'depth-gradient' | 'dsine';
                        encoder?: 'vits' | 'vitb' | 'vitl';
                        device?: 'auto' | 'cuda' | 'mps' | 'cpu';
                        inputSize?: number;
                        normalStrength?: number;
                    };
                }) => Promise<{
                    ok: true;
                    outputPath: string;
                    outputName: string;
                    outputFolder: string;
                    url: string;
                    mediaType: 'image';
                    kind: 'depth' | 'normal';
                    engine: 'depth-anything-v2' | 'depth-gradient' | 'dsine';
                    logLines?: string[];
                }>;
            };
        };
    }
}
