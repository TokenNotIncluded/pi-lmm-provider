import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { getAgentDir, VERSION } from '@earendil-works/pi-coding-agent';
import { join } from 'node:path';
import { modelInfo } from './model-info.ts';
import { LmmIntegration } from './provider.ts';
import { CurrencySettings, CURRENCY_USAGE, currencySummary } from './currency.ts';
import { cacheAdvice } from './cache.ts';
import { registerToolGuidance, registerToolGuard } from './tool-guidance.ts';
import { PROVIDER_ID, boundedSignal, safeMessage } from './protocol.ts';
import { bearerFromHeaders } from './stream.ts';
import { diagnosticsReport, expectedModelDeclaration, type DiagnosticMessage, type RelayDiagnostics } from './response.ts';
import { requireSupportedPiVersion } from './host-compat.mjs';

/** Native Pi provider entry. No account credentials are read from environment variables. */
export default function lmmExtension(pi: ExtensionAPI): void {
  requireSupportedPiVersion(VERSION);
  let context: ExtensionContext | undefined;
  let latestStatus: string | undefined;
  let latestDiagnostics: RelayDiagnostics | undefined;
  const currencySettings = new CurrencySettings(join(getAgentDir(), 'lmm-currency.json'));
  const integration = new LmmIntegration({
    issuer: process.env.LMM_ISSUER || undefined,
    currencyPreference: currencySettings.get(),
    refreshJournalDirectory: join(getAgentDir(), 'lmm-refresh-journal'),
    onStatus(status) {
      latestStatus = status;
      if (context?.hasUI) context.ui.setStatus(PROVIDER_ID, status);
    },
  });
  pi.registerProvider(integration.provider);
  registerToolGuidance(pi);
  registerToolGuard(pi);

  pi.on('session_start', async (_event, ctx) => {
    context = ctx;
    latestDiagnostics = undefined;
    if (ctx.hasUI) {
      ctx.ui.setStatus(PROVIDER_ID, latestStatus);
      if (currencySettings.loadWarning) ctx.ui.notify(currencySettings.loadWarning, 'warning');
    }
    // Pi may have fallen back to another provider because the saved LMM model
    // was absent from an empty/expired cache. Recover discovery without replacing
    // the selected model. Supported hosts lacking this capability can use /lmm-prices.
    const savedProvider = (pi as { getSettings?: () => { defaultProvider?: string } }).getSettings?.().defaultProvider;
    if (ctx.model && ctx.model.provider !== PROVIDER_ID && savedProvider !== PROVIDER_ID) return;
    const result = await ctx.modelRegistry.refresh({
      providers: [PROVIDER_ID], allowNetwork: true, signal: boundedSignal(ctx.signal),
    });
    const error = result.errors.get(PROVIDER_ID);
    if (error && ctx.hasUI) ctx.ui.notify(safeMessage(error), 'warning');
    if (!error && ctx.model?.provider === PROVIDER_ID) {
      const readableModel = integration.modelForLegacyId(ctx.model.id);
      if (readableModel) await pi.setModel(readableModel);
    }
  });

  pi.on('message_end', (event, ctx) => {
    if (event.message.role !== 'assistant' || event.message.provider !== PROVIDER_ID) return;
    const diagnostics = (event.message as DiagnosticMessage).lmmDiagnostics;
    if (!diagnostics) return;
    latestDiagnostics = structuredClone(diagnostics);
    const different = diagnostics.reportedModels.filter((name) => !expectedModelDeclaration(diagnostics.requestedModel, name));
    if (ctx.hasUI && different.length) {
      ctx.ui.notify(`LMM requested ${diagnostics.requestedModel}; gateway reported ${different.join(', ')}. Names differ; aliases or snapshots are possible. Run /lmm-diagnostics for details.`, 'warning');
    }
  });

  pi.registerCommand('lmm-model', {
    description: 'Show the selected model’s effective thinking level and local token budgets offline.',
    async handler(_args, ctx) {
      const model = ctx.model;
      const settings = (pi as { getSettings?: () => { defaultThinkingLevel?: ReturnType<ExtensionAPI['getThinkingLevel']> } }).getSettings?.();
      const content = model?.provider === PROVIDER_ID
        ? modelInfo(integration.currentModelInfo(model.id), model, pi.getThinkingLevel(),
          settings?.defaultThinkingLevel, ctx.getContextUsage()?.tokens)
        : 'Select an LMM model with /model first.';
      pi.sendMessage({ customType: 'lmm-model', display: true, content }, { triggerTurn: false });
    },
  });

  pi.registerCommand('lmm-diagnostics', {
    description: 'Inspect the last LMM request and gateway model declarations without network requests.',
    async handler(_args, _ctx) {
      pi.sendMessage({ customType: 'lmm-diagnostics', display: true,
        content: latestDiagnostics ? diagnosticsReport(latestDiagnostics) : 'No LMM request diagnostics captured in this session yet. Send a request first.' }, { triggerTurn: false });
    },
  });

  pi.registerCommand('lmm-cache', {
    description: 'Inspect cache compatibility without making a model or authorization request.',
    async handler(_args, ctx) {
      const model = ctx.model?.provider === PROVIDER_ID
        ? ctx.modelRegistry.find(PROVIDER_ID, ctx.model.id) ?? ctx.model : undefined;
      pi.sendMessage({ customType: 'lmm-cache', display: true, content: cacheAdvice(model) }, { triggerTurn: false });
    },
  });

  pi.registerCommand('lmm-currency', {
    description: `Set persistent wallet display only: ${CURRENCY_USAGE}; no arguments shows current settings.`,
    getArgumentCompletions(prefix) {
      const choices = ['credits', 'usd', 'cny'].filter((unit) => unit.startsWith(prefix.toLowerCase()));
      return choices.length ? choices.map((unit) => ({ value: unit, label: unit })) : null;
    },
    async handler(args, _ctx) {
      let content: string;
      try {
        if (args.trim()) integration.setCurrencyPreference(currencySettings.set(args));
        content = currencySummary(currencySettings.get());
        if (!args.trim() && currencySettings.loadWarning) content += ` ${currencySettings.loadWarning}`;
      } catch {
        // Do not echo filesystem errors (which can contain unrelated local paths or data).
        content = `Currency setting was not changed. Usage: ${CURRENCY_USAGE}. CNY requires a positive finite manual rate (at most 1000000), or a previously saved rate. Check that the Pi agent directory is writable.`;
      }
      pi.sendMessage({ customType: 'lmm-currency', display: true, content }, { triggerTurn: false });
    },
  });

  pi.registerCommand('lmm-prices', {
    description: 'Refresh LMM models and inspect account-specific prices.',
    async handler(filter, ctx) {
      await integration.refreshMetadata(boundedSignal(ctx.signal));
      const result = await ctx.modelRegistry.refresh({
        providers: [PROVIDER_ID], allowNetwork: true, force: true, signal: boundedSignal(ctx.signal),
      });
      const error = result.errors.get(PROVIDER_ID);
      pi.sendMessage({
        customType: 'lmm-prices', display: true,
        content: error ? safeMessage(error) : integration.prices(filter.trim()),
      }, { triggerTurn: false });
    },
  });

  pi.registerCommand('lmm-revoke', {
    description: 'Revoke the current LMM server authorization.',
    async handler(_args, ctx) {
      if (!ctx.hasUI) {
        pi.sendMessage({ customType: 'lmm-revoke', display: true, content: 'LMM revoke requires an interactive UI confirmation.' }, { triggerTurn: false });
        return;
      }
      const auth = await ctx.modelRegistry.getProviderAuth(PROVIDER_ID);
      if (!auth?.auth.headers) {
        ctx.ui.notify('No LMM OAuth authorization is configured.', 'warning');
        return;
      }
      if (!await ctx.ui.confirm('Revoke LMM authorization', 'Revoke the current LMM server authorization?')) return;
      try {
        await integration.revoke(bearerFromHeaders(auth.auth.headers), boundedSignal(ctx.signal));
        await ctx.modelRegistry.refresh({ providers: [PROVIDER_ID], allowNetwork: false, signal: boundedSignal(ctx.signal) });
        ctx.ui.notify('LMM server authorization revoked. Use /logout to clear the local login.', 'info');
      } catch (error) {
        ctx.ui.notify(safeMessage(error), 'error');
      }
    },
  });

  pi.on('session_shutdown', () => {
    integration.dispose();
    context = undefined;
  });
}
