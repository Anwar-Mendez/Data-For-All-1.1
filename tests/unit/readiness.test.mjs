import test from "node:test";
import assert from "node:assert/strict";

async function loadFetchReadiness() {
  const helpers = await import("../integration/helpers.mjs");
  assert.equal(typeof helpers.fetchReadiness, "function");
  return helpers.fetchReadiness;
}

test("readiness aborta mientras el body siga pendiente al vencer el deadline", async () => {
  const fetchReadiness = await loadFetchReadiness();
  let signal;
  const started = Date.now();

  await assert.rejects(
    fetchReadiness("http://local", Date.now() + 40, async (url, options) => {
      assert.equal(url, "http://local/signup");
      signal = options.signal;
      assert.ok(signal);
      return {
        ok: true,
        text: () => new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
      };
    }),
    (error) => {
      assert.equal(error.name, "AbortError");
      return true;
    },
  );

  assert.equal(signal.aborted, true);
  assert.ok(Date.now() - started < 1_000);
});

test("readiness limpia el timer cuando el body termina antes del deadline", async () => {
  const fetchReadiness = await loadFetchReadiness();
  let signal;

  const response = await fetchReadiness("http://local", Date.now() + 100, async (url, options) => {
    assert.equal(url, "http://local/signup");
    signal = options.signal;
    return { ok: true, text: async () => "ok" };
  });

  assert.equal(response.ok, true);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(signal.aborted, false);
});

test("readiness rechaza una respuesta que termina después del deadline", async () => {
  const fetchReadiness = await loadFetchReadiness();

  await assert.rejects(
    fetchReadiness("http://local", Date.now() + 20, async () => {
      // Simula una implementación cuya respuesta gana la carrera al abort.
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { ok: true, text: async () => "late" };
    }),
    /deadline/,
  );
});
