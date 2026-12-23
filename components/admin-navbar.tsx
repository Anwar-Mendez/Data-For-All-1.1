"use client";

import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";

export default function AdminNavbar() {
  const router = useRouter();
  const [logoutError, setLogoutError] = useState(false);

  const handleGoHome = () => {
    // Solo navegar al inicio, NO tocar sesión
    router.push("/");
  };

  const handleLogout = async () => {
    setLogoutError(false);

    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });

      if (!res.ok) {
        setLogoutError(true);
        return;
      }
    } catch {
      setLogoutError(true);
      return;
    }

    router.push("/");
    router.refresh();
  };

  return (
    <header className="w-full border-b border-border bg-white">
      <nav className="container mx-auto flex items-center justify-between py-4 px-4 md:px-6">
        {/* Logo + nombre, igual que en el navbar principal */}
        <Link href="/" className="flex items-center gap-3">
          <Image
            src="/logo.png"
            alt="Logo DATA FOR ALL"
            width={90}
            height={90}
            className="object-contain"
          />

          <div className="flex flex-col leading-tight">
            <span className="text-xl md:text-2xl font-extrabold tracking-tight text-primary">
              DATA FOR ALL — Panel
            </span>
            <span className="text-xs text-muted-foreground">
              Administrador de denuncias ciudadanas
            </span>
          </div>
        </Link>

        {/* Botones de la derecha */}
        <div className="flex items-center gap-2">
          {/* Volver al inicio SIN cerrar sesión */}
          <Button
            type="button"
            variant="outline"
            className="text-sm"
            onClick={handleGoHome}
          >
            Volver al inicio
          </Button>

          {/* Cerrar sesión: limpia todo y manda a / */}
          <Button
            type="button"
            variant="destructive"
            className="text-sm"
            onClick={handleLogout}
          >
            Cerrar sesión
          </Button>
        </div>
      </nav>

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
