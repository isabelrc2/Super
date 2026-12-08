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
  'el corte ingles selection',
  'asia green garden',
  'trattoria alfredo',
  'la cocina de aldi',
  'el corte ingles',
  'el cultivador',
  'finest bakery',
  'golden bridge',
  'bosque verde',
  'sal de plata',
  'chef select',
  'pleno sabor',
  'trader joes',
  'el mercado',
  'bm selecta',
  'crownfield',
  'moser roth',
  'sun snacks',
  'barissimo',
  'fin carre',
  'gelatelli',
  'grandessa',
  'hacendado',
  'ocean sea',
  'carrefour',
  'ahorramas',
  'realvalle',
  'la cocina',
  'solevita',
  'alipende',
  'lasencia',
  'deliplus',
  'hipercor',
  'el horno',
  'freshona',
  'bellarom',
  'floralys',
  'dentalux',
  'la tabla',
  'biscotto',
  'choceur',
  'alcampo',
  'milbona',
  'combino',
  'milsani',
  'gut bio',
  'vemondo',
  'maribel',
  'consum',
  'aliada',
  'auchan',
  'baresa',
  'alesto',
  'formil',
  'gutbio',
  'esselt',
  'tandil',
  'lacura',
  'sondey',
  'dulano',
  'doussy',
  'lupilu',
  'cachet',
  'lanta',
  'meque',
  'kania',
  'pikok',
  'pilos',
  'argus',
  'myvay',
  'romeo',
  'cien',
  'nixe',
  'lidl',
  'aldi',
  'dia',
  'bm',
  'w5',
] as const;

type WeightUnit = 'kg' | 'kilo' | 'kilos' | 'gr' | 'grs' | 'gramos' | 'g' | 'mg';
type VolumeUnit = 'l' | 'lt' | 'lts' | 'litro' | 'litros' | 'ml' | 'cl' | 'dl' | 'cc';
type CountUnit =
  | 'ud'
  | 'uds'
  | 'u'
  | 'unid'
  | 'unidad'
  | 'unidades'
  | 'rollo'
  | 'rollos'
  | 'capsula'
  | 'capsulas'
  | 'pastilla'
  | 'pastillas'
  | 'sobre'
  | 'sobres'
  | 'bolsa'
  | 'bolsas'
  | 'toallita'
  | 'toallitas'
  | 'panal'
  | 'panales'
  | 'compresa'
  | 'compresas'
  | 'tableta'
  | 'tabletas'
  | 'monodosis'
  | 'dosis'
  | 'ampolla'
  | 'ampollas'
  | 'pieza'
  | 'piezas'
  | 'huevos'
  | 'loncha'
  | 'lonchas'
  | 'filete'
  | 'filetes'
  | 'rodaja'
  | 'rodajas';

type PackUnit = WeightUnit | VolumeUnit | CountUnit;

const WEIGHT_FACTORS: Record<WeightUnit, number> = {
  kg: 1,
  kilo: 1,
  kilos: 1,
  gr: 0.001,
  grs: 0.001,
  gramos: 0.001,
  g: 0.001,
  mg: 0.000001,
};

const VOLUME_FACTORS: Record<VolumeUnit, number> = {
  l: 1,
  lt: 1,
  lts: 1,
  litro: 1,
  litros: 1,
  dl: 0.1,
  cl: 0.01,
  ml: 0.001,
  cc: 0.001,
};

const COUNT_UNITS: readonly CountUnit[] = [
  'unidades',
  'unidad',
  'unid',
  'uds',
  'ud',
  'u',
  'rollos',
  'rollo',
  'capsulas',
  'capsula',
  'pastillas',
  'pastilla',
  'sobres',
  'sobre',
  'bolsas',
  'bolsa',
  'toallitas',
  'toallita',
  'panales',
  'panal',
  'compresas',
  'compresa',
  'tabletas',
  'tableta',
  'monodosis',
  'dosis',
  'ampollas',
  'ampolla',
  'piezas',
  'pieza',
  'huevos',
  'lonchas',
  'loncha',
  'filetes',
  'filete',
  'rodajas',
  'rodaja',
];

const UNIT_FACTORS: Record<PackUnit, number> = {
  ...WEIGHT_FACTORS,
  ...VOLUME_FACTORS,
  ...(Object.fromEntries(COUNT_UNITS.map((u) => [u, 1])) as Record<
    CountUnit,
    number
  >),
};

const UNIT_BASE: Record<PackUnit, UnitType> = {
  kg: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  gr: 'kg',
  grs: 'kg',
  gramos: 'kg',
  g: 'kg',
  mg: 'kg',
  l: 'l',
  lt: 'l',
  lts: 'l',
  litro: 'l',
  litros: 'l',
  dl: 'l',
  cl: 'l',
  ml: 'l',
  cc: 'l',
  ...(Object.fromEntries(COUNT_UNITS.map((u) => [u, 'ud'])) as Record<
    CountUnit,
    UnitType
  >),
};

const THOUSANDS_ELIGIBLE_UNITS = new Set<PackUnit>([
  'g',
  'gr',
  'grs',
  'gramos',
  'mg',
  'ml',
  'cc',
  ...COUNT_UNITS,
]);

