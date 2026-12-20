# DATA FOR ALL — Peticiones Ciudadanas

Plataforma de transparencia y seguimiento de denuncias ciudadanas para Quintana Roo.
Permite consultar denuncias por folio, explorar datos abiertos, consultar programas
sociales y orientar al ciudadano sobre dónde presentar cada tipo de denuncia.

> **Estado de la integración:** el endpoint externo `comedatos.qroo.gob.mx/api/NucleoDigital`
> responde **502 Bad Gateway**. Mientras eso no se resuelva, la aplicación sirve datos de
> ejemplo y lo marca explícitamente (`isMock: true` + cabecera `X-Data-Source: mock`).

## Stack

- **Next.js 16.5** (App Router, Turbopack) + **React 19**
- **TypeScript** en modo estricto
- **Tailwind CSS v4** + componentes [shadcn/ui](https://ui.shadcn.com)
- **zod** para validar payloads
- Node.js **22.13 o superior** (recomendado y usado por el CI: la última 22.x).
  Node 20 solo sirve a partir de 20.19: `eslint-visitor-keys@5` exige
  `^20.19.0 || ^22.13.0 || >=24`, así que 20.9–20.18 no cumplen los `engines`
  del `package-lock.json`.

## Puesta en marcha

```bash
npm ci                  # instalación reproducible (usa package-lock.json)
cp .env.example .env.local
# edita .env.local con las credenciales reales
npm run dev             # http://localhost:3000
```

### Variables de entorno

Todas viven en `.env.local`, que está **ignorado por git**. Nunca subas ese archivo.

| Variable | Obligatoria | Para qué |
|---|---|---|
| `DFA_API_USER` | para datos reales | Usuario de NucleoDigital |
| `DFA_API_PASSWORD` | para datos reales | Contraseña de NucleoDigital |
| `DFA_API_REFRESH_TOKEN` | para datos reales | Token que se envía como `Bearer` |
| `AUTH_SECRET` | sí | Firma HMAC de la cookie de sesión (≥ 32 caracteres) |
| `DFA_ADMIN_EMAIL` | sí | Único correo con acceso a `/admin` |
| `DFA_ADMIN_PASSWORD` | sí | Contraseña de ese correo |
| `TRUST_PROXY_HEADERS` | en producción | `1` solo si hay un ingress de confianza que reescribe `x-forwarded-for` (Vercel lo hace). Actívalo para que el limitador de login agrupe por cliente; sin él usa una cubeta compartida |
| `DFA_DATA_DIR` | en serverless | Carpeta persistente donde se guardan las solicitudes de acceso (por defecto `.data/`). Sin ella, en Vercel el endpoint devuelve 503 en vez de aceptar datos que se perderían |
| `DFA_API_ENDPOINT` | no | Sobreescribe el endpoint de NucleoDigital. **Debe ser `https://`**: la petición lleva token y contraseña. Un `http://` solo se acepta en desarrollo contra `localhost` |

Genera el secreto de firma con:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Si `AUTH_SECRET` o las credenciales de admin faltan, el login responde **503** y no
permite el acceso (falla cerrado). No hay credenciales por defecto.

## Scripts

| Comando | Qué hace |
|---|---|
| `npm run dev` | Servidor de desarrollo |
| `npm run build` | Build de producción (**falla si hay errores de tipos**) |
| `npm start` | Sirve el build |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint (flat config) |
| `npm test` | Pruebas unitarias y de integración HTTP con `node:test` |

## Autenticación

El panel `/admin` está protegido en el borde por `proxy.ts`:

1. `POST /api/auth/login` valida contra `DFA_ADMIN_EMAIL` / `DFA_ADMIN_PASSWORD`
   comparando digests en tiempo constante y limitando intentos. La identidad del
   limitador no la elige el cliente: solo se lee `x-forwarded-for` cuando
   `TRUST_PROXY_HEADERS=1` (ingress de confianza); si no, todos comparten una
   cubeta de 5 intentos por 15 minutos. En ese modo se acepta explícitamente que
   tráfico anónimo pueda impedir **nuevos** logins del administrador; las sesiones
   ya emitidas no se revocan. No se fía de cabeceras aportadas por el cliente:
   en producción hace falta un ingress que suministre una identidad fiable.
2. Si es correcto emite `dfa_session`: cookie **HttpOnly**, `SameSite=Lax`,
   `Secure` en producción.
3. La firma no usa `AUTH_SECRET` en crudo: el material de firma se deriva de
   `AUTH_SECRET` **+ `DFA_ADMIN_EMAIL` + `DFA_ADMIN_PASSWORD`** vigentes. Cambiar
   cualquiera de los tres invalida todas las sesiones anteriores, aunque
   conserven firma y plazo. Esto evita que restaurar el correo de un
   administrador anterior devuelva el acceso a quien ya tenía una cookie: con el
   password nuevo, esa cookie deja de validar.
   En Vercel las variables se inyectan en el build, así que tras cambiarlas hay
   que **redesplegar** para que la nueva derivación aplique.
4. `POST /api/auth/logout` borra la cookie, solo con intención de mismo origen
   (`Origin`/`Host` o `Sec-Fetch-Site`). No existe un GET que cierre sesión.

El alta de cuentas (`/signup`) **no** crea sesión: envía una solicitud a
`POST /api/solicitudes-acceso`, que la persiste y devuelve un folio. La interfaz
solo confirma cuando el servidor confirma el guardado.

Cómo se guarda esa solicitud:

- Archivo JSONL en `DFA_DATA_DIR` (por defecto `.data/`, ignorado por git),
  con carpeta `0700` y archivo `0600` porque contiene datos personales.
- Escritura con descriptor en modo append, un solo `write` por registro y
  `fsync` antes de responder. Las escrituras se serializan en una cola dentro de
  la instancia, así que dos peticiones no intercalan líneas. Si una caída deja
  una línea a medias, se cierra con un salto de línea: **nunca se trunca**.
- Al llegar a 5 MB el archivo se **archiva** con la fecha en el nombre y se
  empieza otro; no se rechazan solicitudes ni se borra nada. Hay además una
  **cuota agregada de 50 MB** para todo el directorio (activo + archivados). Antes
  de escribir se suma el total actual, los bytes del registro pendiente y el salto
  de línea de reparación cuando corresponda: un ajuste exacto se acepta y cualquier
  exceso responde 503 hasta que se libere espacio. La **limpieza externa** de
  cualquier JSONL —activo o archivado— exige drenar **todas** las instancias y
  verificar que no haya escrituras, reintentos en curso ni descriptores abiertos.
  **No se soporta limpieza en caliente**: mover un archivado entre la búsqueda de
  una clave y `syncPrivateFile` puede hacer fallar el reintento; tocar el activo
  además puede confirmar un folio desvinculado. La rotación automática sí está
  serializada con los writers, pero la cola no coordina a operadores externos.
- Cada registro se codifica una vez como buffer; el registro y el salto de
  reparación comprueban que `write` devolvió todos los bytes antes de confirmar
  el folio. Una escritura corta ya no se reconoce como éxito.
- Antes de anexar o archivar se impone y verifica el modo **0600**; un `chmod`,
  `stat` o `fsync` fallido detiene la persistencia en vez de confirmar datos con
  permisos inseguros. Se sincroniza el archivo **y el directorio** después de
  crear o rotar, y también al recuperar un folio por reintento. Si el volumen no
  permite esas operaciones, el endpoint falla sin confirmar el folio.
- El formulario envía una `Idempotency-Key` UUID que conserva al reintentar y
  descarta al editar o completar el envío. Dentro de la cola, el servidor busca
  la clave en el activo y los archivados: con los mismos nombre, correo y mensaje
  normalizados devuelve el folio original sin escribir otra línea; con otros datos
  responde 409. Los clientes antiguos pueden seguir enviando sin clave, pero sus
  envíos se tratan como intenciones independientes. El cupo de admisiones se cobra
  antes de la deduplicación, así que los reintentos también consumen presupuesto;
  la búsqueda secuencial en JSONL tiene un coste que crece con el almacén.
- En Vercel (filesystem efímero) **se rechaza con 503** salvo que configures un
  `DFA_DATA_DIR` persistente: aceptar la solicitud prometería un folio que se
  perdería al reciclar la instancia. En cualquier despliegue, para durabilidad
  real hace falta un almacén externo (base de datos o correo institucional):
  este archivo vive en un solo host y no sobrevive a un rollback del proyecto.
- Con varias instancias, cada una tiene su propio archivo: no hay coordinación
  entre réplicas, tampoco para la deduplicación de reintentos. Para esas garantías
  hace falta un almacén externo compartido.
- El cuerpo se lee con un tope de **16 KiB en bytes** antes de parsear JSON. Se
  rechaza con 413 tanto si `Content-Length` ya lo delata como si un stream
  chunked lo supera sin declarar longitud; el límite no se basa solo en la
  cabecera.
- El cupo de admisiones (3 por hora e identidad) se cobra **después** de validar
  la solicitud, así que envíos malformados no agotan el presupuesto de otros.
  Sin una identidad de cliente fiable (`TRUST_PROXY_HEADERS=1` detrás de un
  ingress), todos comparten una cubeta por proceso: es una limitación conocida
  del despliegue, no algo que se pueda resolver solo con la bandera.

## Estructura

```
app/                 rutas (App Router) y endpoints
├── api/
│   ├── auth/              login, logout y consulta de sesión
│   ├── denuncias/         proxy validado hacia NucleoDigital
│   └── solicitudes-acceso/ registro de solicitudes de acceso
components/          componentes propios
components/ui/       componentes shadcn/ui
lib/                 sesión, rate limit, validación de API, datos y utilidades
proxy.ts             protección de /admin (antes middleware.ts)
```

## Contrato del gateway de datos

`/api/denuncias` nunca inventa datos sin marcarlos y nunca descarta registros
aprovechables:

- Valida **por fila**, no por payload completo. Una fila inválida se omite sin
  borrar las demás filas aprovechables; el total se informa en
  `upstream.invalidRows`, con el aviso `PARTIAL_ROWS`. Los campos que las vistas
  declaran opcionales (justificación, área, plazo, medida, id_sp,
  unidad_investigadora y `tipo_de_falta` del oficial) pueden estar ausentes o ser
  `null`, pero se valida su tipo si están presentes. La clasificación sigue
  exigiendo su propio `tipo_falta`.
- Las cadenas decimales de `folio_id` se normalizan a enteros seguros con
  `parseFolio` antes de unir; sufijos, signos, separadores decimales y valores
  inseguros se rechazan. Los folios numéricos conservan su validación anterior;
  los `denuncia_id` relacionados siguen exigiendo número por falta de evidencia
  del proveedor.
- Si una tabla conocida viene malformada y ningún candidato aporta un array
  válido (vacío o con al menos una fila válida), la tabla se omite y se informa
  en `upstream.invalidTables`; las demás se entregan. La respuesta lleva
  `upstream.code: "PARTIAL_TABLES"` y la cabecera `X-Data-Warning`, y la interfaz
  muestra un aviso de respuesta incompleta por tablas ausentes. Si coinciden
  varios avisos, `upstream.codes` los conserva todos.
- Solo si **ninguna** tabla conocida es válida devuelve ejemplos marcados
  (`isMock: true`, `INVALID_SHAPE`).
- En la respuesta **normalizada**, si una tabla aparece en la raíz y en
  `datosTablas`, gana la de la **raíz** si es válida; si la raíz no la trae o no
  es válida, se usa la del sobre. Una raíz vacía es válida: **sí prevalece** sobre
  las filas del sobre. Petitions conserva esta selección root-first y las
  discrepancias se marcan como `CONFLICTING_TABLES`.
- Cuando `datosTablas` contiene una tabla `h25_denuncias_bas` válida —incluido
  `[]`—, el gateway también publica `nestedEnvelope` con las tablas validadas de
  ese snapshot y metadatos independientes. **Admin dashboard y Tracking** lo
  prefieren para recuperar su comportamiento base; Petitions lo ignora y sigue
  usando la respuesta normalizada. La vista nested no rellena tablas ausentes con
  datos root. Si no hay denuncias nested válidas, la clave se omite y esas vistas
  usan el fallback normalizado. Los avisos de conflicto indican el origen que cada
  vista realmente seleccionó. `upstream.codes` y `nestedEnvelope.upstream.codes`
  separan los avisos por vista; la cabecera `X-Data-Warning` es la unión sin
  duplicados de ambos conjuntos para monitoreo.
- Cada tabla conserva su procedencia en `upstream.tableSources` (`root` o
  `nested`). Si la tabla normalizada relacionada procede del otro envelope, se
  señaliza con `MIXED_ENVELOPES`. Cuando existe un candidate válido del mismo
  origen que la denuncia, `sameEnvelopeTables` lo conserva sin cambiar la
  precedencia root; ese flujo nunca combina ambos snapshots. Un folio coincidente
  no demuestra que sean el mismo caso.
- El endpoint se valida antes de enviar credenciales: se exige `https://`, salvo
  HTTP loopback fuera de producción para stubs locales, y no se siguen
  redirecciones (`redirect: "error"`), porque un 307/308 reenviaría el cuerpo con
  correo y contraseña.

## Seguridad

- Sin secretos en el repositorio: `.env*` está ignorado, solo se versiona `.env.example`.
- Sin credenciales por defecto ni usuarios mock.
- Cabeceras `CSP`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy` y `Permissions-Policy` definidas en `next.config.mjs`.
- Los errores del origen externo se registran sin exponer tokens ni correos.
- Las acciones con sesión (`logout`, solicitudes) exigen intención de mismo origen.
- El destino `?next=` del login se resuelve como URL y solo se acepta si el
  origen resultante coincide con el del sitio.

## Pendientes conocidos

- La API de NucleoDigital devuelve 502: falta coordinación con la institución y
  no se pudo verificar su contrato real de nulos. Los campos obligatorios se
  mantienen estrictos; una fila con un null indebido se omite y se informa.
- El intake durable requiere un filesystem POSIX con `chmod` y `fsync` de
  directorios (Linux en Vercel); Windows no está soportado y la escritura falla
  cerrado en vez de confirmar una durabilidad que no puede garantizar.
- En producción hay que **precrear `DFA_DATA_DIR` con modo 0700** en el volumen
  persistente. La creación recursiva inicial no sincroniza toda la cadena de
  directorios padre; los archivos siempre se comprueban con modo 0600.
- `components/ui/` contiene componentes shadcn que hoy no se usan; conviene depurarlos.
- No hay pruebas E2E de navegador para la interacción visual. `npm test` cubre
  unidades y integración HTTP; el CI ejecuta además tipos, lint y build.
