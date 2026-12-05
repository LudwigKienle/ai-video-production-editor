#!/usr/bin/env node
// Writes src/fx/effects/filmEmulation/spectral/filmData.ts from the versioned
// data files in spectral/data/*.json (the repo's TypeScript set-up has no JSON
// imports). Run after editing a JSON file:  node scripts/film-emulation-data.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'fx', 'effects', 'filmEmulation', 'spectral');
const read = (name) => JSON.parse(readFileSync(join(dir, 'data', `${name}.json`), 'utf8'));
const records = [
  ['KODAK_5203', read('kodak-5203')],
  ['KODAK_5219', read('kodak-5219')],
  ['KODAK_2383', read('kodak-2383')],
];
const lines = [
  '// GENERATED from data/*.json by scripts/film-emulation-data.mjs — edit the JSON files, then regenerate.',
  '// Kodak data-sheet curves, digitised from the published plots (see each record for source and accuracy).',
  '',
];
for (const [name, record] of records) lines.push(`export const ${name} = ${JSON.stringify(record)} as const;`, '');
writeFileSync(join(dir, 'filmData.ts'), lines.join('\n'));
console.log(`filmData.ts written (${records.length} records)`);
