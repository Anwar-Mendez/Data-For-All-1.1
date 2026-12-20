"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { lookupSession } from "@/lib/session-client";

const navLinks = [
  {
    href: "/orientador",
    label: "¿Dónde Denuncio?",
  },
  {
    href: "/guia",
    label: "Guía",
  },
  {
    href: "/datos-abiertos",
    label: "Datos Abiertos",
  },
  {
    href: "/programas",
    label: "Programas sociales",
  },
];

type SessionStatus = "loading" | "authenticated" | "anonymous" | "error";

export default function Navbar() {
  const pathname = usePathname();
  const router = useRouter();
  const [sessionStatus, setSessionStatus] = useState<SessionStatus>("loading");
  const [sessionRetry, setSessionRetry] = useState(0);
  const isLoggedIn = sessionStatus === "authenticated";
  const sessionLookupFailed = sessionStatus === "error";

  // NUEVO: estado para el menú móvil
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [logoutError, setLogoutError] = useState(false);

  // La cookie de sesión es HttpOnly, así que no se puede leer desde JS:
  // se consulta al servidor en cada cambio de ruta.
  useEffect(() => {
    let cancelled = false;

    async function loadSession() {
      try {
        const authenticated = await lookupSession();
        if (!cancelled) {
          setSessionStatus(authenticated ? "authenticated" : "anonymous");
        }
      } catch {
        // La cookie puede seguir siendo válida: no confirmar un signed-out
        // cuando lo que falló fue la consulta.
        if (!cancelled) setSessionStatus("error");
      }
    }

    void loadSession();

    return () => {
      cancelled = true;
    };
  }, [pathname, sessionRetry]);

  const handleLogout = async () => {
    setLogoutError(false);

    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });

      // Solo se da por cerrada la sesión cuando el servidor confirma que
      // borró la cookie. Si no, la cookie HttpOnly sigue viva y /admin
      // seguiría admitiendo al siguiente usuario de este navegador.
      if (!res.ok) {
        setLogoutError(true);
        return;
      }
    } catch {
      setLogoutError(true);
      return;
    }

    setSessionStatus("anonymous");
    setIsMenuOpen(false);
    router.push("/");
    router.refresh();
  };

  const retrySessionLookup = () => {
    setSessionStatus("loading");
    setSessionRetry((value) => value + 1);
  };

  const toggleMenu = () => setIsMenuOpen((prev) => !prev);
  const closeMenu = () => setIsMenuOpen(false);

  return (
    <header className="w-full bg-white border-b sticky top-0 z-40">
      {/* Barra principal */}
      <nav className="container mx-auto flex items-center justify-between py-4 px-4 md:px-6">
        {/* Logo */}
        <Link href="/" className="flex items-center gap-3" onClick={closeMenu}>
          <Image
            src="/logo.png"
            alt="Logo"
            width={90}
            height={90}
            className="object-contain"
          />

          <div className="flex flex-col leading-tight">
            <span className="text-xl font-extrabold tracking-tight text-primary">
              DATA FOR ALL
            </span>
            <span className="text-xs text-muted-foreground">
              Datos abiertos. Puertas abiertas.
            </span>
          </div>
        </Link>

        {/* Links del menú – SOLO DESKTOP */}
        <div className="hidden md:flex items-center gap-6">
          {navLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={cn(
                "text-sm font-medium text-foreground hover:text-primary transition-colors",
                pathname === link.href && "text-primary"
              )}
            >
              {link.label}
            </Link>
          ))}
        </div>

        {/* Lado derecho – DESKTOP */}
        <div className="hidden md:flex items-center gap-2">
          {isLoggedIn ? (
            <>
              <Link
                href="/admin"
                className="px-4 py-2 rounded-full bg-primary text-white text-sm font-semibold hover:bg-primary/90 transition"
              >
                Ir al panel
              </Link>

              <button
                type="button"
                onClick={handleLogout}
                className="px-4 py-2 rounded-full border border-red-500 text-red-600 text-sm font-semibold hover:bg-red-50 transition"
              >
                Cerrar sesión
              </button>
            </>
          ) : (
            <Link
              href="/login"
              className="px-4 py-2 rounded-full bg-primary text-white text-sm font-semibold hover:bg-primary/90 transition"
            >
              Inicio de sesión
            </Link>
          )}
        </div>

        {/* Lado derecho – MÓVIL: botón + hamburguesa */}
        <div className="flex md:hidden items-center gap-2">
          {isLoggedIn ? (
            <Link
              href="/admin"
              onClick={closeMenu}
              className="px-3 py-1.5 rounded-full bg-primary text-white text-xs font-semibold hover:bg-primary/90 transition"
            >
              Panel
            </Link>
          ) : (
            <Link
              href="/login"
              onClick={closeMenu}
              className="px-3 py-1.5 rounded-full bg-primary text-white text-xs font-semibold hover:bg-primary/90 transition"
            >
              Inicio
            </Link>
          )}

          <button
            type="button"
            onClick={toggleMenu}
            className="inline-flex items-center justify-center rounded-full p-2 border border-gray-200 text-foreground hover:bg-gray-50 focus:outline-none"
            aria-label="Abrir menú"
          >
            {isMenuOpen ? (
              // Icono X
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="h-5 w-5"
                viewBox="0 0 24 24"
                stroke="currentColor"
                fill="none"
                strokeWidth={2}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            ) : (
              // Icono ☰
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="h-5 w-5"
                viewBox="0 0 24 24"
                stroke="currentColor"
                fill="none"
                strokeWidth={2}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            )}
          </button>
        </div>
      </nav>

      {/* Menú desplegable – MÓVIL */}
      {isMenuOpen && (
        <div className="md:hidden border-t bg-white">
          <div className="container mx-auto flex flex-col gap-3 px-4 py-3">
            {navLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                onClick={closeMenu}
                className={cn(
                  "text-sm text-foreground hover:text-primary transition-colors",
                  pathname === link.href && "text-primary font-medium"
                )}
              >
                {link.label}
              </Link>
            ))}

            {isLoggedIn && (
              <button
                type="button"
                onClick={handleLogout}
                className="mt-2 px-4 py-2 rounded-full border border-red-500 text-red-600 text-sm font-semibold hover:bg-red-50 transition self-start"
              >
                Cerrar sesión
              </button>
            )}
          </div>
        </div>
      )}

      {sessionLookupFailed && (
        <div
          role="alert"
          className="bg-amber-50 border-t border-amber-200 text-amber-900 text-sm text-center py-2 px-4 flex flex-col sm:flex-row items-center justify-center gap-2"
        >
          <p>
            No se pudo comprobar el estado de la sesión. Si ya habías iniciado
            sesión, la cookie puede seguir activa.
          </p>
          <button
            type="button"
            onClick={retrySessionLookup}
            className="px-3 py-1 rounded-full border border-amber-500 font-semibold hover:bg-amber-100 transition"
          >
            Reintentar
          </button>
        </div>
      )}

      {logoutError && (
        <p
          role="alert"
          className="bg-red-50 border-t border-red-200 text-red-700 text-sm text-center py-2 px-4"
        >
          No se pudo cerrar la sesión. Tu sesión sigue activa; inténtalo de nuevo.
        </p>
      )}
    </header>
  );
}
