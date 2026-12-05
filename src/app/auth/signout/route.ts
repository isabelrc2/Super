import { NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const { origin } = new URL(request.url);
  try {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut();
  } catch {
    // Continuar hacia inicio incluso si no había sesión activa.
  }

  return NextResponse.redirect(`${origin}/`, { status: 303 });
}
