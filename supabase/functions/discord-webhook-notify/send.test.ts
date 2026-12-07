// WP7: a deleted (10015) or revoked (50027) Discord webhook is terminal after
// ONE call, while a transient 5xx still retries and a 404 without the 10015
// code (e.g. a proxy page) is not mistaken for a dead webhook.
//
// Run: deno test supabase/functions/discord-webhook-notify/send.test.ts

import { assert, assertEquals, assertRejects, assertThrows } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import { sendToDiscord, WebhookDeadError } from "./send.ts";
import { checkDiscordNotificationReceipt, DiscordReceiptMissingError } from "../_shared/discord-message-receipt.ts";

// Same fixture shape as contractingDelivery.test.ts: no numeric webhook id, so
// check:metric-truth can never mistake it for a real credential.
const WEBHOOK = "https://discord.com/api/webhooks/fixture-not-a-real-webhook";
const noSleep = () => Promise.resolve();

function stub(responses: Array<() => Response>) {
  let calls = 0;
  const fetchImpl = ((_input: unknown, _init?: unknown) => {
    const next = responses[Math.min(calls, responses.length - 1)];
    calls += 1;
    return Promise.resolve(next());
  }) as typeof fetch;
  return { fetchImpl, calls: () => calls };
}

Deno.test("404 + code 10015 is terminal after exactly one call", async () => {
  const s = stub([() => new Response(JSON.stringify({ message: "Unknown Webhook", code: 10015 }), { status: 404 })]);
  const err = await assertRejects(
    () => sendToDiscord(WEBHOOK, { content: "x" }, { fetchImpl: s.fetchImpl, sleep: noSleep }),
    WebhookDeadError,
  );
  assertEquals(err.terminal, "webhook_dead");
  assertEquals(err.discordCode, 10015);
  assertEquals(s.calls(), 1);
});

Deno.test("401 + code 50027 is terminal after exactly one call", async () => {
  const s = stub([() => new Response(JSON.stringify({ message: "Invalid Webhook Token", code: 50027 }), { status: 401 })]);
  await assertRejects(
    () => sendToDiscord(WEBHOOK, { content: "x" }, { fetchImpl: s.fetchImpl, sleep: noSleep }),
    WebhookDeadError,
  );
  assertEquals(s.calls(), 1);
});

Deno.test("a 404 WITHOUT code 10015 is not called dead and still retries", async () => {
  const s = stub([() => new Response("<html>not found</html>", { status: 404 })]);
  const err = await assertRejects(
    () => sendToDiscord(WEBHOOK, { content: "x" }, { fetchImpl: s.fetchImpl, sleep: noSleep }),
    Error,
  );
  assert(!(err instanceof WebhookDeadError));
  assertEquals(s.calls(), 4);
});

Deno.test("accepted messages without a valid receipt require review after one request", async () => {
  for (const response of [
    () => new Response(null, { status: 204 }),
    () => new Response("not JSON"),
    () => Response.json({}),
    () => Response.json({ id: "invalid" }),
    () => Response.json({ id: 123456789 }),
  ]) {
    const s = stub([response]);
    await assertRejects(() => sendToDiscord(WEBHOOK, { content: "fixture" }, {
      fetchImpl: s.fetchImpl, sleep: noSleep,
    }), DiscordReceiptMissingError);
    assertEquals(s.calls(), 1);
  }
});

Deno.test("dispatcher recognizes missing receipts from either deployed sender version", () => {
  assertThrows(() => checkDiscordNotificationReceipt({ ok: false, terminal: "receipt_missing" }), DiscordReceiptMissingError);
  assertThrows(() => checkDiscordNotificationReceipt({ ok: true, provider_message_id: null }), DiscordReceiptMissingError);
  checkDiscordNotificationReceipt({ ok: true, provider_message_id: "123456789012345678" });
  checkDiscordNotificationReceipt({ ok: true, suppressed: true, reason: "rate_limited" });
  checkDiscordNotificationReceipt({ ok: false, error: "unavailable" });
});

Deno.test("a transient 500 then success returns the message id", async () => {
  const s = stub([
    () => new Response("upstream", { status: 500 }),
    () => new Response(JSON.stringify({ id: "123456789012345678" }), { status: 200 }),
  ]);
  const r = await sendToDiscord(WEBHOOK, { content: "x" }, { fetchImpl: s.fetchImpl, sleep: noSleep });
  assertEquals(r.messageId, "123456789012345678");
  assertEquals(s.calls(), 2);
});

Deno.test("poster delivery attaches the PNG and suppresses all mentions", async () => {
  const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
  const fetchImpl: typeof fetch = (_url, request) => {
    assert(request?.body instanceof FormData);
    assertEquals(JSON.parse(String(request.body.get("payload_json"))), {
      content: "Verified production",
      allowed_mentions: { parse: [] },
      attachments: [{ id: 0, filename: "poster.png" }],
    });
    const image = request.body.get("files[0]");
    assert(image instanceof File);
    assertEquals(image.name, "poster.png");
    return Promise.resolve(new Response('{"id":"123456789012345678"}'));
  };
  const ack = await sendToDiscord(WEBHOOK, { content: "Verified production", allowed_mentions: { parse: [] } }, {
    fetchImpl, attachments: [{ name: "poster.png", blob }],
  });
  assertEquals(ack.messageId, "123456789012345678");
});

Deno.test("poster upload does not resend after a Discord server error", async () => {
  const s = stub([() => new Response("unknown", { status: 503 })]);
  await assertRejects(() => sendToDiscord(WEBHOOK, { content: "x" }, {
    fetchImpl: s.fetchImpl, sleep: noSleep, attachments: [{ name: "poster.png", blob: new Blob([]) }],
  }));
  assertEquals(s.calls(), 1);
});

Deno.test("a correction patches the receipted message and checks the returned content", async () => {
  const id = "123456789012345678";
  const fetchImpl: typeof fetch = (url, request) => {
    assertEquals(String(url), WEBHOOK + "/messages/" + id);
    assertEquals(request?.method, "PATCH");
    return Promise.resolve(new Response(JSON.stringify({ id, content:"Team deals: 2", attachments:[] })));
  };
  assertEquals((await sendToDiscord(WEBHOOK,{content:"Team deals: 2"},{editMessageId:id,fetchImpl})).messageId,id);
  await assertRejects(() => sendToDiscord(WEBHOOK,{content:"Different"},{editMessageId:id,fetchImpl}));
});