const WEIGHT_ALT = 'kilos|kilo|kg|gramos|grs|gr|mg|g';
const VOLUME_ALT = 'litros|litro|lts|lt|ml|cl|dl|cc|l';
const COUNT_ALT = COUNT_UNITS.join('|');
const ALL_PACK_ALT = `${WEIGHT_ALT}|${VOLUME_ALT}|${COUNT_ALT}`;

const NUM_PART = '(?:\\d+(?:\\.\\d{3})+|\\d+(?:[.,]\\d+)?)';

const PACK_REGEX = new RegExp(
  `(\\d+)\\s*(?:(?:uds?|unid|unidades|u)\\.?\\s*)?x\\s*(${NUM_PART})\\s*(${ALL_PACK_ALT})\\b`,
);
const MIXED_PACK_REGEX = new RegExp(
  `(?:(\\d+)\\s*x\\s*)?(${NUM_PART})\\s*(${WEIGHT_ALT}|${VOLUME_ALT})\\s*\\+\\s*(?:(\\d+)\\s*x\\s*)?(${NUM_PART})\\s*(${WEIGHT_ALT}|${VOLUME_ALT})\\b`,
);
const WEIGHT_REGEX = new RegExp(`(${NUM_PART})\\s*(${WEIGHT_ALT})\\b`);
const VOLUME_REGEX = new RegExp(`(${NUM_PART})\\s*(${VOLUME_ALT})\\b`);
const UNITS_REGEX = new RegExp(
  `(\\d+(?:\\.\\d{3})*)\\s*(${COUNT_ALT})\\b`,
);
const THOUSANDS_DOT_REGEX = /^[1-9]\d{0,2}(?:\.\d{3})+$/;
const NON_DIA_WHITE_LABEL_REGEX = new RegExp(
  `\\b(?:${WHITE_LABEL_BRANDS.filter((b) => b !== 'dia')
    .sort((a, b) => b.length - a.length)
    .map((b) => b.replace(/\s+/g, '\\s+'))
    .join('|')})\\b`,
  'g',
);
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
    THOUSANDS_ELIGIBLE_UNITS.has(unit) &&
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
 * comercial de un producto. Prioriza packs mixtos y packs sobre formatos simples.
 */
export function extractQuantityAndUnit(rawName: string): QuantityAndUnit | null {
  const text = stripAccents(rawName).toLowerCase();

  const mixedMatch = MIXED_PACK_REGEX.exec(text);
  if (mixedMatch) {
    const unit1 = mixedMatch[3] as WeightUnit | VolumeUnit;
    const unit2 = mixedMatch[6] as WeightUnit | VolumeUnit;
    if (UNIT_BASE[unit1] === UNIT_BASE[unit2]) {
      const count1 = mixedMatch[1] ? Number(mixedMatch[1]) : 1;
      const amount1 = toNum(mixedMatch[2], unit1);
      const count2 = mixedMatch[4] ? Number(mixedMatch[4]) : 1;
      const amount2 = toNum(mixedMatch[5], unit2);
      return buildResult(
        count1 * amount1 * UNIT_FACTORS[unit1] +
          count2 * amount2 * UNIT_FACTORS[unit2],
        UNIT_BASE[unit1],
      );
    }
  }

  const packMatch = PACK_REGEX.exec(text);
  if (packMatch) {
    const count = Number(packMatch[1]);
    const unitKey = packMatch[3] as PackUnit;
    const amount = toNum(packMatch[2], unitKey);
    return buildResult(count * amount * UNIT_FACTORS[unitKey], UNIT_BASE[unitKey]);
  }

  const weightMatch = WEIGHT_REGEX.exec(text);
  if (weightMatch) {
    const unitKey = weightMatch[2] as WeightUnit;
    const amount = toNum(weightMatch[1], unitKey);
    return buildResult(amount * UNIT_FACTORS[unitKey], 'kg');
  }

  const volumeMatch = VOLUME_REGEX.exec(text);
  if (volumeMatch) {
    const unitKey = volumeMatch[2] as VolumeUnit;
    const amount = toNum(volumeMatch[1], unitKey);
    return buildResult(amount * UNIT_FACTORS[unitKey], 'l');
  }

  const unitsMatch = UNITS_REGEX.exec(text);
  if (unitsMatch) {
    const unitKey = unitsMatch[2] as CountUnit;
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

  switch (
    stripAccents(format.trim().toLowerCase())
      .replace(/\.+$/, '')
      .replace(/^1\s+/, '')
  ) {
    case 'kg':
    case 'kilo':
    case 'kilos':
    case 'kilogramo':
    case 'kilogramos':
    case 'kg.peso esc':
    case 'kg. peso esc':
    case 'kg peso esc':
    case 'kilo peso esc':
    case 'kg p.e':
    case 'kg pe':
      return 'kg';
    case 'l':
    case 'lt':
    case 'lts':
    case 'litro':
    case 'litros':
      return 'l';
    case 'ud':
    case 'uds':
    case 'u':
    case 'unid':
    case 'unidad':
    case 'unidades':
    case 'capsula':
    case 'capsulas':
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
