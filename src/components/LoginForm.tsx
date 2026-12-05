'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import {
  createSupabaseBrowserClient,
  sanitizeNextPath,
} from '@/lib/auth-client';

type AuthMode = 'signin' | 'signup' | 'magic';

type Props = {
  nextPath: string;
  initialError?: string | null;
};

export default function LoginForm({ nextPath, initialError = null }: Props) {
  const router = useRouter();
  const safeNext = sanitizeNextPath(nextPath, '/ofertas');

  const [mode, setMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [message, setMessage] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setMessage(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Introduce un correo electrónico válido.');
      return;
    }

    if (mode !== 'magic' && password.length < 6) {
      setError('La contraseña debe tener al menos 6 caracteres.');
      return;
    }

    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();

      if (mode === 'signin') {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: trimmedEmail,
          password,
        });
        if (signInError) {
          throw new Error(signInError.message);
        }
        router.push(safeNext);
        router.refresh();
        return;
      }

      if (mode === 'signup') {
        const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNext)}`;
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: trimmedEmail,
          password,
          options: {
            emailRedirectTo: redirectTo,
          },
        });
        if (signUpError) {
          throw new Error(signUpError.message);
        }
        if (data.session) {
          router.push(safeNext);
          router.refresh();
          return;
        }
        setMessage(
          'Cuenta creada. Revisa tu correo para confirmar el registro y activar tu perfil.',
        );
        return;
      }

      const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNext)}`;
      const { error: otpError } = await supabase.auth.signInWithOtp({
        email: trimmedEmail,
        options: {
          emailRedirectTo: redirectTo,
        },
      });
      if (otpError) {
        throw new Error(otpError.message);
      }
      setMessage(
        'Te hemos enviado un enlace mágico de acceso. Ábrelo desde tu correo para entrar.',
      );
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo completar la autenticación.',
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-xs">
      <div
        role="tablist"
        aria-label="Modo de acceso"
        className="grid grid-cols-3 gap-1 rounded-xl bg-stone-100 p-1 text-xs font-semibold"
      >
        {(
          [
            { id: 'signin', label: 'Iniciar sesión' },
            { id: 'signup', label: 'Crear cuenta' },
            { id: 'magic', label: 'Enlace mágico' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={mode === tab.id}
            onClick={() => {
              setMode(tab.id);
              setError(null);
              setMessage(null);
            }}
            className={`rounded-lg px-2 py-2 transition ${
              mode === tab.id
                ? 'bg-white text-stone-900 shadow-xs'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        <div>
          <label
            htmlFor="auth-email"
            className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
          >
            Correo electrónico
          </label>
          <input
            id="auth-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="tu@correo.es"
            className="mt-1.5 w-full rounded-xl border border-stone-300 bg-stone-50/50 px-3.5 py-2.5 text-sm text-stone-900 outline-none transition focus:border-stone-900 focus:bg-white focus:ring-2 focus:ring-stone-900/10"
          />
        </div>

        {mode !== 'magic' && (
          <div>
            <label
              htmlFor="auth-password"
              className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
            >
              Contraseña
            </label>
            <input
              id="auth-password"
              type="password"
              autoComplete={
                mode === 'signup' ? 'new-password' : 'current-password'
              }
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Mínimo 6 caracteres"
              className="mt-1.5 w-full rounded-xl border border-stone-300 bg-stone-50/50 px-3.5 py-2.5 text-sm text-stone-900 outline-none transition focus:border-stone-900 focus:bg-white focus:ring-2 focus:ring-stone-900/10"
            />
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
          >
            {error}
          </div>
        )}

        {message && (
          <div
            role="status"
            className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900"
          >
            {message}
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading
            ? 'Procesando...'
            : mode === 'signin'
              ? 'Entrar a mi cuenta'
              : mode === 'signup'
                ? 'Crear cuenta gratuita'
                : 'Enviar enlace mágico'}
        </button>
      </form>
    </div>
  );
}
