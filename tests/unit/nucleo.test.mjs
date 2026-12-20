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

test("conserva filas válidas y contabiliza las omitidas en cada tabla", () => {
  const result = parseNucleoTablas({
    h25_denuncias_bas: [
      bas(1),
      { ...bas(2), folio_id: "invalid" },
      bas(3),
    ],
    h25_res_sanc: [
      resolucion("Fundada"),
      { denuncia_id: "invalid", resultado_fallo: "Fundada" },
    ],
  });

  assert.ok(result);
  assert.deepEqual(
    result.tablas.h25_denuncias_bas.map((row) => row.folio_id),
    [1, 3],
  );
  assert.equal(result.tablas.h25_res_sanc.length, 1);
  assert.deepEqual(result.filasInvalidas, {
    h25_denuncias_bas: 1,
    h25_res_sanc: 1,
  });
  assert.equal(result.tablasInvalidas.length, 0);
});

test("un array sin ninguna fila válida sigue siendo una tabla inválida", () => {
  assert.equal(
    parseNucleoTablas({
      h25_denuncias_bas: [{ folio_id: "invalid", fecha_emision: null }],
    }),
    null,
  );
});

test("conserva una medida cautelar aunque el plazo legal esté ausente", () => {
  const result = parseNucleoTablas({
    h25_proc_inv: [
      { denuncia_id: 10001, medidas_cautelares: "Suspension temporal" },
    ],
  });

  assert.ok(result);
  assert.equal(
    result.tablas.h25_proc_inv[0].medidas_cautelares,
    "Suspension temporal",
  );
  assert.equal(result.tablas.h25_proc_inv[0].plazos_legales_dias, undefined);
  assert.deepEqual(result.filasInvalidas, {});
});

test("los campos opcionales validan su tipo cuando están presentes", () => {
  const result = parseNucleoTablas({
    h25_sp: [],
    h25_proc_inv: [
      {
        denuncia_id: 10001,
        plazos_legales_dias: "90",
        medidas_cautelares: "Suspension temporal",
      },
    ],
  });

  assert.ok(result);
  assert.equal(result.tablas.h25_proc_inv, undefined);
  assert.equal(result.tablasInvalidas.includes("h25_proc_inv"), true);
});

test("normaliza null como ausencia en los campos opcionales de investigación", () => {
  const result = parseNucleoTablas({
    h25_proc_inv: [
      {
        denuncia_id: 10001,
        plazos_legales_dias: null,
        medidas_cautelares: "Suspension temporal",
      },
      {
        denuncia_id: 10002,
        plazos_legales_dias: 90,
        medidas_cautelares: null,
      },
    ],
  });

  assert.ok(result);
  assert.equal(result.tablas.h25_proc_inv.length, 2);
  assert.equal(result.tablas.h25_proc_inv[0].plazos_legales_dias, undefined);
  assert.equal(
    result.tablas.h25_proc_inv[0].medidas_cautelares,
    "Suspension temporal",
  );
  assert.equal(result.tablas.h25_proc_inv[1].plazos_legales_dias, 90);
  assert.equal(result.tablas.h25_proc_inv[1].medidas_cautelares, undefined);
  assert.deepEqual(result.filasInvalidas, {});
});

test("suma las filas omitidas del selected y del alternative expuestos", () => {
  const result = parseNucleoTablas({
    h25_res_sanc: [
      resolucion("Root"),
      { denuncia_id: "invalid", resultado_fallo: "Root" },
    ],
    datosTablas: {
      h25_denuncias_bas: [bas(42)],
      h25_res_sanc: [
        resolucion("Nested"),
        { denuncia_id: null, resultado_fallo: "Nested" },
      ],
    },
  });

  assert.ok(result);
  assert.equal(result.tablas.h25_res_sanc.length, 1);
  assert.equal(result.tablasDelMismoSobre.h25_res_sanc.length, 1);
  assert.equal(result.filasInvalidas.h25_res_sanc, 2);
});

test("conserva el tipo de falta cuando el área falta o es null", () => {
  const result = parseNucleoTablas({
    h25_sp: [],
    h25_falta_clasif: [
      { denuncia_id: 42, tipo_falta: "Etica" },
      { denuncia_id: 43, tipo_falta: "Otra", area_proyecto_vinculado: null },
      { denuncia_id: 44, tipo_falta: "Etica", area_proyecto_vinculado: 123 },
    ],
  });

  assert.ok(result);
  assert.equal(result.tablas.h25_falta_clasif?.length, 2);
  assert.equal(result.tablas.h25_falta_clasif[0].tipo_falta, "Etica");
  assert.equal(result.tablas.h25_falta_clasif[0].area_proyecto_vinculado, undefined);
  assert.equal(result.tablas.h25_falta_clasif[1].area_proyecto_vinculado, undefined);
  assert.equal(result.filasInvalidas.h25_falta_clasif, 1);
  assert.equal(result.tablasInvalidas.includes("h25_falta_clasif"), false);
});

