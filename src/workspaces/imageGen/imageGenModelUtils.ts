/**
 * Pure helpers for the Images page (Create › Images): model grouping and
 * search, text-to-image → edit variant lookup, and aspect ratio fallback.
 * No React here so the logic can be unit-tested with node --test.
 */

export type ImageModelOptionLike = {
  id: string;
  label: string;
  provider: string;
  goodFor?: string;
};

export type ImageModelGroup<T extends ImageModelOptionLike> = {
  id: string;
  label: string;
  models: T[];
};

/** Model families in the order the picker shows them. */
const FAMILY_RULES: Array<{ id: string; label: string; test: (option: ImageModelOptionLike) => boolean }> = [
  { id: 'auto', label: 'Auto', test: (o) => o.id === 'auto' },
  { id: 'local', label: 'Local (free)', test: (o) => o.provider === 'Local' },
  { id: 'google', label: 'Google · Gemini / Nano Banana / Imagen', test: (o) => /^(gemini|imagen|nano-banana)/.test(o.id) },
  { id: 'seedream', label: 'ByteDance · Seedream / WAN', test: (o) => /^(seedream|wan-)/.test(o.id) },
  { id: 'flux', label: 'Black Forest Labs · FLUX', test: (o) => /flux/.test(o.id) },
  { id: 'gpt', label: 'OpenAI · GPT Image', test: (o) => /^gpt-image/.test(o.id) },
  { id: 'krea', label: 'Krea', test: (o) => /^krea/.test(o.id) },
  { id: 'qwen', label: 'Qwen', test: (o) => /^qwen/.test(o.id) },
  { id: 'higgsfield', label: 'Higgsfield · Soul', test: (o) => /^soul-/.test(o.id) },
  { id: 'imagineart', label: 'ImagineArt', test: (o) => /^imagineart/.test(o.id) },
  { id: 'other', label: 'More models', test: () => true },
];

export const imageModelFamily = (option: ImageModelOptionLike): string =>
  (FAMILY_RULES.find((rule) => rule.test(option)) ?? FAMILY_RULES[FAMILY_RULES.length - 1]).id;

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Every word of the query must appear in label, id, provider, family or description. */
export const matchesImageModelQuery = (option: ImageModelOptionLike, query: string): boolean => {
  const words = normalize(query).split(' ').filter(Boolean);
  if (words.length === 0) return true;
  const family = FAMILY_RULES.find((rule) => rule.id === imageModelFamily(option))?.label ?? '';
  const haystack = normalize(`${option.label} ${option.id} ${option.provider} ${family} ${option.goodFor ?? ''}`);
  const compact = haystack.replace(/ /g, '');
  return words.every((word) => haystack.includes(word) || compact.includes(word));
};

export const groupImageModels = <T extends ImageModelOptionLike>(options: T[], query = ''): ImageModelGroup<T>[] => {
  const groups = new Map<string, ImageModelGroup<T>>();
  for (const rule of FAMILY_RULES) groups.set(rule.id, { id: rule.id, label: rule.label, models: [] });
  for (const option of options) {
    if (!matchesImageModelQuery(option, query)) continue;
    groups.get(imageModelFamily(option))!.models.push(option);
  }
  return [...groups.values()].filter((group) => group.models.length > 0);
};

/** Explicit pairs whose ids do not follow the `<id>-edit` pattern. */
const EDIT_VARIANT_OVERRIDES: Record<string, string> = {
  'qwen-max-fal-t2i': 'qwen-max-fal-edit',
  'wan-v27-pro-fal': 'wan-v27-pro-edit-fal',
};

/**
 * The edit variant of a text-to-image model (e.g. seedream-v55-fal →
 * seedream-v55-fal-edit), or null when there is none or the model already
 * takes references.
 */
export const findImageEditVariant = (
  modelId: string,
  referenceLimits: Record<string, number | undefined>,
): string | null => {
  if ((referenceLimits[modelId] ?? 0) > 0) return null;
  const candidates = [EDIT_VARIANT_OVERRIDES[modelId], `${modelId}-edit`].filter(Boolean) as string[];
  return candidates.find((id) => (referenceLimits[id] ?? 0) > 0) ?? null;
};

/** The text-to-image model an edit variant belongs to (reverse of findImageEditVariant). */
export const findImageBaseVariant = (
  modelId: string,
  referenceLimits: Record<string, number | undefined>,
): string | null => {
  const override = Object.entries(EDIT_VARIANT_OVERRIDES).find(([, edit]) => edit === modelId)?.[0];
  if (override) return override;
  if (!modelId.endsWith('-edit')) return null;
  const base = modelId.slice(0, -'-edit'.length);
  return base in referenceLimits ? base : null;
};

/** '235:100' → 2.35, '16:9' → 1.778 */
export const aspectRatioValue = (ratio: string): number => {
  const [w, h] = ratio.split(':').map(Number);
  return w > 0 && h > 0 ? w / h : 1;
};

/** Human label: '239:100' → '2.39:1', '16:9' stays. */
export const formatAspectRatio = (ratio: string): string => {
  const [w, h] = ratio.split(':').map(Number);
  if (h === 100 && w > 100) return `${(w / 100).toFixed(2)}:1`;
  return ratio;
};

/**
 * The ratio the model will actually use: the requested one when supported,
 * otherwise the supported ratio closest in shape (compared in log space so
 * 2.39:1 maps to the widest available, not to 1:1).
 */
export const resolveSupportedAspectRatio = <R extends string>(requested: string, available: readonly R[]): R => {
  if ((available as readonly string[]).includes(requested)) return requested as R;
  if (available.length === 0) return requested as R;
  const target = Math.log(aspectRatioValue(requested));
  let best = available[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const ratio of available) {
    const distance = Math.abs(Math.log(aspectRatioValue(ratio)) - target);
    if (distance < bestDistance) {
      best = ratio;
      bestDistance = distance;
    }
  }
  return best;
};
