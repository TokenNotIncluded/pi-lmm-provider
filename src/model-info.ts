import { isDeepStrictEqual } from 'node:util';
import {
  clampThinkingLevel, getSupportedThinkingLevels,
  type Api, type Model, type ModelThinkingLevel,
} from '@earendil-works/pi-ai';
import type { Admission } from './catalog.ts';
import { LEGACY_DEFAULT_OUTPUT_TOKENS } from './stream.ts';

export function modelInfo(
  item: Admission | undefined, selected: Model<Api>, session: ModelThinkingLevel,
  configured?: ModelThinkingLevel, used?: number | null,
): string {
  const model = item?.model;
  if (!item || !model || model.provider !== selected.provider || model.id !== selected.id ||
      model.api !== selected.api || model.contextWindow !== selected.contextWindow ||
      model.maxTokens !== selected.maxTokens || model.reasoning !== selected.reasoning ||
      !isDeepStrictEqual(model.thinkingLevelMap, selected.thinkingLevelMap)) {
    return 'Current LMM capabilities are missing or changed. Run /lmm-prices and reselect the model with /model.';
  }
  const sources = item.sources;
  const effective = clampThinkingLevel(model, session);
  const gateway = item.entry.metadata?.gateway_max_output_tokens;
  const implicit = Math.min(model.maxTokens, gateway ?? LEGACY_DEFAULT_OUTPUT_TOKENS);
  const estimate = typeof used === 'number' && Number.isSafeInteger(used) && used >= 0
    ? Math.max(0, Math.min(implicit, model.contextWindow - used)) : undefined;
  return [
    'Selected LMM model: ' + model.id + ' (' + model.api + ')',
    'Configured Pi default: ' + (configured ? configured + ' → ' + clampThinkingLevel(model, configured) : 'not exposed or unset'),
    'Session level: ' + session + ' · Effective level: ' + effective,
    'Supported levels: ' + getSupportedThinkingLevels(model).join(', ') + ' · Map: ' + (sources?.levels ?? 'unspecified'),
    'Reasoning: ' + (model.reasoning ? 'enabled' : 'disabled') + ' · Source: ' + (sources?.reasoning ?? 'unspecified'),
    'Context budget: ' + model.contextWindow + ' of ' + (item.maxContextWindow ?? 'unknown') + ' · Source: ' + (sources?.context ?? 'unspecified'),
    'Output ceiling: ' + model.maxTokens + ' · Source before caps: ' + (sources?.output ?? 'unspecified'),
    'Gateway ceiling: ' + (gateway ?? 'unknown') + ' · Default request cap: ' + implicit,
    'Estimated room for this reply: ' + (estimate ?? 'unknown') + ' tokens before new input, tools and reserves.',
    'These are local budgets. Only /lmm-diagnostics shows effort sent on the last request.',
  ].join('\n');
}
