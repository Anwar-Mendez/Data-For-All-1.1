import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { resetDirectory, startDevServer } from "./helpers.mjs";

const MAX_TOTAL = 50 * 1024 * 1024;
const MAX_STORE = 5 * 1024 * 1024;

describe("integración HTTP de solicitudes y gateway", { concurrency: 1 }, () => {
  let server;
  let upstream;
  let dataDir;
  let baseUrl;
  let ipCounter = 0;
  let receivedDummyAuth = false;

  const stopUpstream = async () => {
    if (!upstream?.listening) return;
    const closed = once(upstream, "close");
    upstream.close();
    await closed;
  };

  before(async () => {
    upstream = http.createServer((req, res) => {
      receivedDummyAuth = req.headers.authorization === "Bearer ci-token";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        h25_res_sanc: [{ denuncia_id: 42, resultado_fallo: "Root" }],
        datosTablas: {
          h25_denuncias_bas: [
            { folio_id: 42, fecha_emision: "2025-01-01", estado_denuncia: "En curso" },
            { folio_id: "invalid", fecha_emision: null, estado_denuncia: "En curso" },
          ],
          h25_res_sanc: [{ denuncia_id: 42, resultado_fallo: "Nested" }],
        },
      }));
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const address = upstream.address();
    const endpoint = `http://127.0.0.1:${address.port}`;

    try {
      server = await startDevServer({ DFA_API_ENDPOINT: endpoint });
      dataDir = server.dataDir;
      baseUrl = server.baseUrl;
    } catch (error) {
      await stopUpstream();
      throw error;
    }
  });

  after(async () => {
    if (server) await server.stop();
    await stopUpstream();
  });

  const nextIp = () => `10.20.0.${++ipCounter}`;
  const active = () => path.join(dataDir, "solicitudes-acceso.jsonl");
  const reset = () => resetDirectory(dataDir);
  const files = () => fs.readdirSync(dataDir).filter(
    (name) => name.startsWith("solicitudes-acceso") && name.endsWith(".jsonl"),
  );
  const lines = () => files().flatMap((name) =>
    fs.readFileSync(path.join(dataDir, name), "utf8").split("\n").filter(Boolean),
  );
  const total = () => files().reduce(
    (sum, name) => sum + fs.statSync(path.join(dataDir, name)).size,
    0,
  );

  async function post(payload, key, ip = nextIp()) {
    const response = await fetch(`${baseUrl}/api/solicitudes-acceso`, {
      method: "POST",
      headers: {
        Origin: baseUrl,
        "Content-Type": "application/json",
        "X-Forwarded-For": ip,
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      body: JSON.stringify(payload),
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  }

  function makeArchive(name, size) {
    assert.ok(size >= 0, `tamaño inválido: ${size}`);
    const file = path.join(dataDir, name);
    const fd = fs.openSync(file, "w");
    try {
      fs.ftruncateSync(fd, size);
      const newline = Buffer.from("\n");
      for (let offset = 0; offset < size; offset += 65_536) {
        fs.writeSync(fd, newline, 0, 1, offset);
      }
    } finally {
      fs.closeSync(fd);
    }
    return file;
  }

  it("reintento secuencial y UUID en mayúsculas recuperan el mismo folio", async () => {
    await reset();
    const ip = nextIp();
    const key = crypto.randomUUID();
    const payload = { name: "Retry", email: "retry@example.com", message: "same" };
    const before = lines().length;
    const first = await post(payload, key, ip);
    const second = await post(payload, key.toUpperCase(), ip);
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.equal(second.body.requestId, first.body.requestId);
    assert.equal(lines().length - before, 1);
  });

  it("la misma clave con otros datos responde 409 sin escribir", async () => {
    await reset();
    const ip = nextIp();
    const key = crypto.randomUUID();
    const before = lines().length;
    const first = await post({ name: "Alpha", email: "a@example.com" }, key, ip);
    const second = await post({ name: "Beta", email: "b@example.com" }, key, ip);
    assert.equal(first.status, 201);
    assert.equal(second.status, 409);
    assert.equal(lines().length - before, 1);
  });

  it("dos reintentos concurrentes producen una sola línea", async () => {
    await reset();
    const ip = nextIp();
    const key = crypto.randomUUID();
    const payload = { name: "Concurrent", email: "concurrent@example.com" };
    const before = lines().length;
    const [first, second] = await Promise.all([
      post(payload, key, ip),
      post(payload, key, ip),
    ]);
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.equal(second.body.requestId, first.body.requestId);
    assert.equal(lines().length - before, 1);
  });

  it("recupera el folio aunque el registro original ya esté archivado", async () => {
    await reset();
    const ip = nextIp();
    const key = crypto.randomUUID();
    const payload = { name: "Archived", email: "archived@example.com" };
    const first = await post(payload, key, ip);
    fs.renameSync(active(), path.join(dataDir, "solicitudes-acceso-manual.jsonl"));
    const before = lines().length;
    const second = await post(payload, key, ip);
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.equal(second.body.requestId, first.body.requestId);
    assert.equal(lines().length - before, 0);
  });

  it("clientes sin clave conservan envíos independientes", async () => {
    await reset();
    const ip = nextIp();
    const before = lines().length;
    const first = await post({ name: "Legacy A", email: "a@example.com" }, null, ip);
    const second = await post({ name: "Legacy B", email: "b@example.com" }, null, ip);
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.notEqual(second.body.requestId, first.body.requestId);
    assert.equal(lines().length - before, 2);
  });

  it("rechaza UUID nil, no-v4 y variante inválida", async () => {
    await reset();
    const keys = [
      "00000000-0000-0000-0000-000000000000",
      "123e4567-e89b-12d3-a456-426614174000",
      "123e4567-e89b-42d3-0456-426614174000",
    ];
    for (const key of keys) {
      const result = await post({ name: "Bad Key", email: "key@example.com" }, key);
      assert.equal(result.status, 400, key);
    }
    assert.equal(fs.existsSync(active()), false);
  });

  it("cuota exacta, reparación y reintento con volumen lleno", async () => {
    await reset();
    const payload = { name: "Quota Edge", email: "edge@example.com", message: "x" };
    const measureIp = nextIp();
    const measureKey = crypto.randomUUID();
    const measure = await post(payload, measureKey, measureIp);
    assert.equal(measure.status, 201);
    const activeLines = fs.readFileSync(active(), "utf8").split("\n").filter(Boolean);
    const lineBytes = Buffer.byteLength(activeLines.at(-1)) + 1;

    const exactArchive = makeArchive(
      "solicitudes-acceso-exact.jsonl",
      MAX_TOTAL - lineBytes - total(),
    );
    const exact = await post(payload, crypto.randomUUID());
    assert.equal(exact.status, 201);
    assert.equal(total(), MAX_TOTAL);

    const retryFull = await post(payload, measureKey, measureIp);
    assert.equal(retryFull.status, 201);
    assert.equal(retryFull.body.requestId, measure.body.requestId);
    assert.equal(total(), MAX_TOTAL);
    const beyond = await post({ name: "Beyond", email: "beyond@example.com" }, crypto.randomUUID());
    assert.equal(beyond.status, 503);
    assert.equal(total(), MAX_TOTAL);

    fs.unlinkSync(exactArchive);
    fs.appendFileSync(active(), "X");
    const repairArchive = makeArchive(
      "solicitudes-acceso-repair.jsonl",
      MAX_TOTAL - lineBytes - total(),
    );
    const repairIp = nextIp();
    const repairKey = crypto.randomUUID();
    const beforeRepair = total();
    const overflow = await post(payload, repairKey, repairIp);
    assert.equal(overflow.status, 503);
    assert.equal(total(), beforeRepair);
    assert.equal(fs.readFileSync(active()).at(-1), 88);

    fs.truncateSync(repairArchive, fs.statSync(repairArchive).size - 1);
    const repairExact = await post(payload, repairKey, repairIp);
    assert.equal(repairExact.status, 201);
    assert.equal(total(), MAX_TOTAL);
  });

  it("un error de stat no se convierte en cuota cero", { skip: process.platform === "win32" }, async () => {
    await reset();
    fs.symlinkSync(
      "solicitudes-acceso-loop.jsonl",
      path.join(dataDir, "solicitudes-acceso-loop.jsonl"),
    );
    const result = await post({ name: "Loop", email: "loop@example.com" }, null);
    assert.equal(result.status, 500);
    assert.equal(fs.existsSync(active()), false);
  });

  it("un activo de exactamente 5 MiB rota y ambos archivos quedan en 0600", async () => {
    await reset();
    const fd = fs.openSync(active(), "w");
    try {
      fs.ftruncateSync(fd, MAX_STORE);
      fs.writeSync(fd, Buffer.from("\n"), 0, 1, MAX_STORE - 1);
    } finally {
      fs.closeSync(fd);
    }
    if (process.platform !== "win32") fs.chmodSync(active(), 0o666);

    const result = await post({ name: "Rotate", email: "rotate@example.com" }, null);
    assert.equal(result.status, 201);
    assert.equal(files().length, 2);
    assert.ok(fs.statSync(active()).size < MAX_STORE);
    if (process.platform !== "win32") {
      for (const name of files()) {
        assert.equal(fs.statSync(path.join(dataDir, name)).mode & 0o777, 0o600, name);
      }
    }
  });

  it("cuerpo grande y esquema inválido no consumen admisiones", async () => {
    await reset();
    const ip = nextIp();
    const oversized = await post({
      name: "Body",
      email: "body@example.com",
      message: "x".repeat(20_000),
    }, crypto.randomUUID(), ip);
    assert.equal(oversized.status, 413);

    for (let index = 0; index < 5; index += 1) {
      const invalid = await post({ name: "x", email: "invalid" }, null, ip);
      assert.equal(invalid.status, 400);
    }
    for (let index = 0; index < 3; index += 1) {
      const valid = await post({
        name: `Valid ${index}`,
        email: `valid${index}@example.com`,
      }, crypto.randomUUID(), ip);
      assert.equal(valid.status, 201);
    }
    const fourth = await post({
      name: "Valid 4",
      email: "valid4@example.com",
    }, crypto.randomUUID(), ip);
    assert.equal(fourth.status, 429);
    assert.equal(lines().length, 3);
  });

  it("gateway expone el candidate seguro sin cambiar root", async () => {
    const response = await fetch(`${baseUrl}/api/denuncias`, { cache: "no-store" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.isMock, false);
    assert.equal(receivedDummyAuth, true, "el stub no recibió las credenciales de prueba");
    assert.equal(body.h25_denuncias_bas?.length, 1);
    assert.equal(body.h25_denuncias_bas[0].folio_id, 42);
    assert.equal(body.upstream.invalidRows?.h25_denuncias_bas, 1);
    assert.equal(body.upstream.codes.includes("PARTIAL_ROWS"), true);
    assert.equal(body.upstream.codes.includes("PARTIAL_TABLES"), false);
    assert.equal(body.h25_res_sanc[0].resultado_fallo, "Root");
    assert.equal(body.sameEnvelopeTables.h25_res_sanc[0].resultado_fallo, "Nested");
    assert.equal(body.upstream.mixedEnvelopeTables.includes("h25_res_sanc"), true);
  });
});
