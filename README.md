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
| `DFA_DATA_DIR` | no | Carpeta donde se guardan las solicitudes de acceso (por defecto `.data/`) |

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

## Autenticación

El panel `/admin` está protegido en el borde por `proxy.ts`:

1. `POST /api/auth/login` valida contra `DFA_ADMIN_EMAIL` / `DFA_ADMIN_PASSWORD`
   comparando digests en tiempo constante y limitando intentos. La identidad del
   limitador no la elige el cliente: solo se lee `x-forwarded-for` cuando
   `TRUST_PROXY_HEADERS=1` (ingress de confianza); si no, se usa una cubeta
   compartida.
2. Si es correcto emite `dfa_session`: cookie **HttpOnly**, `SameSite=Lax`,
   `Secure` en producción y firmada con HMAC-SHA256 (`AUTH_SECRET`).
3. `proxy.ts` verifica firma, expiración y que la sesión siga correspondiendo a
   la cuenta configurada en `DFA_ADMIN_EMAIL`. Cambiar ese correo invalida las
   sesiones anteriores aunque conserven firma y plazo.
4. `POST /api/auth/logout` borra la cookie, solo con intención de mismo origen
   (`Origin`/`Host` o `Sec-Fetch-Site`). No existe un GET que cierre sesión.

El alta de cuentas (`/signup`) **no** crea sesión: envía una solicitud a
`POST /api/solicitudes-acceso`, que la persiste en `.data/solicitudes-acceso.jsonl`
(ignorado por git) y devuelve un folio. La interfaz solo confirma cuando el
servidor confirma el guardado. Al no haber base de datos, en producción hace
falta conectar un canal real (base de datos o correo institucional).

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

- La API de NucleoDigital devuelve 502: falta coordinación con la institución.
- `components/ui/` contiene componentes shadcn que hoy no se usan; conviene depurarlos.
- No hay pruebas automatizadas: el CI solo valida tipos, lint y build.