test("las vistas prefieren nested validado y conservan el fallback", async () => {
  const { selectViewEnvelope } = await import("../../lib/nucleo-provenance.ts");
  assert.equal(typeof selectViewEnvelope, "function");

  const nested = {
    tables: { h25_denuncias_bas: [bas(42)] },
    upstream: { tableSources: { h25_denuncias_bas: "nested" } },
  };
  const fallback = { h25_denuncias_bas: [bas(1)] };
  const selected = selectViewEnvelope(nested, fallback, {
    tableSources: { h25_denuncias_bas: "root" },
  });

  assert.equal(selected.usedNested, true);
  assert.equal(selected.tables, nested.tables);
  assert.equal(selected.upstream, nested.upstream);

  const fallbackSelected = selectViewEnvelope(undefined, fallback, undefined);
  assert.equal(fallbackSelected.usedNested, false);
  assert.equal(fallbackSelected.tables, fallback);
  assert.equal(fallbackSelected.upstream, undefined);
});

test("selectViewTable bloquea alternativas root en una vista nested", async () => {
  const { selectViewTable } = await import("../../lib/nucleo-provenance.ts");
  assert.equal(typeof selectViewTable, "function");

  const nestedMissing = {
    tables: {},
    upstream: { tableSources: { h25_denuncias_bas: "nested" } },
    usedNested: true,
  };
  assert.equal(
    selectViewTable(nestedMissing, "h25_res_sanc", undefined, "Root"),
    undefined,
  );

  const nestedPresent = {
    tables: {},
    upstream: {
      tableSources: {
        h25_denuncias_bas: "nested",
        h25_res_sanc: "nested",
      },
    },
    usedNested: true,
  };
  assert.equal(
    selectViewTable(nestedPresent, "h25_res_sanc", "Nested", "Root"),
    "Nested",
  );

  const fallback = {
    tables: {},
    upstream: { tableSources: { h25_denuncias_bas: "root" } },
    usedNested: false,
  };
  assert.equal(selectViewTable(fallback, "h25_res_sanc", undefined, "Root"), "Root");
});

test("conserva el organismo sin id_sp en ambos alias y valida el tipo presente", () => {
  const oficial = (id_sp) => ({
    ...(id_sp === undefined ? {} : { id_sp }),
    denuncia_id: 42,
    organismo_alcaldia: "Alcaldía",
    cargo_grado_servidor: "Servidor",
    tipo_de_falta: "Etica",
    unidad_investigadora: "Unidad",
  });
  const result = parseNucleoTablas({
    h25_denuncias_bas: [bas(42)],
    h25_sp: [oficial(undefined), oficial(null), oficial("invalid")],
    h25_datos_sp: [oficial(undefined)],
  });

  assert.ok(result);
  assert.equal(result.tablas.h25_sp?.length, 2);
  assert.equal(result.tablas.h25_datos_sp?.length, 1);
  assert.equal(result.tablas.h25_sp[0].organismo_alcaldia, "Alcaldía");
  assert.equal(result.tablas.h25_sp[0].id_sp, undefined);
  assert.equal(result.tablas.h25_sp[1].id_sp, undefined);
  assert.equal(result.tablas.h25_datos_sp[0].id_sp, undefined);
  assert.equal(result.filasInvalidas.h25_sp, 1);
  assert.equal(result.filasInvalidas.h25_datos_sp, undefined);
  assert.equal(result.tablasInvalidas.includes("h25_sp"), false);
  assert.equal(result.tablasInvalidas.includes("h25_datos_sp"), false);
});

test("denuncia_id, organismo y cargo siguen siendo obligatorios en ambos alias", () => {
  const base = {
    denuncia_id: 42,
    organismo_alcaldia: "Alcaldía",
    cargo_grado_servidor: "Servidor",
    tipo_de_falta: "Etica",
    unidad_investigadora: "Unidad",
  };
  const sinOrganismo = { ...base };
  delete sinOrganismo.organismo_alcaldia;
  const sinCargo = { ...base };
  delete sinCargo.cargo_grado_servidor;
  const filas = [
    base,
    { ...base, denuncia_id: "42" },
    sinOrganismo,
    sinCargo,
  ];

  const result = parseNucleoTablas({
    h25_denuncias_bas: [bas(42)],
    h25_sp: filas,
    h25_datos_sp: filas.map((fila) => ({ ...fila })),
  });

  assert.ok(result);
  assert.equal(result.tablas.h25_sp?.length, 1);
  assert.equal(result.tablas.h25_datos_sp?.length, 1);
  assert.equal(result.tablas.h25_sp[0].organismo_alcaldia, "Alcaldía");
  assert.equal(result.tablas.h25_datos_sp[0].organismo_alcaldia, "Alcaldía");
  assert.equal(result.filasInvalidas.h25_sp, 3);
  assert.equal(result.filasInvalidas.h25_datos_sp, 3);
  assert.equal(result.tablasInvalidas.includes("h25_sp"), false);
  assert.equal(result.tablasInvalidas.includes("h25_datos_sp"), false);
});

