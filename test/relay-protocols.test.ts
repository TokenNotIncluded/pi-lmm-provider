import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { AssistantMessageEvent, ProviderAuthInteraction } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { LmmIntegration } from "../src/provider.ts";
import { LmmHttp } from "../src/http.ts";
import { LmmOAuth } from "../src/oauth.ts";
import { INITIAL_SCOPES } from "../src/protocol.ts";

const issuer = "https://api.lmm.best";
const group = "ZGVmYXVsdA";
const scope = `catalog:read balance:read usage:read models:invoke group:${group}`;
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const sse = (events: { type: string; [key: string]: unknown }[]) =>
  new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
const usage = {
  input_tokens: 3,
  output_tokens: 1,
  total_tokens: 4,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens_details: { reasoning_tokens: 0 },
};
const message = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text: "hello", annotations: [] }],
};

for (const [protocol, failure] of [
  ["openai-responses", undefined], ["anthropic-messages", undefined],
  ["openai-responses", "upstream_truncated"], ["openai-responses", "settlement_pending"],
  ["openai-responses", "other"],
] as const) {
  test(
    `native ${protocol} ${failure ?? "success"} consumes SSE with OAuth headers and refreshes balance`,
    { timeout: 15000 },
    async () => {
      const modelName = protocol === "openai-responses" ? "gpt-4o" : "claude-haiku-4-5-20251001";
      const id = `lmm:${group}:${Buffer.from(modelName).toString("base64url")}`;
      let balanceReads = 0;
      let finish!: () => void;
      const balanceRefreshed = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let sent = false;
      let modelAttempts = 0;
      const requestFetch: typeof fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.endsWith("/catalog"))
          return json({
            schema_version: 1,
            resource: `${issuer}/api/oauth2`,
            updated_at: 1789240000,
            groups: [{ id: group, name: "default", scope: `group:${group}`, multiplier: 1 }],
            models: [
              {
                id,
                group_id: group,
                group: "default",
                upstream_model: modelName,
                name: modelName,
                apis: [protocol],
                pricing: {
                  currency: "USD",
                  unit: "million_tokens",
                  price_basis: "configured_base_rates",
                  group_multiplier: 1,
                  input: 1,
                  output: 2,
                  cache_read: 0.25,
                  cache_write: 1.25,
                  request: null,
                  final_cost_depends_on_usage: true,
                  updated_at: 1789240000,
                },
                native_cost: { input: 1, output: 2, cacheRead: 0.25, cacheWrite: 1.25 },
              },
            ],
          });
        if (url.endsWith("/balance")) {
          if (++balanceReads === 2) finish();
          return json({
            schema_version: 1,
            currency: "platform_credit",
            balance: 1,
            quota: 500000,
            quota_per_unit: 500000,
            updated_at: 1789240000,
            authorization_limit: null,
          });
        }
        assert.equal(
          url,
          issuer + (protocol === "openai-responses" ? "/v1/responses" : "/v1/messages"),
        );
        modelAttempts += 1;
        const headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        assert.equal(headers.get("authorization"), "Bearer lmm_at_protocol_fixture");
        assert.equal(headers.get("x-lmm-group"), group);
        assert.equal(headers.get("x-api-key"), null);
        const body = JSON.parse(
          String(init?.body ?? (input instanceof Request ? await input.clone().text() : "")),
        );
        assert.equal(body.model, modelName);
        assert.equal(body.stream, true);
        sent = true;
        if (protocol === "openai-responses")
          return sse([
            {
              type: "response.created",
              response: { id: "resp_1", status: "in_progress", output: [] },
            },
            {
              type: "response.output_item.added",
              output_index: 0,
              item: { ...message, status: "in_progress", content: [] },
            },
            {
              type: "response.content_part.added",
              output_index: 0,
              content_index: 0,
              item_id: "msg_1",
              part: { type: "output_text", text: "", annotations: [] },
            },
            {
              type: "response.output_text.delta",
              output_index: 0,
              content_index: 0,
              item_id: "msg_1",
              delta: "hello",
            },
            { type: "response.output_item.done", output_index: 0, item: message },
            failure ? { type: "error", code: failure, message: "upstream_truncated lmm_at_DO_NOT_PRINT" } : {
              type: "response.completed",
              response: {
                id: "resp_1",
                status: "completed",
                model: modelName,
                output: [message],
                usage,
              },
            },
          ]);
        return sse([
          {
            type: "message_start",
            message: {
              id: "msg_1",
              type: "message",
              role: "assistant",
              model: modelName,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 3, output_tokens: 0 },
            },
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hello" } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 1 },
          },
          { type: "message_stop" },
        ]);
      };
      const integration = new LmmIntegration({ fetch: requestFetch });
      try {
        const auth = await integration.provider.auth.oauth!.toAuth({
          type: "oauth",
          access: "lmm_at_protocol_fixture",
          refresh: "fixture_refresh",
          expires: Date.now() + 60000,
          lmm_issuer: issuer,
          lmm_resource: `${issuer}/api/oauth2`,
          lmm_session: "protocol-session",
          scope,
        });
        const selected = integration.provider.getModels().find((m) => m.id === `default / ${modelName}`);
        assert.ok(selected, "known vendor model must be admitted without a capability override");
        const events: AssistantMessageEvent[] = [];
        for await (const e of integration.provider.streamSimple!(
          selected,
          normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: Date.now() }] }),
          { headers: auth.headers, maxTokens: 32 },
        ))
          events.push(e);
        if (failure) {
          const terminal = events.at(-1);
          assert.ok(terminal?.type === "error");
          const error = terminal.error;
          assert.equal(error.stopReason, "error");
          assert.equal(error.content.find((c) => c.type === "text")?.text, "hello");
          assert.equal(events.filter((e) => e.type === "error").length, 1);
          assert.equal(modelAttempts, 1);
          assert.doesNotMatch(error.errorMessage!, /DO_NOT_PRINT/);
          if (failure === "upstream_truncated") assert.match(error.errorMessage!, /upstream closed the response before completion/i);
          else if (failure === "settlement_pending") assert.match(error.errorMessage!, /charge is being reconciled/i);
          else assert.match(error.errorMessage!, /LMM model request failed at the gateway.*incomplete/);
          await balanceRefreshed;
          return;
        }
        const done = events.find((e) => e.type === "done");
        assert.ok(done?.type === "done", JSON.stringify(events));
        assert.equal(done.message.stopReason, "stop");
        assert.equal(done.message.model, `default / ${modelName}`);
        assert.equal(integration.modelForLegacyId(id)?.id, selected.id);
        assert.deepEqual(
          done.message.content.filter((c) => c.type === "text").map((c) => c.text),
          ["hello"],
        );
        assert.ok(events.some((e) => e.type === "text_delta"));
        assert.equal(sent, true);
        assert.equal(modelAttempts, 1, "a billable model request must never be replayed automatically");
        await balanceRefreshed;
      } finally {
        integration.dispose();
      }
    },
  );
}

