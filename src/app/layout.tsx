import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import AppNavbar from '@/components/AppNavbar';
import './globals.css';

export const metadata: Metadata = {
  title: 'Super · Comparador y Radar de Precios de Supermercados (ES)',
  description:
    'Comparador de precios unitarios, radar de bajadas y detector de reduflación en Mercadona, Dia, BM Supermercados, Ahorramas, Consum, Carrefour, Alcampo, El Corte Inglés, Lidl y Aldi por código postal.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <html lang="es">
      <body className="min-h-screen bg-zinc-50 font-sans text-zinc-900 antialiased">
        <AppNavbar />
        {children}
      </body>
    </html>
  );
}