test("conserva el organismo sin unidad investigadora en ambos alias y valida su tipo", () => {
  const oficial = (unidad_investigadora) => ({
    id_sp: 7,
    denuncia_id: 42,
    organismo_alcaldia: "Alcaldía",
    cargo_grado_servidor: "Servidor",
    tipo_de_falta: "Etica",
    ...(unidad_investigadora === undefined ? {} : { unidad_investigadora }),
  });
  const result = parseNucleoTablas({
    h25_denuncias_bas: [bas(42)],
    h25_sp: [oficial(undefined), oficial(null), oficial(123)],
    h25_datos_sp: [oficial(undefined)],
  });

  assert.ok(result);
  assert.equal(result.tablas.h25_sp?.length, 2);
  assert.equal(result.tablas.h25_datos_sp?.length, 1);
  assert.equal(result.tablas.h25_sp[0].organismo_alcaldia, "Alcaldía");
  assert.equal(result.tablas.h25_sp[0].cargo_grado_servidor, "Servidor");
  assert.equal(result.tablas.h25_sp[0].tipo_de_falta, "Etica");
  assert.equal(result.tablas.h25_sp[0].unidad_investigadora, undefined);
  assert.equal(result.tablas.h25_sp[1].unidad_investigadora, undefined);
  assert.equal(result.tablas.h25_datos_sp[0].unidad_investigadora, undefined);
  assert.equal(result.filasInvalidas.h25_sp, 1);
  assert.equal(result.filasInvalidas.h25_datos_sp, undefined);
  assert.equal(result.tablasInvalidas.includes("h25_sp"), false);
  assert.equal(result.tablasInvalidas.includes("h25_datos_sp"), false);
});

test("conserva el oficial sin tipo propio cuando la clasificación sí lo aporta", () => {
  const oficial = (tipo_de_falta) => ({
    id_sp: 7,
    denuncia_id: 42,
    organismo_alcaldia: "Alcaldía",
    cargo_grado_servidor: "Servidor",
    unidad_investigadora: "Unidad",
    ...(tipo_de_falta === undefined ? {} : { tipo_de_falta }),
  });
  const result = parseNucleoTablas({
    h25_denuncias_bas: [bas(42)],
    h25_sp: [oficial(undefined), oficial(null), oficial(123)],
    h25_datos_sp: [oficial(undefined)],
    h25_falta_clasif: [{ denuncia_id: 42, tipo_falta: "Etica" }],
  });

  assert.ok(result);
  assert.equal(result.tablas.h25_sp?.length, 2);
  assert.equal(result.tablas.h25_datos_sp?.length, 1);
  assert.equal(result.tablas.h25_sp[0].organismo_alcaldia, "Alcaldía");
  assert.equal(result.tablas.h25_sp[0].cargo_grado_servidor, "Servidor");
  assert.equal(result.tablas.h25_sp[0].tipo_de_falta, undefined);
  assert.equal(result.tablas.h25_sp[1].tipo_de_falta, undefined);
  assert.equal(result.tablas.h25_falta_clasif[0].tipo_falta, "Etica");
  assert.equal(result.filasInvalidas.h25_sp, 1);
  assert.equal(result.filasInvalidas.h25_datos_sp, undefined);
});

test("la clasificación sigue exigiendo un tipo de falta válido", () => {
  const result = parseNucleoTablas({
    h25_sp: [],
    h25_falta_clasif: [
      { denuncia_id: 42, tipo_falta: "Etica" },
      { denuncia_id: 43 },
      { denuncia_id: 44, tipo_falta: null },
    ],
  });

  assert.ok(result);
  assert.equal(result.tablas.h25_falta_clasif?.length, 1);
  assert.equal(result.tablas.h25_falta_clasif[0].tipo_falta, "Etica");
  assert.equal(result.filasInvalidas.h25_falta_clasif, 2);
});

test("normaliza folios decimales sin aceptar identificadores ambiguos", () => {
  const denuncia = (folio_id) => ({ ...bas(1), folio_id });
  const result = parseNucleoTablas({
    h25_denuncias_bas: [
      denuncia("10001"),
      denuncia("10001abc"),
      denuncia("1.5"),
      denuncia("9007199254740992"),
      denuncia(10002),
    ],
    h25_falta_clasif: [
      { denuncia_id: 10001, tipo_falta: "Etica" },
      { denuncia_id: 10002, tipo_falta: "Otra" },
    ],
  });

  assert.ok(result);
  assert.deepEqual(
    result.tablas.h25_denuncias_bas.map((row) => row.folio_id),
    [10001, 10002],
  );
  assert.equal(result.filasInvalidas.h25_denuncias_bas, 3);
  const folio = result.tablas.h25_denuncias_bas[0].folio_id;
  const clasificacion = result.tablas.h25_falta_clasif.find(
    (row) => row.denuncia_id === folio,
  );
  assert.equal(clasificacion?.tipo_falta, "Etica");
});
