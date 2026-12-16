import { parseMetadata, type ServerMetadata } from './server-metadata.ts';
import type { Model, ModelCost } from '@earendil-works/pi-ai';
import {
  PROVIDER_ID, SUPPORTED_APIS, base64url, canonicalId, nullableNumber, object, nonnegative,
  requireValue, text, unixSeconds, type LmmApi,
} from './protocol.ts';

export interface Group { id: string; name: string; scope: string; multiplier: number | null }
export interface Pricing {
  currency: string; unit: string; price_basis: string;
  group_multiplier: number | null;
  input: number | null; output: number | null; cache_read: number | null; cache_write: number | null; request: number | null;
  final_cost_depends_on_usage: boolean; updated_at: number;
}
export interface CatalogEntry {
  id: string; group_id: string; group: string; upstream_model: string; name: string;
  metadata?: ServerMetadata; apis: LmmApi[]; pricing: Pricing; native_cost: ModelCost | null;
}
export interface Catalog { schema_version: 1; resource: string; updated_at: number; groups: Group[]; models: CatalogEntry[] }

function parseGroup(value: unknown): Group {
  const row = object(value);
  const id = canonicalId(row.id);
  const name = text(row.name);
  requireValue(id === base64url(name) && row.scope === `group:${id}`);
  return { id, name, scope: `group:${id}`, multiplier: nullableNumber(row.multiplier) };
}

function parsePricing(value: unknown): Pricing {
  const row = object(value);
  requireValue(typeof row.final_cost_depends_on_usage === 'boolean');
  return {
    currency: text(row.currency, 16), unit: text(row.unit, 64), price_basis: text(row.price_basis, 64),
    group_multiplier: nullableNumber(row.group_multiplier),
    input: nullableNumber(row.input), output: nullableNumber(row.output), cache_read: nullableNumber(row.cache_read),
    cache_write: nullableNumber(row.cache_write), request: nullableNumber(row.request),
    final_cost_depends_on_usage: row.final_cost_depends_on_usage, updated_at: unixSeconds(row.updated_at),
  };
}

function nativeCost(value: unknown, pricing: Pricing): ModelCost | null {
  // Missing fields are an explicit integration gate, never a zero-price fallback.
  if (value === null || value === undefined) return null;
  const row = object(value);
  const cost: ModelCost = {
    input: nonnegative(row.input), output: nonnegative(row.output),
    cacheRead: nonnegative(row.cacheRead), cacheWrite: nonnegative(row.cacheWrite),
  };
  requireValue(pricing.currency === 'USD' && pricing.unit === 'million_tokens' &&
    (pricing.price_basis === 'configured_base_rates' || pricing.price_basis === 'dynamic_estimate' || pricing.price_basis === 'effective_user_rates') && pricing.request === null,
    'LMM advertised a native cost for incompatible billing.');
  requireValue(cost.input === pricing.input && cost.output === pricing.output && cost.cacheRead === pricing.cache_read && cost.cacheWrite === pricing.cache_write,
    'LMM native cost differs from its already-adjusted server rates.');
  return cost;
}

function parseEntry(value: unknown, groups: ReadonlyMap<string, Group>): CatalogEntry {
  const row = object(value);
  const group_id = canonicalId(row.group_id);
  const group = text(row.group);
  const upstream_model = text(row.upstream_model, 512);
  const id = text(row.id, 4096);
  requireValue(groups.get(group_id)?.name === group && id === `lmm:${group_id}:${base64url(upstream_model)}`);
  requireValue(Array.isArray(row.apis) && row.apis.length > 0 && row.apis.length <= 16);
  const apis: LmmApi[] = [];
  for (const value of row.apis) {
    const api = text(value, 64);
    if ((SUPPORTED_APIS as readonly string[]).includes(api)) apis.push(api as LmmApi);
  }
  requireValue(new Set(apis).size === apis.length);
  const pricing = parsePricing(row.pricing);
  return { id, group_id, group, upstream_model, name: text(row.name), metadata: parseMetadata(row.metadata), apis, pricing, native_cost: nativeCost(row.native_cost, pricing) };
}

