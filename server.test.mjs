import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { performance } from "node:perf_hooks";

let child;
let base;
const manual = { status: "manual_review", topic: null, draft: null };

before(async () => {
  // Reserve an ephemeral loopback port instead of relying on port 3000 being free.
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`Server exited: ${child.exitCode}`);
    try {
      const response = await fetch(base);
      await response.text();
      if (response.ok) return;
    } catch { /* server is starting */ }
    await delay(20);
  }
  throw new Error("Server did not start");
});

after(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
});

async function postRaw(body) {
  const response = await fetch(`${base}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  return { status: response.status, body: await response.json() };
}
const post = text => postRaw(JSON.stringify({ text }));

for (const [name, raw] of [
  ["empty", '{"text":""}'], ["whitespace", '{"text":"  \\n\\t"}'],
  ["missing", '{}'], ["number", '{"text":42}'], ["null", '{"text":null}'],
  ["object", '{"text":{}}'], ["array", '{"text":[]}'], ["null root", 'null'],
  ["malformed JSON", '{'], ["empty body", ''],
]) {
  test(`rejects invalid input: ${name}`, async () => {
    assert.deepEqual(await postRaw(raw), { status: 400, body: { status: "invalid_input" } });
  });
}

for (const [text, topic] of [["Когда доставка?", "delivery"], ["Какая стоимость?", "pricing"], ["Здравствуйте", "other"]]) {
  test(`returns a ready result: ${topic}`, async () => {
    assert.deepEqual(await post(text), {
      status: 200, body: { status: "ready", topic, draft: "Спасибо за обращение. Уточним детали заявки." },
    });
  });
}

for (const marker of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test(`falls back to manual review: ${marker}`, async () => {
    assert.deepEqual(await post(marker), { status: 200, body: manual });
  });
}

test("timeout returns manual review without waiting for the full 1200 ms delay", async () => {
  const start = performance.now();
  assert.deepEqual(await post("[timeout]"), { status: 200, body: manual });
  const elapsed = performance.now() - start;
  // The server deadline is 300 ms; allow overhead on a busy CI runner.
  assert.ok(elapsed < 700, `Request took ${Math.round(elapsed)} ms`);
  assert.equal((await post("Доставка")).body.status, "ready");
});
