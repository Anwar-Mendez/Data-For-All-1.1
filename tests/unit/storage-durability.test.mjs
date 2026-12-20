import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

test("syncDirectory sincroniza antes de cerrar el directorio", async () => {
  const { syncDirectory } = await import("../../lib/storage-durability.ts");
  const events = [];

  await syncDirectory("/volumen", async (directory) => {
    events.push(`open:${directory}`);
    return {
      sync: async () => { events.push("sync"); },
      close: async () => { events.push("close"); },
    };
  });

  assert.deepEqual(events, ["open:/volumen", "sync", "close"]);
});

test("syncDirectory cierra y propaga un error de sincronización", async () => {
  const { syncDirectory } = await import("../../lib/storage-durability.ts");
  let closed = false;

  await assert.rejects(
    syncDirectory("/volumen", async () => ({
      sync: async () => { throw new Error("EIO"); },
      close: async () => { closed = true; },
    })),
    /EIO/,
  );
  assert.equal(closed, true);
});

test("syncDirectory funciona con un directorio real", async () => {
  const { syncDirectory } = await import("../../lib/storage-durability.ts");
  const directory = await mkdtemp(path.join(os.tmpdir(), "dfa-dir-sync-"));
  try {
    await syncDirectory(directory);
    await assert.rejects(syncDirectory(path.join(directory, "missing")), {
      code: "ENOENT",
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("syncPrivateFile restringe y sincroniza antes de cerrar", async () => {
  const { syncPrivateFile } = await import("../../lib/storage-durability.ts");
  const events = [];

  await syncPrivateFile("/volumen/registro.jsonl", async (file) => {
    events.push(`open:${file}`);
    return {
      chmod: async (mode) => { events.push(`chmod:${mode.toString(8)}`); },
      stat: async () => ({ mode: 0o100600 }),
      sync: async () => { events.push("sync"); },
      close: async () => { events.push("close"); },
    };
  });

  assert.deepEqual(events, [
    "open:/volumen/registro.jsonl",
    "chmod:600",
    "sync",
    "close",
  ]);
});

test("enforcePrivateFile no consulta ni acepta el archivo si chmod falla", async () => {
  const { enforcePrivateFile } = await import("../../lib/storage-durability.ts");
  let statCalled = false;

  await assert.rejects(
    enforcePrivateFile({
      chmod: async () => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); },
      stat: async () => {
        statCalled = true;
        return { mode: 0o100600 };
      },
    }),
    /EPERM/,
  );
  assert.equal(statCalled, false);
});

test("enforcePrivateFile verifica el modo resultante", { skip: process.platform === "win32" }, async () => {
  const { enforcePrivateFile } = await import("../../lib/storage-durability.ts");
  const handle = {
    chmod: async (mode) => { assert.equal(mode, 0o600); },
    stat: async () => ({ mode: 0o100666 }),
  };

  await assert.rejects(enforcePrivateFile(handle), /0600/);
  handle.stat = async () => ({ mode: 0o100600 });
  await enforcePrivateFile(handle);
});