export function parseCatalog(value: unknown, resource: string, grantedScope: string): Catalog {
  const body = object(value);
  requireValue(body.schema_version === 1 && body.resource === resource);
  requireValue(Array.isArray(body.groups) && body.groups.length <= 2000 && Array.isArray(body.models) && body.models.length <= 20_000);
  const scopes = new Set(grantedScope.split(' '));
  const groups = body.groups.map(parseGroup);
  const byGroup = new Map(groups.map((group) => [group.id, group]));
  requireValue(byGroup.size === groups.length && groups.every((group) => scopes.has(group.scope)), 'LMM catalog contains a group outside the granted OAuth scopes.');
  const models = body.models.map((value) => parseEntry(value, byGroup));
  requireValue(new Set(models.map((model) => model.id)).size === models.length);
  return { schema_version: 1, resource, updated_at: unixSeconds(body.updated_at), groups, models };
}

/** Host capabilities derived from server metadata and supported transports. */
export interface VerifiedCapabilities {
  api: LmmApi;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  input: ('text' | 'image')[];
  /** Explicit protocol flags, reviewed with the capability source. */
  compat: NonNullable<Model<LmmApi>['compat']>;
  /** Public Pi catalog rates used only when LMM cannot express variable billing in ModelCost. */
  referenceCost?: ModelCost;
  /** Numeric host placeholders are disclosed separately from server billing. */
  unknownCostFields?: string[];
  thinkingLevelMap?: Model<LmmApi>['thinkingLevelMap'];
  provenance: string;
  sources?: Record<'context' | 'output' | 'reasoning' | 'levels', string>;
}
export type CapabilityResolver = (entry: Readonly<CatalogEntry>) => VerifiedCapabilities | undefined;
export interface Admission {
  entry: CatalogEntry;
  model?: Model<LmmApi>;
  maxContextWindow?: number;
  sources?: VerifiedCapabilities['sources'];
  reason?: string;
}

/** Pi renders model.id in its native picker. Keep wire IDs separate from readable IDs. */
export function nativeModelId(entry: Pick<CatalogEntry, 'group' | 'upstream_model'>): string {
  const part = (value: string) => value.replaceAll('%', '%25').replaceAll(' / ', '%20%2F%20');
  return `${part(entry.group)} / ${part(entry.upstream_model)}`;
}

export function admitCatalog(catalog: Catalog, issuer: string, resolve: CapabilityResolver = () => undefined): Admission[] {
  return catalog.models.map((entry) => {
    const capabilities = resolve(entry);
    if (!capabilities) return { entry, reason: 'Capability metadata unavailable; not registered in /model.' };
    const cost = entry.native_cost ?? capabilities.referenceCost;
    if (!cost) return { entry, reason: 'No native or reference cost; available for price inspection only.' };
    requireValue(entry.apis.includes(capabilities.api) && Number.isSafeInteger(capabilities.contextWindow) && capabilities.contextWindow > 0 &&
      Number.isSafeInteger(capabilities.maxTokens) && capabilities.maxTokens > 0 && capabilities.maxTokens <= capabilities.contextWindow &&
      typeof capabilities.reasoning === 'boolean' && capabilities.input.length > 0 && capabilities.input.every((input) => input === 'text' || input === 'image'));
    text(capabilities.provenance);
    const multiplier = entry.pricing.group_multiplier === null ? 'unknown' : `${entry.pricing.group_multiplier}×`;
    const estimate = entry.pricing.price_basis === 'dynamic_estimate' ? ' · estimate' : '';
    const variable = entry.native_cost ? '' : capabilities.unknownCostFields?.length ? ' · cost estimate incomplete (server billed)' : ' · reference estimate (server billed)';
    const contextWindow = Math.max(1, Math.floor(capabilities.contextWindow / 2));
    const model: Model<LmmApi> = {
      id: nativeModelId(entry), name: `${entry.group} / ${entry.upstream_model} · group ${multiplier}${estimate}${variable}`,
      provider: PROVIDER_ID, api: capabilities.api,
      baseUrl: capabilities.api === 'anthropic-messages' ? issuer : `${issuer}/v1`,
      reasoning: capabilities.reasoning, input: [...capabilities.input], contextWindow,
      maxTokens: Math.min(capabilities.maxTokens, contextWindow, entry.metadata?.gateway_max_output_tokens ?? Infinity), compat: structuredClone(capabilities.compat), cost: structuredClone(cost),
      ...(capabilities.thinkingLevelMap ? { thinkingLevelMap: structuredClone(capabilities.thinkingLevelMap) } : {}),
    };
    return { entry, model, maxContextWindow: capabilities.contextWindow, sources: capabilities.sources };
  });
}

