# LMM provider for Pi

<!-- readmeter:views -->
![README](https://github.com/LIghtJUNction/gh-readmeter/releases/download/portfolio-readmeters/repo-1368167159.gif)![README views (estimated)](https://img.shields.io/github/downloads/LIghtJUNction/gh-readmeter/portfolio-readmeters/repo-1368167159.gif.svg?label=README+%E6%9F%A5%E7%9C%8B%E6%AC%A1%E6%95%B0%EF%BC%88%E4%BC%B0%E7%AE%97%EF%BC%89&style=flat-square&labelColor=24292f&color=087f70&displayAssetName=false)
<!-- /readmeter:views -->

Current discovery and caching behavior: [Dynamic OAuth catalog](DYNAMIC_CATALOG.md).

<img src="https://raw.githubusercontent.com/TokenNotIncluded/pi-lmm-provider/main/assets/icon.svg" alt="LMM for Pi" width="96" height="96" />

Use [LMM](https://api.lmm.best) models from Pi's native provider and model selector. Authentication runs through browser OAuth with a loopback callback and PKCE, so the extension never asks you to paste an API key into Pi.

The `v0.1.0-alpha.7` source requires **stable Pi 1.0.4 or newer**. Raising the minimum is a breaking compatibility change from the earlier `>=0.86.1` declaration. Pi 0.86.1, 0.87.1 and 0.99.2 are explicitly unsupported; their earlier compatibility failures remain failures. Newer stable versions are not blocked by a version ceiling, but that is not a promise that every future release has been tested. See [Preview status](#preview-status) before relying on it for production work.

## Requirements

- Stable Pi 1.0.4 or newer; the supported host matrix retains fixed 1.0.4 and 1.5.2 checks alongside the current npm `latest`
- Node.js 22.19.0 or newer
- An LMM account

## Install

The npm commands below follow the registry's current `alpha` distribution tag. A successful source CI run does not update that channel. To use this `0.1.0-alpha.7` checkout's installer, run `node scripts/install.mjs /absolute/path/to/pi-lmm-provider` from the checkout. The release workflow must verify registry integrity and the `alpha` tag before the npm channel is treated as this same version.

Install the current GitHub provider with the source-switching installer (this command uses the npm package's installer):

```sh
npm exec --yes --package=@tokennotincluded/pi-lmm-provider@alpha -- lmm-pi-provider git:github.com/TokenNotIncluded/pi-lmm-provider
```

To use the separately published npm alpha instead (which may lag behind GitHub fixes):

```sh
npm exec --yes --package=@tokennotincluded/pi-lmm-provider@alpha -- lmm-pi-provider npm:@tokennotincluded/pi-lmm-provider@alpha
```

For a local checkout:

```sh
npm exec --yes --package=@tokennotincluded/pi-lmm-provider@alpha -- lmm-pi-provider /absolute/path/to/pi-lmm-provider
```

Add `--local` at the end to install for the current project. The installer checks `--version` on the same Pi executable it will use for installation. An unsupported version stops with `LMM_PI_HOST_UNSUPPORTED`; an executable that cannot be inspected stops with `LMM_PI_HOST_UNVERIFIED`. Both stop before installing or removing sources. `LMM_PI_BIN` can select an absolute path to your intended Pi executable.

After that check, the installer installs the chosen source, then removes other configured copies of this exact package from the user and current-project scopes. If the new install fails, it leaves the old copies configured. It does not remove unrelated packages. Restart Pi after switching sources. Direct `pi install` commands do not perform this cleanup; if you used one, run the source-switching command above once to reconcile the copies.

When upgrading from Pi 0.86.1, 0.87.1 or 0.99.2, upgrade the Pi executable first and confirm that its `pi --version` is at least stable 1.0.4. Then switch the provider source and restart Pi. The extension also checks the executing host's exported `VERSION` before registering providers, commands or event handlers. An unsupported host is refused without replacing your existing settings or login; malformed and prerelease version strings are refused as well.

To update one already-selected source without switching it:

```sh
pi update npm:@tokennotincluded/pi-lmm-provider
```

## Use

1. Run `/login` and choose LMM.
2. Complete authentication in the browser.
3. Run `/model` and select an available LMM model.

The extension also provides these commands:

- `/lmm-prices` refreshes the account-specific model catalog and displays current pricing.
- `/lmm-model` shows the selected model’s supported and effective thinking levels, capacity sources, and token budgets offline.
- `/lmm-diagnostics` displays the latest request model, sent `reasoning_effort`, gateway-reported model names, and whether a leading thinking wrapper was repaired. It makes no network requests.
- `/lmm-cache` displays the selected model's cache settings and help without making network requests.
- `/lmm-revoke` revokes the server authorization after interactive confirmation.
- `/logout` removes the local Pi login.

Current alpha releases request the LMM application scopes `catalog:read balance:read usage:read models:invoke` plus the built-in `mcp:bounties` and `mcp:drawing` scopes. Older alpha installations may have an authorization created before one or more of those scopes existed. The server preserves those historical grants without silently adding permissions the installed client did not request. After updating the provider, run `/login` again if you need a newly introduced protected resource such as usage activity or a built-in MCP endpoint.

If login times out, open the new link from `/login` with the intended browser account. A cancelled login can be restarted immediately. For a rejected grant or missing permission, select LMM in `/logout` and start `/login` again. Other providers keep their own logins. A read-only network interruption does not revoke the grant.

Selectable models come from the account-specific LMM catalog. Every authorized text-capable model with a supported advertised protocol is retained, including new names absent from Pi or models.dev. The last verified account model list is cached for up to 24 hours and bound to the OAuth login session. The relay validates every request against live account, group and model policy.

The plugin automatically fetches the complete public [models.dev catalog](https://models.dev/api.json?type=all) and caches it for 24 hours. ETag revalidation, atomic replacement and concurrent-request deduplication keep the cache current; failed downloads preserve valid older data. `LMM_MODELS_DEV_CACHE` selects the cache file and `LMM_MODELS_DEV_TTL_MS` sets its lifetime. The default is the platform cache directory under `lmm/models-dev-v1.json`. Public requests contain no LMM credentials or account data. MIT attribution remains in `src/models-dev.LICENSE`.

Metadata matching tolerates case, punctuation, provider prefixes, reordered tokens, date suffixes and small spelling differences. Numeric generations and sizes stay distinct, ambiguous matches stay unknown, and wire model IDs never change. Server metadata wins over public metadata and installed host profiles. The native picker uses half the verified context capacity by default, rounded down, and /lmm-prices reports both values. If capacity is unknown, the default is half a conservative 32,768-token capacity. Pi honors the server’s gateway output ceiling when provided. Explicit specialized types and models without text input/output remain inspection-only.

After upgrading from an older alpha, restart Pi and run `/model` or `/lmm-prices` once. The provider rebuilds the session-bound cache from the current Pi catalog; it does not trust stale `reasoning:false` metadata from an older plugin.

On supported hosts exposing effective settings, a saved LMM default also refreshes discovery after Pi falls back to another provider because LMM's cache is empty or expired. The current selection stays as chosen; use `/model` to select the refreshed LMM entry. A non-LMM selection with a non-LMM saved default skips this startup refresh. Hosts do not expose whether an initial non-LMM selection came from a fallback or an explicit CLI/SDK override, so a saved LMM default can still trigger discovery in that case. A supported host without effective-settings access can recover discovery with `/lmm-prices`.

Reasoning controls come from public reasoning options and installed host profiles. A public `interleaved.field = reasoning_content` declaration enables compatible reasoning-content replay. Group names never select model capabilities or cache behavior.

Variable billing or missing reference prices no longer hide authorized chat models. Complete account rates take priority. Pi requires numeric cost fields; missing estimates use host placeholders and the picker says `cost estimate incomplete (server billed)`. This is not a free LMM price. `/lmm-prices` preserves unknown server rates and wallet settlement remains authoritative.

## Wallet display currency

`/lmm-currency` shows the current preference. `/lmm-currency credits` (the default) and `/lmm-currency usd` switch the wallet status locally, without a network or paid model request. USD is available only with a strictly validated v2 USD balance; legacy v1's `USD` label is not proof of a dollar conversion and remains unavailable in fiat mode.

For renminbi, use `/lmm-currency cny <USD-to-CNY-rate>` with your own positive finite estimate, for example `/lmm-currency cny 6.5` **only if that is the rate you intend to use**. The status explicitly labels CNY as estimated using a manual rate. No rate is hardcoded, fetched from a third party, or derived from model group multipliers. `/lmm-currency cny` reuses a saved rate; without one it leaves the preference unchanged. Rates above 1,000,000, zero, negative, non-finite and invalid inputs are rejected. Out-of-range converted amounts are unavailable, never fabricated zero.

Preferences persist across sessions and `/reload` in `<agent-dir>/lmm-currency.json` (normally `~/.pi/agent/lmm-currency.json`; respects `PI_CODING_AGENT_DIR`), not in Pi's built-in `/settings`. Example file: `{"version":1,"unit":"cny","usdToCny":6.5}`. Only display preferences are stored, not wallet balances or credentials. Invalid/unreadable configuration falls back to credits with a warning, without overwriting the file. Failed commands or saves preserve the current preference; valid commands update the wallet status immediately and subsequent balance refreshes retain the selection. Known stale balances keep their stale marker; missing amounts/bases/rates stay unavailable. To refresh the wallet without a paid request, use `/lmm-prices`.

This setting covers **wallet status only**. `/lmm-prices` still reports the server's **USD pricing**; Pi's model costs are unchanged. Switching the display does not change the credit ledger, billing, authorization or spending budgets. Fiat wallet values are display projections, not spendable fiat or locked exchange quotes.

## Thinking display and model diagnostics

Run /lmm-model before a request. It compares the configured Pi default, when available, with the session level and Pi's effective level. For a DeepSeek-style map supporting only off, high and max, Pi maps medium to high. Explicit server reasoning flags take precedence over models.dev, the installed Pi profile and the disabled fallback. Supported effort values come from models.dev when present, then the Pi profile, then Pi's level defaults. The protocol adapter selects the wire representation. Inspect the last request separately with /lmm-diagnostics. Cache retention and session-affinity flags do not change reasoning strength.

Context and output use the first available positive limits from LMM, models.dev, Pi or conservative fallbacks. The input limit can reduce context. Pi uses half that budget. The output ceiling also respects the selected window and the gateway limit. Without a gateway cap, implicit requests use at most 4096 tokens. Estimated room subtracts Pi's current usage from the selected window and caps the result at the implicit request limit. New messages, tool definitions and reserves can reduce it further. Unknown usage remains unknown. Cached or mismatched selections require a refresh. A fallback budget does not verify a model's actual capacity.

For Chat Completions streams, a leading `<thinking>...</thinking>` wrapper in assistant text is recovered into Pi's thinking field as it arrives, including tags split across SSE frames. Existing reasoning fields are preserved. Tags inside ordinary prose or Markdown code fences remain literal. An unclosed leading wrapper is treated as thinking until the response ends; partial closing tags are retained rather than discarded. Only an exact leading wrapper is recognized, so a literal leading wrapper example should be fenced as code.

A successful streaming HTTP response must carry SSE. The relay checks JSON events and each protocol's completion marker before reporting success. A disconnect before the first event, incomplete output, an invalid stream, and a gateway rejection have distinct diagnostics. Check the partial answer and request log before retrying. The relay never automatically replays a billable request.

If an SSE event exceeds the one-million-character inspection limit, any previously held text is flushed and that event plus the rest of the stream passes through without further thinking recovery or model-name inspection. Earlier recovered thinking remains intact. This keeps buffering bounded and avoids guessing the wrapper state after an uninspected event.

JSON and event-stream media types are matched case-insensitively, including headers with charset parameters. This preserves structured IP-policy errors, model diagnostics and thinking recovery for valid mixed-case headers. Unsupported successful JSON-endpoint responses are rejected and their bodies cancelled.

Every LMM response stores `lmmDiagnostics` with the requested model, protocol, sent `reasoning_effort` when present, up to eight gateway-reported model identifiers, and whether thinking recovery occurred. Diagnostics do not copy request headers, prompts, or raw response bodies. Reported names are limited in length and characters, and obvious credential prefixes or authorization expressions are rejected; these checks cannot identify every possible secret mislabeled by a gateway as a model name. `/lmm-diagnostics` shows the latest request captured during the current session. A different gateway name produces an advisory; aliases and dated model snapshots can legitimately differ. Gateway model names are declarations, not proof of the backing model. Missing names are shown as not reported. The existing Pi `responseModel` field is preserved.

The relay continues to send the selected catalog model and never switches models during retries. Diagnostics do not change routing or authorize fallback models.

## Cache compatibility

A `pi-cache-optimizer` warning about missing `supportsLongCacheRetention` or `sendSessionAffinityHeaders` is a cache advisory, not evidence that OAuth or a model request failed. Run `/lmm-cache` to inspect the selected model's merged flags and open this help. That command does not read credentials, contact LMM, or trigger an assistant turn. The warning originates in the separate optimizer extension; LMM does not suppress its messages.

LMM's OpenAI Chat Completions gateway enables session-affinity headers for all admitted models. Long retention comes only from an installed host profile or explicit user override; no model or group whitelist enables it. After upgrading, restart Pi and inspect `/lmm-cache` before adding overrides. Reauthorization is needed only for actual grant or authentication problems.

For another route, set `supportsLongCacheRetention` to `true` only when the gateway and backing model accept the adapter's long-retention fields. Use `sendSessionAffinityHeaders: false` to opt out for a route that should not send session headers. Model names alone do not prove support. These flags request behavior; they neither enable caching on an unsupported server nor guarantee savings. Session-affinity headers identify a session, not an OAuth credential.

Edit `~/.pi/agent/models.json` (or `models.json` in your configured Pi agent directory). Merge the `providers.lmm` entries below into your existing file rather than overwriting other providers. Use the exact readable ID shown under LMM in `/model`, including the group and spaces, but without the leading `lmm/` provider label. Unknown IDs do not add or authorize a model.

A model-only override affects just the reviewed route:

```json
{
  "providers": {
    "lmm": {
      "modelOverrides": {
        "国产[Kimi/Deepseek/GLM] / deepseek-v4-pro": {
          "compat": {
            "supportsLongCacheRetention": true,
            "sendSessionAffinityHeaders": true
          }
        }
      }
    }
  }
}
```

Provider-level `compat` sets defaults for all LMM models, while `modelOverrides` wins for an individual model, including explicit `false`. A conservative default with one reviewed exception is:

```json
{
  "providers": {
    "lmm": {
      "compat": {
        "supportsLongCacheRetention": false,
        "sendSessionAffinityHeaders": false
      },
      "modelOverrides": {
        "国产[Kimi/Deepseek/GLM] / deepseek-v4-pro": {
          "compat": {
            "supportsLongCacheRetention": true,
            "sendSessionAffinityHeaders": true
          }
        }
      }
    }
  }
}
```

Do not enable provider-wide `true` merely to silence a warning: it applies to every current and future LMM catalog model. Reopen `/model` after editing, then use `/lmm-cache` to verify the flags. Cache behavior also depends on the request's cache-retention setting and session ID.

Only these two boolean compatibility overrides are forwarded from the selected model by the LMM relay. Other compatibility and capability metadata remain from the verified catalog profile. The examples do not replace OAuth, add an API key, change the issuer, grant groups/models, or increase the admitted output limit. Leave credentials, headers, `baseUrl`, and custom `models` out of a cache-only configuration.

Pi's [custom-model documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md#per-model-overrides) describes how provider and model overrides are merged. The automated tests load the examples above through the installed Pi host and verify the resulting OAuth/group/session-affinity request headers.

## Preview status

Package loading, host integration, protocol streaming and token refresh have automated coverage. Live OAuth, model calls, cancellation, account switching, revocation and billing reconciliation still require production acceptance before a stable release.

A successful installation or browser login alone does not prove that model calls and billing work end to end. See [CONTRACT_GAPS.md](CONTRACT_GAPS.md) for the remaining integration constraints.

Wallet status accepts both the legacy v1 balance response and v2's explicit public credits. In v2, `balance` is USD; the default credits status uses the validated `public_credit_balance`, never relabeling dollars as credits. Missing or inconsistent amounts remain unavailable; a previously verified balance is marked stale after a failed read. Run `/lmm-prices` to refresh discovery and wallet status without making a paid model request.

The price report shows selectable chat models before read-only entries, with separate counts; filtering still inspects both. Expression billing explicitly has no fixed token rates, and Pi vendor reference costs are not presented as LMM quotes. Displayed rates use 12 significant digits to remove binary floating-point noise; this does not change model costs or server billing. Audio/image or unknown-capability entries are not made chat-selectable just to populate the picker.

## Development

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm run pack:check
```

Run `npm run metadata:update` to warm or revalidate the public runtime cache. It reports available provider/model record counts and preserves an older valid cache when the public service is unavailable. There is no bundled model snapshot to regenerate. `LMM_ISSUER` can select another trusted HTTPS LMM origin; paths, credentials and insecure HTTP origins are rejected.

A clean development install may report `node-domexception@1.0.0` as deprecated. It is pulled in by Pi's Google SDK through `node-fetch`/`fetch-blob`, not by LMM's declared runtime dependencies. The upstream package's latest version is also deprecated. The provider does not suppress that warning or force a transitive major-version override merely to hide it.

## Publish an accepted npm release

The [Publish accepted npm release](.github/workflows/publish.yml) workflow publishes the existing GitHub release tarball through [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/). It runs manually from `main` on a GitHub-hosted runner with Node 26.11.1 and npm 12.2.0. No npm token or personal access token is stored in GitHub. The fixed `npm` environment should allow deployments from `main` only.

Configure the package's npm Trusted Publisher as follows; these values are case-sensitive:

| Field | Value |
| --- | --- |
| Provider | GitHub Actions |
| Organization or user | `TokenNotIncluded` |
| Repository | `pi-lmm-provider` |
| Workflow filename | `publish.yml` |
| Environment name | `npm` |
| Allowed actions | Allow direct `npm publish`; dist-tag management is not needed |

New npm trust configurations default to staged publishing, so direct publishing must be explicitly enabled. Complete the first successful publish within two days of configuring trust. The job needs `contents: read` to download the release and `id-token: write` to obtain its short-lived npm authorization; it does not need repository write permission.

After local and independent acceptance, create the version's GitHub release with `tokennotincluded-pi-lmm-provider-VERSION.tgz` and a `pi-SHA256SUMS` file containing exactly `SHA256  FILENAME`. Run the workflow with `version` (without `v`), `expected_sha256` from acceptance, and an explicit `dist_tag`. Supply the accepted version and its independently verified archive hash explicitly; prereleases use the alpha distribution tag. Prereleases cannot use `latest`.

The workflow checks the release asset identity, hash, package name/version/repository, and every packaged byte against the version tag's source. It enumerates the tagged package without lifecycle scripts, then publishes the accepted tarball without rebuilding it. A repeat run reads the exact registry version and archive integrity first: identical bytes with the requested tag already set skip publication; different bytes or a different tag stop for inspection. It never repairs distribution tags automatically. Read-back checks registry integrity, tags and provenance metadata, including that a non-`latest` publication preserved `latest`. The provenance URL is included in the result for separate attestation inspection and signature verification.

Provenance records this publishing workflow and its commit. The tag/source comparison binds the previously accepted artifact to its released source; it does not claim the original local build ran in CI. Live OAuth, paid model access and billing acceptance remain separate from package publication.

The server-side OAuth contract is documented in the [LMM API repository](https://github.com/TokenNotIncluded/lmm-api/blob/main/apps/api-go/service/oauth_contract.md).

## Native Pi file tools

The LMM extension reminds the selected LMM model to use Pi's active `write` and `edit` tools and their current schemas. `apply_patch` is a tool name in some other hosts; it is not automatically an executable in Pi's `bash` environment. If a file write fails, the model should recover and verify the file before opening a preview. This instruction reduces host confusion but cannot guarantee a model follows it. No shell executable is installed and disabled file tools remain disabled.

On Pi hosts exposing effective shell settings, for LMM models using Pi's local built-in `bash`, a `tool_call` guard also checks direct `apply_patch` commands before execution. If the command is unavailable in that shell, the call is blocked with guidance to use the active native file tools. An existing command is allowed. A standalone `xdg-open` with a literal missing local file is also blocked until the file exists. These are narrow checks, not a general shell parser: custom/remote bash tools, shell prefixes that can change filesystem visibility, and compound preview commands retain prompt guidance only.


## Host integration checks

Run `npm test`, `npm run typecheck` and `npm run test:pi`. The native Pi loading check verifies the model-provider commands. `PI_BIN` selects the installed CLI; current local checks use Pi 1.5.2. Tests use isolated settings and fixture credentials, with no paid model calls.

The `v0.1.0-alpha.7` source passed [CI run 44739484486](https://github.com/TokenNotIncluded/pi-lmm-provider/actions/runs/44739484486) on 2026-11-20. Pi 1.0.4, 1.5.2 and the then-current `latest`, 1.6.0, each passed 175 tests with zero failures or skips: the original 167 tests plus eight host-version and installer checks. All three also passed the original typecheck, package and native-host steps. This is source and host compatibility evidence; live Core OAuth, model calls, revocation and billing reconciliation still require production acceptance.

The supported matrix runs the original typecheck, unit, package and native-host checks on fixed Pi 1.0.4, fixed 1.5.2 and npm `latest`. Its dependency checks still require the selected internal package versions, one canonical instance for each internal package, a clean `npm ls` result and the declared `undici` override. The minimum-version change does not relax those checks.

A separate negative matrix installs the official 0.86.1, 0.87.1 and 0.99.2 hosts into disposable fixtures. It must observe the exact `LMM_PI_HOST_UNSUPPORTED` refusal through the real host loader and the selected real installer executable, with no API registration, network attempt or configuration change. A dependency-install error, import error, timeout or unrelated nonzero exit fails that check. All three refusal checks passed in the same CI run. They verify refusal only; these hosts remain unsupported and their historical positive-matrix failures remain unchanged.

Remote control is handled by the separate ssmcp project. This provider supplies LMM login, models, prices, balance display and local Pi tool guidance. Existing `lmm-remote.json` settings are ignored, and OAuth login no longer requests remote-control permission.