test("metadata-only models keep identical upstream IDs isolated across authorized groups", { timeout: 15000 }, async () => {
  const modelName = "gpt-5.6";
  const groups = ["default", "second"].map((name) => ({
    name, id: Buffer.from(name).toString("base64url"),
  }));
  const routes: string[] = [];
  const requestFetch: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/catalog")) return json({
      schema_version: 1, resource: `${issuer}/api/oauth2`, updated_at: 1789240000,
      groups: groups.map(({ name, id }) => ({ name, id, scope: `group:${id}`, multiplier: 1 })),
      models: groups.map(({ name, id }) => ({
        id: `lmm:${id}:${Buffer.from(modelName).toString("base64url")}`,
        group_id: id, group: name, upstream_model: modelName, name: modelName,
        apis: ["openai-responses"],
        pricing: { currency: "USD", unit: "million_tokens", price_basis: "configured_base_rates",
          group_multiplier: 1, input: 1, output: 2, cache_read: 0.25,
          cache_write: 1.25, request: null, final_cost_depends_on_usage: true, updated_at: 1789240000 },
        native_cost: { input: 1, output: 2, cacheRead: 0.25, cacheWrite: 1.25 },
      })),
    });
    if (url.endsWith("/balance")) return json({ schema_version: 1, currency: "platform_credit",
      balance: 1, quota: 500000, quota_per_unit: 500000, updated_at: 1789240000, authorization_limit: null });
    assert.equal(url, `${issuer}/v1/responses`);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    assert.equal(headers.get("authorization"), "Bearer lmm_at_two_groups_fixture");
    const selectedGroup = headers.get("x-lmm-group");
    const route = groups.find(({ id }) => id === selectedGroup);
    assert.ok(route, "transport must select exactly one authorized group");
    routes.push(route.name);
    const body = JSON.parse(String(init?.body ?? (input instanceof Request ? await input.clone().text() : "")));
    assert.equal(body.model, modelName, "group must not be encoded in the upstream model ID");
    assert.equal(body.stream, true);
    const item = { ...message, content: [{ type: "output_text", text: route.name, annotations: [] }] };
    return sse([
      { type: "response.created", response: { id: "resp_groups", status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
      { type: "response.content_part.added", output_index: 0, content_index: 0, item_id: "msg_1", part: { type: "output_text", text: "", annotations: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: "msg_1", delta: route.name },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { id: "resp_groups", status: "completed", model: modelName, output: [item], usage } },
    ]);
  };
  const integration = new LmmIntegration({ fetch: requestFetch });
  try {
    const auth = await integration.provider.auth.oauth!.toAuth({
      type: "oauth", access: "lmm_at_two_groups_fixture", refresh: "fixture_refresh", expires: Date.now() + 60000,
      lmm_issuer: issuer, lmm_resource: `${issuer}/api/oauth2`, lmm_session: "two-groups-session",
      scope: `catalog:read balance:read usage:read models:invoke ${groups.map(({ id }) => `group:${id}`).join(" ")}`,
    });
    const models = integration.provider.getModels();
    assert.deepEqual(models.map(({ id }) => id).sort(), groups.map(({ name }) => `${name} / ${modelName}`).sort());
    for (const { name, id } of groups) {
      const selected = models.find((model) => model.id === `${name} / ${modelName}`)!;
      assert.equal(integration.modelForLegacyId(`lmm:${id}:${Buffer.from(modelName).toString("base64url")}`)?.id, selected.id);
      const events: AssistantMessageEvent[] = [];
      for await (const event of integration.provider.streamSimple!(selected,
        normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: Date.now() }] }),
        { headers: { ...auth.headers, "X-LMM-Group": groups.find((group) => group.id !== id)!.id }, maxTokens: 32 })) events.push(event);
      const done = events.find((event) => event.type === "done");
      assert.ok(done?.type === "done", JSON.stringify(events));
      assert.equal(done.message.model, selected.id);
      assert.deepEqual(done.message.content.filter((content) => content.type === "text").map((content) => content.text), [name]);
    }
    assert.deepEqual(routes, ["default", "second"], "stale caller group headers must not cross-route either model");
  } finally {
    integration.dispose();
  }
});

