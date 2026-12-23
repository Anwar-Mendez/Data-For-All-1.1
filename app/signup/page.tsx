'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import Navbar from '@/components/navbar';
import Footer from '@/components/footer';
import { createIdempotencyKey } from '@/lib/idempotency-key';

/**
 * Solicitud de acceso al panel.
 *
 * No crea una cuenta ni una sesión: el alta administrativa requiere validación
 * institucional. La solicitud se envía al servidor y solo se confirma en
 * pantalla cuando este responde que la guardó; si falla, se muestra el error y
 * se puede reintentar.
 */
export default function SignupPage() {
  const [formData, setFormData] = useState({
    name: '',
    email: '',
    message: '',
  });
  // La misma intención conserva su clave tras un error; editar los datos o
  // completar el envío la descarta para no reutilizarla en otra solicitud.
  const idempotencyKeyRef = useRef<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // Se guarda el folio junto con el correo que realmente se envió: si el
  // usuario edita el campo mientras la petición está en vuelo, la confirmación
  // no debe mostrar un correo distinto del que se registró.
  const [confirmation, setConfirmation] = useState<{
    requestId: string;
    email: string;
  } | null>(null);

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => {
    const { name, value } = e.target;
    idempotencyKeyRef.current = null;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const submission = formData;
      const idempotencyKey = idempotencyKeyRef.current ?? createIdempotencyKey();
      idempotencyKeyRef.current = idempotencyKey;

      const res = await fetch('/api/solicitudes-acceso', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(submission),
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        requestId?: string;
        error?: string;
      };

      if (!res.ok || !data.ok || !data.requestId) {
        setError(data.error ?? 'No pudimos registrar tu solicitud. Intenta de nuevo.');
        return;
      }

      setConfirmation({ requestId: data.requestId, email: submission.email.trim() });
      idempotencyKeyRef.current = null;
    } catch {
      setError('No pudimos preparar o conectar con el servidor. Intenta de nuevo.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="min-h-screen bg-background flex flex-col">
      <Navbar />
      <div className="flex-1 flex items-center justify-center px-4">
        <div className="w-full max-w-md bg-white rounded-lg shadow-lg p-8">
          <h1 className="text-3xl font-bold text-center mb-2">Solicitar Acceso</h1>
          <p className="text-center text-secondary mb-8">Sistema de Denuncias Ciudadanas</p>

          {confirmation ? (
            <div className="space-y-4">
              <div className="bg-success/10 border border-success/30 rounded-lg p-4 text-sm">
                <p className="font-semibold mb-1">Solicitud registrada</p>
                <p className="text-secondary">
                  Recibimos tu solicitud con el folio{' '}
                  <strong className="text-foreground">{confirmation.requestId}</strong>. El alta de
                  cuentas administrativas requiere validación institucional; te
                  contactaremos en{' '}
                  <strong className="text-foreground">{confirmation.email}</strong> cuando
                  esté autorizada.
                </p>
              </div>
              <Link
                href="/login"
                className="block text-center text-primary font-semibold hover:underline"
              >
                Volver al inicio de sesión
              </Link>
            </div>
          ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="name" className="block text-sm font-medium mb-2">
                Nombre Completo
              </label>
              <input
                type="text"
                id="name"
                name="name"
                value={formData.name}
                onChange={handleChange}
                className="w-full px-4 py-2 border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                placeholder="Tu nombre"
                required
                minLength={2}
                maxLength={120}
              />
            </div>

            <div>
              <label htmlFor="email" className="block text-sm font-medium mb-2">
                Email
              </label>
              <input
                type="email"
                id="email"
                name="email"
                value={formData.email}
                onChange={handleChange}
                className="w-full px-4 py-2 border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                placeholder="tu@email.com"
                required
              />
            </div>

            <div>
              <label htmlFor="message" className="block text-sm font-medium mb-2">
                Motivo de la solicitud <span className="text-secondary">(opcional)</span>
              </label>
              <textarea
                id="message"
                name="message"
                value={formData.message}
                onChange={handleChange}
                rows={3}
                maxLength={1000}
                className="w-full px-4 py-2 border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                placeholder="¿Para qué necesitas acceso al panel?"
              />
            </div>

            <p className="text-xs text-secondary">
              No se crea una cuenta ni una contraseña en este paso: una persona
              administradora revisará tu solicitud.
            </p>

            {error && (
              <div className="mt-2 bg-red-50 border border-red-200 text-red-700 px-4 py-2 rounded-lg text-sm">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-primary text-white py-2 rounded-lg font-medium hover:bg-primary-dark transition disabled:opacity-50"
            >
              {loading ? 'Enviando solicitud...' : 'Enviar Solicitud'}
            </button>
          </form>
          )}

          <p className="text-center text-sm mt-6">
            ¿Ya tienes cuenta?{' '}
            <Link href="/login" className="text-primary font-medium hover:underline">
              Inicia sesión
            </Link>
          </p>
        </div>
      </div>
      <Footer />
    </main>
  );
}