function amount(value: number | null): string { return value === null ? 'unknown' : String(Number(value.toPrecision(12))); }

export function priceReport(admissions: readonly Admission[], filter = '', groups: readonly Group[] = []): string {
  const selected = admissions.filter(({ entry }) => `${entry.id} ${entry.name} ${entry.group} ${entry.upstream_model}`.toLowerCase().includes(filter.toLowerCase()));
  const selectable = selected.filter(({ model }) => model);
  const readOnly = selected.filter(({ model }) => !model);
  const ordered = [...selectable, ...readOnly];
  const lines = [`LMM catalog: ${selectable.length} selectable chat models, ${readOnly.length} read-only entries. Selectable models shown first.`];
  const selectedGroups = groups.filter((group) => !filter || `${group.id} ${group.name}`.toLowerCase().includes(filter.toLowerCase()) ||
    selected.some(({ entry }) => entry.group_id === group.id));
  if (selectedGroups.length) {
    lines.push(`Authorized groups (${selectedGroups.length}):`);
    lines.push(...selectedGroups.map((group) => `  ${group.name} · group ×${amount(group.multiplier)} · ${selected.filter(({ entry }) => entry.group_id === group.id).length} matching catalog entries`));
  }
  lines.push(...ordered.map(({ entry, model, maxContextWindow, reason }) => {
    const p = entry.pricing;
    const expression = p.unit === 'expression' || p.price_basis === 'tiered_expression';
    const rates = expression
      ? '  Server expression billing; fixed per-token rates are not provided.'
      : p.unit === 'request'
        ? `  request ${amount(p.request)}; token rates are not provided.`
        : `  input ${amount(p.input)}, output ${amount(p.output)}, cache read ${amount(p.cache_read)}, cache write ${amount(p.cache_write)}, request ${amount(p.request)}`;
    const selection = model ? `Select using native /model.${entry.native_cost ? '' : p.price_basis === 'cached_model_rates' ? ' Pi cost retains a cached model estimate; server rates are unknown.' : ' Host cost is an estimate; settlement uses server rates.'}`
      : reason ?? 'Read-only; not registered in /model.';
    return [
      `${entry.group} / ${entry.upstream_model}`,
      `  ${p.currency}/${p.unit}; ${p.price_basis}; group ×${amount(p.group_multiplier)} (already included)`,
      rates,
      ...(model && maxContextWindow ? [`  Context ${model.contextWindow} of ${maxContextWindow} tokens; model output limit ${model.maxTokens} tokens.`] : []),
      `  ${selection} Snapshot ${new Date(p.updated_at * 1000).toISOString()}.`,
    ].join('\n');
  }));
  if (!selected.length) lines.push('No catalog entries match this filter.');
  lines.push('Displayed rates are rounded to 12 significant digits. Wallet display currency does not change server pricing.');
  lines.push('Final billing depends on usage and current server policy; this is not a locked quote or a budget approval. Unknown is not free.');
  return lines.join('\n');
}