test("OpenAI-compatible gateway models forward the selected reasoning level", { timeout: 15000 }, async () => {
  const modelName = "gpt-6-astra";
  const id = `lmm:${group}:${Buffer.from(modelName).toString("base64url")}`;
  let requestBody: Record<string, unknown> | undefined;
  const requestFetch: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/catalog")) {
      return json({
        schema_version: 1,
        resource: `${issuer}/api/oauth2`,
        updated_at: 1789240000,
        groups: [{ id: group, name: "default", scope: `group:${group}`, multiplier: 1 }],
        models: [{
          id,
          group_id: group,
          group: "default",
          upstream_model: modelName,
          name: modelName,
          apis: ["openai-completions"],
          pricing: {
            currency: "USD",
            unit: "million_tokens",
            price_basis: "configured_base_rates",
            group_multiplier: 1,
            input: 1,
            output: 2,
            cache_read: 0.25,
            cache_write: 1.25,
            request: null,
            final_cost_depends_on_usage: true,
            updated_at: 1789240000,
          },
          native_cost: { input: 1, output: 2, cacheRead: 0.25, cacheWrite: 1.25 },
        }],
      });
    }
    if (url.endsWith("/balance")) {
      return json({
        schema_version: 1,
        currency: "platform_credit",
        balance: 1,
        quota: 500000,
        quota_per_unit: 500000,
        updated_at: 1789240000,
        authorization_limit: null,
      });
    }
    assert.equal(url, `${issuer}/v1/chat/completions`);
    const rawBody = input instanceof Request ? await input.text() : String(init?.body);
    const body = JSON.parse(rawBody) as Record<string, unknown>;
    requestBody = body;
    assert.equal(body.model, modelName);
    assert.equal(body.reasoning_effort, "high");
    return new Response(
      [
        { id: "chat_1", choices: [{ delta: { role: "assistant", content: "ok" }, index: 0, finish_reason: null }] },
        { id: "chat_1", choices: [{ delta: {}, index: 0, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
      ].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  const integration = new LmmIntegration({ fetch: requestFetch });
  try {
    const auth = await integration.provider.auth.oauth!.toAuth({
      type: "oauth",
      access: "lmm_at_gateway_fixture",
      refresh: "fixture_refresh",
      expires: Date.now() + 60000,
      lmm_issuer: issuer,
      lmm_resource: `${issuer}/api/oauth2`,
      lmm_session: "gateway-session",
      scope,
    });
    const selected = integration.provider.getModels().find((m) => m.id === `default / ${modelName}`);
    assert.ok(selected);
    const events: AssistantMessageEvent[] = [];
    for await (const event of integration.provider.streamSimple!(
      selected,
      normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: Date.now() }] }),
      { headers: auth.headers, reasoning: "high" },
    )) events.push(event);
    const done = events.find((event) => event.type === "done");
    assert.ok(done?.type === "done", JSON.stringify(events));
    assert.equal(done.message.stopReason, "stop");
    assert.ok(requestBody);
    const sentBody = requestBody;
    assert.equal(sentBody.reasoning_effort, "high");
  } finally {
    integration.dispose();
  }
});

