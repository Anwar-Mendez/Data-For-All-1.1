import test from "node:test";
import assert from "node:assert/strict";

import { BodyTooLargeError, readJsonBody } from "../../lib/request-body.ts";
import { lookupSession } from "../../lib/session-client.ts";
import { createIdempotencyKey } from "../../lib/idempotency-key.ts";
import { writeAll } from "../../lib/write-all.ts";
import { rateLimitIdentity } from "../../lib/rate-limit.ts";

const encoder = new TextEncoder();

test("readJsonBody limita bytes reales, chunked y Content-Length", async () => {
  const text = JSON.stringify({ value: "é" });
  const bytes = encoder.encode(text);
  const exact = new Request("http://local", { method: "POST", body: text });
  assert.deepEqual(await readJsonBody(exact, bytes.byteLength), { value: "é" });

  const stream = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  const split = new Request("http://local", {
    method: "POST",
    body: stream,
    duplex: "half",
  });
  assert.deepEqual(await readJsonBody(split, bytes.byteLength), { value: "é" });

  await assert.rejects(
    readJsonBody(new Request("http://local", { method: "POST", body: text }), bytes.byteLength - 1),
    BodyTooLargeError,
  );

  const chunked = new Request("http://local", {
    method: "POST",
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('{"x":"'));
        controller.enqueue(encoder.encode("x".repeat(100)));
        controller.close();
      },
    }),
    duplex: "half",
  });
  await assert.rejects(readJsonBody(chunked, 20), BodyTooLargeError);

  const declared = new Request("http://local", {
    method: "POST",
    headers: { "Content-Length": "1000" },
    body: "{}",
  });
  await assert.rejects(readJsonBody(declared, 20), BodyTooLargeError);
  await assert.rejects(
    readJsonBody(new Request("http://local", { method: "POST" }), 20),
    SyntaxError,
  );
});

test("lookupSession distingue anónimo de error de consulta", async () => {
  const response = (body, ok = true) => ({ ok, json: async () => body });
  assert.equal(await lookupSession(async () => response({ authenticated: true })), true);
  assert.equal(await lookupSession(async () => response({ authenticated: false })), false);
  await assert.rejects(lookupSession(async () => response({}, false)));
  await assert.rejects(
    lookupSession(async () => ({
      ok: true,
      json: async () => { throw new SyntaxError("bad json"); },
    })),
  );
  await assert.rejects(lookupSession(async () => response({ authenticated: "yes" })));
});

test("createIdempotencyKey genera UUID v4 sin random inseguro", () => {
  const fixed = "123e4567-e89b-42d3-a456-426614174000";
  assert.equal(createIdempotencyKey({ randomUUID: () => fixed }), fixed);

  const fallback = createIdempotencyKey({
    getRandomValues: (bytes) => {
      bytes.forEach((_, index) => { bytes[index] = index; });
      return bytes;
    },
  });
  assert.equal(fallback, "00010203-0405-4607-8809-0a0b0c0d0e0f");
  assert.throws(() => createIdempotencyKey(null), /secure random/);
});

test("writeAll acepta escrituras completas y rechaza las cortas", async () => {
  let written = 0;
  await writeAll({
    write: async (buffer) => {
      written = buffer.byteLength;
      return { bytesWritten: buffer.byteLength };
    },
  }, Buffer.from("abc"), "prueba");
  assert.equal(written, 3);

  await assert.rejects(
    writeAll({ write: async () => ({ bytesWritten: 1 }) }, Buffer.from("abc"), "prueba"),
    /incompleta: 1 de 3 bytes/,
  );
});

test("rateLimitIdentity no confía en X-Real-IP ni cabeceras sin flag", (t) => {
  const previous = process.env.TRUST_PROXY_HEADERS;
  t.after(() => {
    if (previous === undefined) delete process.env.TRUST_PROXY_HEADERS;
    else process.env.TRUST_PROXY_HEADERS = previous;
  });
  const request = (headers) => new Request("http://local", { headers });

  process.env.TRUST_PROXY_HEADERS = "1";
  assert.equal(rateLimitIdentity(request({ "X-Real-IP": "attacker" })), "shared");
  assert.equal(
    rateLimitIdentity(request({ "X-Forwarded-For": "client, proxy" })),
    "proxy",
  );

  process.env.TRUST_PROXY_HEADERS = "0";
  assert.equal(
    rateLimitIdentity(request({ "X-Forwarded-For": "client", "X-Real-IP": "attacker" })),
    "shared",
  );
});
