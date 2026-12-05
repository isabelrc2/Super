import type { PromoType } from '../../src/types/database';

export type ParsedPromoRule = {
  promoType: PromoType;
  promoMinUnits: number;
};

function normalizePromoText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extrae promociones multi-unidad (`3x2`, `2nd_50_pct`, `2nd_70_pct`)
 * a partir de descripciones promocionales reales de supermercados españoles.
 */
export function parsePromoText(
  text: string | null | undefined,
): ParsedPromoRule | null {
  if (!text || !text.trim()) {
    return null;
  }

  const normalized = normalizePromoText(text);

  if (
    /\b3\s*x\s*2\b/.test(normalized) ||
    /\blleva\s+3\s+paga\s+2\b/.test(normalized)
  ) {
    return { promoType: '3x2', promoMinUnits: 3 };
  }

  const mentionsSecondUnit =
    /\b(?:2[aªº]?|segunda)\s*(?:ud|uds|unidad|unidades)?\b/.test(normalized) ||
    /\ben\s+la\s+(?:2[aªº]?|segunda)\b/.test(normalized);

  if (mentionsSecondUnit) {
    if (/(?:-|\bal\s+)?70\s*%/.test(normalized)) {
      return { promoType: '2nd_70_pct', promoMinUnits: 2 };
    }
    if (/(?:-|\bal\s+)?50\s*%/.test(normalized)) {
      return { promoType: '2nd_50_pct', promoMinUnits: 2 };
    }
  }

  return null;
}

/**
 * Detecta si una descripción promocional corresponde a un precio exclusivo
 * de programa de fidelización o tarjeta de club.
 */
export function isClubLoyaltyText(text: string | null | undefined): boolean {
  if (!text || !text.trim()) {
    return false;
  }

  const normalized = normalizePromoText(text);
  return (
    /\bclub\s+dia\b/.test(normalized) ||
    /\bmundo\s+consum\b/.test(normalized) ||
    /\bcuenta\s+bm\b/.test(normalized) ||
    /\btarjeta\s+bm\b/.test(normalized) ||
    /\bclub\s+carrefour\b/.test(normalized) ||
    /\bsocios?\b/.test(normalized)
  );
}
