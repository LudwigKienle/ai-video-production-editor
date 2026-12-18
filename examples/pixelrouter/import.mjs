import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { generate } from './media.mjs';

export async function importMedia({ type, prompt, key, allowLive = false, limit, request = fetch }) {
  if (!key?.startsWith('pr_test_') && !(allowLive && limit))
    throw new Error('Set a sandbox key or explicitly allow live charges and supply --max-usd');
  const file = join(homedir(), '.ai-video-production-editor', 'studio-connect.json');
  const config = JSON.parse(await readFile(file, 'utf8'));
  if (!/^http:\/\/127\.0\.0\.1:\d+\/api$/.test(config.apiUrl) || !config.token)
    throw new Error('Start the desktop editor and check the connection file');
  async function editor(path, args) {
    const response = await fetch(config.apiUrl + '/tools' + path, {
      method: args ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
      headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
      body: args ? JSON.stringify(args) : undefined,
    });
    if (!response.ok) throw new Error('Editor request failed. Check the current project.');
    return response.json();
  }
  const { tools } = await editor('');
  if (!tools.some((tool) => tool.name === 'media_import'))
    throw new Error('Enable media_import before generating');
  const result = await generate(
    { type, prompt },
    { key, limit: limit ?? (type === 'image' ? 0.25 : 2), request },
  );
  console.log(result.id, result.model, 'USD', result.costUsd);
  const media = await request(result.url, { redirect: 'error', signal: AbortSignal.timeout(90000) });
  const mime = media.headers.get('content-type')?.split(';')[0];
  const ext =
    type === 'video'
      ? mime === 'video/mp4'
        ? 'mp4'
        : null
      : new Map([
          ['image/png', 'png'],
          ['image/jpeg', 'jpg'],
          ['image/webp', 'webp'],
        ]).get(mime);
  if (!media.ok || !ext || !media.body)
    throw new Error('Unexpected media response. Check activity before retrying.');
  const path = resolve(result.id + '.' + ext);
  await writeFile(path, media.body, { flag: 'wx', mode: 0o600 });
  console.log('Saved', path);
  const imported = await editor('/media_import', {
    paths: [path],
    bin: 'Pixel Router',
    copyToProject: true,
    sequence: '',
    transcribe: false,
  });
  if (!imported.ok || imported.result?.error || imported.result?.ok === false)
    throw new Error('Import failed. Import the saved file manually.');
  return imported.result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      type: { type: 'string' },
      prompt: { type: 'string' },
      'allow-live': { type: 'boolean' },
      'max-usd': { type: 'string' },
    },
  });
  await importMedia({
    type: values.type,
    prompt: values.prompt,
    key: process.env.PIXELROUTER_API_KEY,
    allowLive: values['allow-live'],
    limit: values['max-usd'] === undefined ? undefined : Number(values['max-usd']),
  });
}
