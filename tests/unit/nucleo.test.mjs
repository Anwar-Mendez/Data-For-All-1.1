import test from "node:test";
import assert from "node:assert/strict";

import { parseNucleoTablas } from "../../lib/nucleo-schema.ts";
import {
  getUpstreamCodes,
  isSameEnvelope,
  selectSameEnvelopeTable,
} from "../../lib/nucleo-provenance.ts";

const bas = (id) => ({
  folio_id: id,
  fecha_emision: "2025-01-01",
  razon_justificacion: "x",
  estado_denuncia: "En curso",
});
const resolucion = (resultado_fallo) => ({ denuncia_id: 42, resultado_fallo });

test("la invalidez se decide tras evaluar raíz y datosTablas", () => {
  const rootValid = parseNucleoTablas({
    h25_denuncias_bas: [bas(1)],
    datosTablas: { h25_denuncias_bas: { bad: true } },
  });
  assert.equal(rootValid.tablas.h25_denuncias_bas[0].folio_id, 1);
  assert.equal(rootValid.tablasInvalidas.includes("h25_denuncias_bas"), false);

  const nestedValid = parseNucleoTablas({
    h25_denuncias_bas: { bad: true },
    datosTablas: { h25_denuncias_bas: [bas(7)] },
  });
  assert.equal(nestedValid.tablas.h25_denuncias_bas[0].folio_id, 7);
  assert.equal(nestedValid.tablasInvalidas.length, 0);

  const bothInvalid = parseNucleoTablas({
    h25_denuncias_bas: {},
    datosTablas: { h25_denuncias_bas: {} },
    h25_sp: [],
  });
  assert.equal(bothInvalid.tablasInvalidas.includes("h25_denuncias_bas"), true);
  assert.equal(parseNucleoTablas({ h25_denuncias_bas: {} }), null);
});

test("una raíz vacía válida prevalece y el conflicto sigue visible", () => {
  const result = parseNucleoTablas({
    h25_denuncias_bas: [],
    datosTablas: { h25_denuncias_bas: [bas(9)] },
  });
  assert.deepEqual(result.tablas.h25_denuncias_bas, []);
  assert.equal(result.tablasEnConflicto.includes("h25_denuncias_bas"), true);
  assert.equal(result.tablasInvalidas.includes("h25_denuncias_bas"), false);
});

test("una tabla inválida no descarta otras ni una justificación ausente", () => {
  const result = parseNucleoTablas({
    h25_denuncias_bas: [
      { folio_id: 42, fecha_emision: "2025-01-01", estado_denuncia: "En curso" },
    ],
    h25_falta_clasif: [
      { denuncia_id: 42, tipo_falta: "Etica", area_proyecto_vinculado: "Obras" },
    ],
    h25_proc_inv: { bad: true },
  });
  assert.equal(result.tablas.h25_denuncias_bas[0].razon_justificacion, "");
  assert.equal(result.tablas.h25_falta_clasif.length, 1);
  assert.equal(result.tablasInvalidas.includes("h25_proc_inv"), true);
});

test("conserva el candidate relacionado seguro sin cambiar la precedencia root", () => {
  const result = parseNucleoTablas({
    h25_res_sanc: [resolucion("Root")],
    datosTablas: {
      h25_denuncias_bas: [
        { folio_id: 42, fecha_emision: "2025-01-01", estado_denuncia: "En curso" },
      ],
      h25_res_sanc: [resolucion("Nested")],
    },
  });

  assert.equal(result.tablas.h25_res_sanc[0].resultado_fallo, "Root");
  assert.equal(result.origenTablas.h25_denuncias_bas, "nested");
  assert.equal(result.tablasDelMismoSobre.h25_res_sanc[0].resultado_fallo, "Nested");
  assert.equal(result.tablasDeOtroSobre.includes("h25_res_sanc"), true);

  const metadata = {
    tableSources: { h25_denuncias_bas: "nested", h25_res_sanc: "root" },
  };
  assert.equal(
    selectSameEnvelopeTable(metadata, "h25_res_sanc", "Root", "Nested"),
    "Nested",
  );
  assert.equal(
    selectSameEnvelopeTable(metadata, "h25_res_sanc", "Root", undefined),
    undefined,
  );
});

test("los avisos simultáneos y el legado sin procedencia se conservan", () => {
  assert.deepEqual(
    getUpstreamCodes({
      code: "PARTIAL_TABLES",
      codes: ["PARTIAL_TABLES", "CONFLICTING_TABLES"],
    }),
    ["PARTIAL_TABLES", "CONFLICTING_TABLES"],
  );
  assert.equal(isSameEnvelope(undefined, "h25_res_sanc"), true);
  assert.equal(
    isSameEnvelope(
      { tableSources: { h25_denuncias_bas: "root", h25_res_sanc: "nested" } },
      "h25_res_sanc",
    ),
    false,
  );
});
