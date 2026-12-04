import type { UnitType } from '@/types/database';

/**
 * Cantidad neta normalizada a su unidad base (`kg`, `l` o `ud`).
 */
export type QuantityAndUnit = {
  quantity: number;
  unit: UnitType;
};

/**
 * Marcas blancas eliminadas del texto de búsqueda normalizado.
 */
export const WHITE_LABEL_BRANDS = [
  'el mercado',
  'bosque verde',
  'hacendado',
  'carrefour',
  'deliplus',
  'dia',
] as const;

type PackUnit =
  | 'kg'
  | 'gr'
  | 'g'
  | 'l'
  | 'ml'
  | 'cl'
  | 'ud'
  | 'uds'
  | 'unidades'
  | 'rollos'
  | 'capsulas';

const UNIT_FACTORS: Record<PackUnit, number> = {
  kg: 1,
  gr: 0.001,
  g: 0.001,
  l: 1,
  ml: 0.001,
  cl: 0.01,
  ud: 1,
  uds: 1,
  unidades: 1,
  rollos: 1,
  capsulas: 1,
};

const UNIT_BASE: Record<PackUnit, UnitType> = {
  kg: 'kg',
  gr: 'kg',
  g: 'kg',
  l: 'l',
  ml: 'l',
  cl: 'l',
  ud: 'ud',
  uds: 'ud',
  unidades: 'ud',
  rollos: 'ud',
  capsulas: 'ud',
};

const NUM_PART = '(?:\\d+(?:\\.\\d{3})+|\\d+(?:[.,]\\d+)?)';
const PACK_REGEX = new RegExp(
  `(\\d+)\\s*x\\s*(${NUM_PART})\\s*(kg|gr|g|l|ml|cl|uds|ud|unidades|rollos|capsulas)\\b`,
);
const WEIGHT_REGEX = new RegExp(`(${NUM_PART})\\s*(kg|gr|g)\\b`);
const VOLUME_REGEX = new RegExp(`(${NUM_PART})\\s*(l|ml|cl)\\b`);
const UNITS_REGEX = /(\d+(?:\.\d{3})*)\s*(ud|uds|unidades|rollos|capsulas)\b/;
const THOUSANDS_DOT_REGEX = /^[1-9]\d{0,2}(?:\.\d{3})+$/;
const NON_DIA_WHITE_LABEL_REGEX =
  /\b(?:el\s+mercado|bosque\s+verde|hacendado|carrefour|deliplus)\b/g;
const DIA_BRAND_OR_PHRASE_REGEX = /\b(del|de|al|cada)\s+dia\b|\bdia\b/g;

export function stripAccents(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function toNum(raw: string, unit?: PackUnit): number {
  if (
    unit &&
    (unit === 'g' ||
      unit === 'gr' ||
      unit === 'ml' ||
      unit === 'ud' ||
      unit === 'uds' ||
      unit === 'unidades' ||
      unit === 'rollos' ||
      unit === 'capsulas') &&
    THOUSANDS_DOT_REGEX.test(raw)
  ) {
    return Number(raw.replace(/\./g, ''));
  }
  return Number(raw.replace(',', '.'));
}

function buildResult(quantity: number, unit: UnitType): QuantityAndUnit | null {
  const rounded = round4(quantity);
  if (!Number.isFinite(rounded) || rounded <= 0) {
    return null;
  }
  return { quantity: rounded, unit };
}

/**
 * Extrae la cantidad neta y la unidad base (`kg`, `l`, `ud`) a partir del nombre
 * comercial de un producto. Prioriza formatos pack sobre formatos simples.
 */
export function extractQuantityAndUnit(rawName: string): QuantityAndUnit | null {
  const text = stripAccents(rawName).toLowerCase();

  const packMatch = PACK_REGEX.exec(text);
  if (packMatch) {
    const count = Number(packMatch[1]);
    const unitKey = packMatch[3] as PackUnit;
    const amount = toNum(packMatch[2], unitKey);
    return buildResult(count * amount * UNIT_FACTORS[unitKey], UNIT_BASE[unitKey]);
  }

  const weightMatch = WEIGHT_REGEX.exec(text);
  if (weightMatch) {
    const unitKey = weightMatch[2] as 'kg' | 'gr' | 'g';
    const amount = toNum(weightMatch[1], unitKey);
    return buildResult(amount * UNIT_FACTORS[unitKey], 'kg');
  }

  const volumeMatch = VOLUME_REGEX.exec(text);
  if (volumeMatch) {
    const unitKey = volumeMatch[2] as 'l' | 'ml' | 'cl';
    const amount = toNum(volumeMatch[1], unitKey);
    return buildResult(amount * UNIT_FACTORS[unitKey], 'l');
  }

  const unitsMatch = UNITS_REGEX.exec(text);
  if (unitsMatch) {
    const unitKey = unitsMatch[2] as 'ud' | 'uds' | 'unidades' | 'rollos' | 'capsulas';
    const amount = toNum(unitsMatch[1], unitKey);
    return buildResult(amount, 'ud');
  }

  return null;
}

/**
 * Calcula el precio unitario final priorizando el `officialUnitPrice` de la API
 * cuando es un número finito mayor que cero, o dividiendo el precio entre la
 * cantidad normalizada como respaldo.
 */
export function resolveUnitPrice(params: {
  price: number;
  officialUnitPrice?: number | null;
  quantity?: QuantityAndUnit | null;
}): number | null {
  const { price, officialUnitPrice, quantity } = params;

  if (
    typeof officialUnitPrice === 'number' &&
    Number.isFinite(officialUnitPrice) &&
    officialUnitPrice > 0
  ) {
    return officialUnitPrice;
  }

  if (
    quantity &&
    Number.isFinite(quantity.quantity) &&
    quantity.quantity > 0 &&
    Number.isFinite(price)
  ) {
    return round4(price / quantity.quantity);
  }

  return null;
}

/**
 * Normaliza códigos de unidad provenientes de APIs externas (ej. `L`, `KG`, `UD`)
 * al tipo interno `UnitType`.
 */
export function normalizeUnitType(
  format: string | null | undefined,
): UnitType | null {
  if (!format) {
    return null;
  }

  switch (format.trim().toLowerCase()) {
    case 'kg':
      return 'kg';
    case 'l':
      return 'l';
    case 'ud':
      return 'ud';
    default:
      return null;
  }
}

/**
 * Normaliza un nombre de producto para búsqueda: minúsculas, sin tildes,
 * sin marcas blancas y con espacios colapsados.
 */
export function normalizeSearchText(rawName: string): string {
  const withoutDiaBrand = rawName
    .toLowerCase()
    .replace(DIA_BRAND_OR_PHRASE_REGEX, (match, prep?: string) =>
      prep ? match : ' ',
    );

  return stripAccents(withoutDiaBrand)
    .replace(NON_DIA_WHITE_LABEL_REGEX, ' ')
    .replace(/[^a-z0-9.,\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