test(
  "OAuth login completes a real loopback callback and verifies PKCE exchange",
  { timeout: 15000 },
  async () => {
    let authorization: URL | undefined;
    let receipt: Promise<{ status: number; text: string }> | undefined;
    let callbackUrl = "";
    const requestFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/oauth-authorization-server"))
        return json({
          issuer,
          authorization_endpoint: `${issuer}/api/oauth2/authorize`,
          token_endpoint: `${issuer}/api/oauth2/token`,
          revocation_endpoint: `${issuer}/api/oauth2/revoke`,
          code_challenge_methods_supported: ["S256"],
          response_types_supported: ["code"],
          authorization_response_iss_parameter_supported: true,
        });
      if (url.endsWith("/oauth-protected-resource/api/oauth2"))
        return json({ resource: `${issuer}/api/oauth2`, authorization_servers: [issuer] });
      assert.equal(url, `${issuer}/api/oauth2/token`);
      const body = new URLSearchParams(String(init?.body));
      assert.equal(body.get("client_id"), "lmm-pi");
      assert.equal(body.get("resource"), `${issuer}/api/oauth2`);
      assert.equal(body.get("code"), "fixture_code");
      assert.equal(body.get("redirect_uri"), authorization!.searchParams.get("redirect_uri"));
      assert.equal(
        createHash("sha256").update(body.get("code_verifier")!).digest("base64url"),
        authorization!.searchParams.get("code_challenge"),
      );
      return json({
        token_type: "Bearer",
        access_token: "lmm_at_login_fixture",
        refresh_token: "lmm_rt_fixture",
        expires_in: 3600,
        scope,
      });
    };
    const oauth = new LmmOAuth(new LmmHttp({ fetch: requestFetch }));
    const interaction: ProviderAuthInteraction = {
      signal: new AbortController().signal,
      notify(event) {
        if (event.type !== "auth_url") return;
        authorization = new URL(event.url);
        const callback = new URL(authorization.searchParams.get("redirect_uri")!);
        callback.search = new URLSearchParams({
          code: "fixture_code",
          state: authorization.searchParams.get("state")!,
          iss: issuer,
        }).toString();
        callbackUrl = callback.href;
        receipt = fetch(callbackUrl)
          .then(async (r) => ({ status: r.status, text: await r.text() }))
          .catch((error) => ({ status: 0, text: String(error) }));
      },
      prompt: async () => {
        throw new Error("unexpected prompt");
      },
    };
    const credentials = await oauth.login(interaction);
    assert.equal(credentials.access, "lmm_at_login_fixture");
    assert.equal(authorization?.searchParams.get("scope"), INITIAL_SCOPES.join(" "));
    assert.ok(receipt);
    const response = await receipt;
    assert.equal(response.status, 200, response.text);
    assert.match(response.text, /Authorization received/);
    await assert.rejects(fetch(callbackUrl));
  },
);
