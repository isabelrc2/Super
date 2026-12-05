import { NextResponse } from 'next/server';
import { createSupabaseServerClient, sanitizeNextPath } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  const next = sanitizeNextPath(searchParams.get('next'), '/ofertas');

  if (code) {
    try {
      const supabase = await createSupabaseServerClient();
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (!error) {
        return NextResponse.redirect(`${origin}${next}`);
      }
    } catch {
      // Fall through to login error redirect
    }
  }

  return NextResponse.redirect(
    `${origin}/login?error=${encodeURIComponent('No se pudo validar el enlace de acceso. Inténtalo de nuevo.')}`,
  );
}
