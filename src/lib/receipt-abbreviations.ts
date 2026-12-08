import { inflateRawSync, inflateSync } from 'node:zlib';
import {
  extractQuantityAndUnit,
  stripAccents,
  type QuantityAndUnit,
} from '@/lib/normalizer';
import type { SupermarketSlug, UnitType } from '@/types/database';

export const MAX_PDF_INFLATED_STREAM_BYTES = 8 * 1024 * 1024;

export const SUPERMARKET_CATALOG_META: ReadonlyArray<{
  slug: SupermarketSlug;
  name: string;
}> = [
  { slug: 'mercadona', name: 'Mercadona' },
  { slug: 'dia', name: 'Dia' },
  { slug: 'bm', name: 'BM Supermercados' },
  { slug: 'ahorramas', name: 'Ahorramas' },
  { slug: 'consum', name: 'Consum' },
  { slug: 'carrefour', name: 'Carrefour' },
  { slug: 'alcampo', name: 'Alcampo' },
  { slug: 'eci', name: 'El Corte Inglés' },
  { slug: 'lidl', name: 'Lidl' },
  { slug: 'aldi', name: 'Aldi' },
] as const;

const VALID_SUPERMARKET_SLUGS = new Set<string>(
  SUPERMARKET_CATALOG_META.map((item) => item.slug),
);

export function isValidSupermarketSlug(
  value: string | null | undefined,
): value is SupermarketSlug {
  return Boolean(value && VALID_SUPERMARKET_SLUGS.has(value.trim().toLowerCase()));
}

export function normalizeSupermarketSlugInput(
  value: string | null | undefined,
): SupermarketSlug | null {
  if (!value || !value.trim()) {
    return null;
  }
  const clean = stripAccents(value.trim().toLowerCase()).replace(/[\s_]+/g, '-');
  if (VALID_SUPERMARKET_SLUGS.has(clean)) {
    return clean as SupermarketSlug;
  }
  switch (clean) {
    case 'el-corte-ingles':
    case 'elcorteingles':
    case 'hipercor':
    case 'supercor':
      return 'eci';
    case 'auchan':
      return 'alcampo';
    case 'bm-supermercados':
    case 'uvesco':
      return 'bm';
    default:
      return null;
  }
}

export function getSupermarketNameBySlug(slug: string): string {
  const found = SUPERMARKET_CATALOG_META.find(
    (item) => item.slug === slug.trim().toLowerCase(),
  );
  return found?.name ?? slug;
}

export type ExpandedReceiptProduct = {
  expandedName: string;
  detectedBrand: string | null;
  packSizeText: string | null;
  quantityAndUnit: QuantityAndUnit | null;
};

export type ParsedReceiptItem = {
  lineNumber: number;
  rawLine: string;
  rawDescription: string;
  expandedName: string;
  detectedBrand: string | null;
  ean: string | null;
  packSizeText: string | null;
  netQuantity: number | null;
  unitType: UnitType | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  loyaltyPrice: number | null;
  loyaltyDiscountTotal: number | null;
  isWeighted: boolean;
};

export type ParsedReceiptDocument = {
  supermarketSlug: SupermarketSlug | null;
  postalCode: string | null;
  purchaseDate: string | null;
  items: ParsedReceiptItem[];
  skippedLines: number;
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function parseSpanishAmount(raw: string): number | null {
  const cleaned = raw
    .trim()
    .replace(/€/g, '')
    .replace(/\s+/g, '')
    .replace(',', '.');
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function formatPackSizeFromQuantity(q: QuantityAndUnit | null): string | null {
  if (!q || !Number.isFinite(q.quantity) || q.quantity <= 0) {
    return null;
  }
  if (q.unit === 'kg') {
    return q.quantity < 1
      ? `${Math.round(q.quantity * 1000 * 10) / 10} g`
      : `${q.quantity} kg`;
  }
  if (q.unit === 'l') {
    return q.quantity < 1
      ? `${Math.round(q.quantity * 1000)} ml`
      : `${q.quantity} L`;
  }
  return `${Math.round(q.quantity)} ud`;
}

/**
 * Detecta la cadena de supermercado a partir de cabeceras, NIF/CIF o dominios
 * habituales de tickets digitales y físicos españoles.
 */
export function detectReceiptSupermarket(text: string): SupermarketSlug | null {
  if (!text || !text.trim()) {
    return null;
  }
  const normalized = stripAccents(text).toUpperCase();

  const rules: Array<{ slug: SupermarketSlug; patterns: RegExp[] }> = [
    {
      slug: 'lidl',
      patterns: [
        /\bLIDL\s+SUPERMERCADOS\b/,
        /\bLIDL\s+PLUS\b/,
        /\bLIDL\.ES\b/,
        /\bA[-\s]?60195278\b/,
        /\bLIDL\b/,
      ],
    },
    {
      slug: 'aldi',
      patterns: [
        /\bALDI\s+SUPERMERCADOS\b/,
        /\bALDI\.ES\b/,
        /\bB[-\s]?62791561\b/,
        /\bALDI\b/,
      ],
    },
    {
      slug: 'carrefour',
      patterns: [
        /\bCENTROS\s+COMERCIALES\s+CARREFOUR\b/,
        /\bMI\s+CARREFOUR\b/,
        /\bEL\s+CLUB\s+CARREFOUR\b/,
        /\bCARREFOUR\s+(?:EXPRESS|MARKET|BIO)\b/,
        /\bCARREFOUR\.ES\b/,
        /\bA[-\s]?28425270\b/,
        /\bCARREFOUR\b/,
      ],
    },
    {
      slug: 'alcampo',
      patterns: [
        /\bALCAMPO\b/,
        /\bAUCHAN\b/,
        /\bCLUB\s+ALCAMPO\b/,
        /\bALCAMPO\.ES\b/,
        /\bA[-\s]?28581882\b/,
      ],
    },
    {
      slug: 'eci',
      patterns: [
        /\bEL\s+CORTE\s+INGLES\b/,
        /\bHIPERCOR\b/,
        /\bSUPERCOR\b/,
        /\bELCORTEINGLES\.ES\b/,
        /\bA[-\s]?28017895\b/,
      ],
    },
    {
      slug: 'mercadona',
      patterns: [/\bMERCADONA\b/, /\bA[-\s]?46103834\b/],
    },
    {
      slug: 'dia',
      patterns: [
        /\bDISTRIBUIDORA\s+INTERNACIONAL\s+DE\s+ALIMENTACION\b/,
        /\bCLUB\s+DIA\b/,
        /\bDIA\.ES\b/,
        /\bA[-\s]?28164754\b/,
        /\bSUPERMERCADOS\s+DIA\b/,
      ],
    },
    {
      slug: 'consum',
      patterns: [
        /\bCONSUM\s+S\.?\s*COOP\b/,
        /\bMUNDO\s+CONSUM\b/,
        /\bCONSUM\.ES\b/,
        /\bF[-\s]?46078986\b/,
        /\bCONSUM\b/,
      ],
    },
    {
      slug: 'bm',
      patterns: [/\bBM\s+SUPERMERCADOS\b/, /\bUVESCO\b/, /\bCUENTA\s+BM\b/],
    },
    {
      slug: 'ahorramas',
      patterns: [/\bAHORRAMAS\b/, /\bA[-\s]?28600278\b/],
    },
  ];

  for (const rule of rules) {
    if (rule.patterns.some((re) => re.test(normalized))) {
      return rule.slug;
    }
  }
  return null;
}

/**
 * Extrae el código postal español (01000..52999) de la cabecera de un ticket.
 */
export function extractReceiptPostalCode(text: string): string | null {
  if (!text) {
    return null;
  }

  const lines = text.split(/\r?\n/).slice(0, 25);
  const header = lines.join('\n');

  // Prioridad 1: etiqueta explícita CP / C.P.
  const explicitMatch = /\bC\.?\s*P\.?\s*[:\-]?\s*((?:0[1-9]|[1-4]\d|5[0-2])\d{3})\b/i.exec(
    header,
  );
  if (explicitMatch?.[1]) {
    return explicitMatch[1];
  }

  // Prioridad 2: CP seguido de ciudad/provincia (ej. "28010 MADRID")
  const cityMatch = /\b((?:0[1-9]|[1-4]\d|5[0-2])\d{3})\s+[A-ZÁÉÍÓÚÑ]{3,}/i.exec(
    header,
  );
  if (cityMatch?.[1]) {
    return cityMatch[1];
  }

  return null;
}

/**
 * Extrae la fecha de compra de un ticket y la normaliza a `YYYY-MM-DD`.
 */
export function extractReceiptPurchaseDate(text: string): string | null {
  if (!text) {
    return null;
  }

  // Formato ISO YYYY-MM-DD
  const isoMatch = /\b(20\d{2})[-/](0[1-9]|1[0-2])[-/](0[1-9]|[12]\d|3[01])\b/.exec(
    text,
  );
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  // Formato español DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY o DD/MM/YY
  const esMatch =
    /\b(0[1-9]|[12]\d|3[01])[/.-](0[1-9]|1[0-2])[/.-](20\d{2}|\d{2})\b/.exec(text);
  if (esMatch) {
    const day = esMatch[1]!;
    const month = esMatch[2]!;
    const rawYear = esMatch[3]!;
    const year = rawYear.length === 2 ? `20${rawYear}` : rawYear;
    const yearNum = Number(year);
    if (yearNum >= 2020 && yearNum <= 2035) {
      return `${year}-${month}-${day}`;
    }
  }

  return null;
}

const PHRASE_EXPANSIONS: ReadonlyArray<[RegExp, string]> = [
  [/\bAC\.?\s*OLIV\.?\s*VIRG\.?\s*EXT\.?\b/gi, 'aceite de oliva virgen extra'],
  [/\bACEIT\.?\s*OLIV\.?\s*V\.?\s*EXT\.?\b/gi, 'aceite de oliva virgen extra'],
  [/\bAOVE\b/gi, 'aceite de oliva virgen extra'],
  [/\bAC\.?\s*OLIV\.?\s*VIRG\.?\b/gi, 'aceite de oliva virgen'],
  [/\bAOV\b/gi, 'aceite de oliva virgen'],
  [/\bAC\.?\s*GIRASOL\b/gi, 'aceite de girasol'],
  [/\bACEIT\.?\s*GIRAS\.?\b/gi, 'aceite de girasol'],
  [/\bS\s*\/\s*LACT(?:OSA)?\.?\b/gi, 'sin lactosa'],
  [/\bSIN\s+LACT\.?\b/gi, 'sin lactosa'],
  [/\bS\s*\/\s*GLUT(?:EN)?\.?\b/gi, 'sin gluten'],
  [/\bSIN\s+GLUT\.?\b/gi, 'sin gluten'],
  [/\bS\s*\/\s*AZ(?:UC(?:AR)?)?\.?\b/gi, 'sin azúcar'],
  [/\b0%\s*AZ(?:UC)?\.?\b/gi, '0% azúcar'],
  [/\bS\s*\/\s*CAFEINA\b/gi, 'sin cafeína'],
  [/\bP\.?\s*MOLDE\b/gi, 'pan de molde'],
  [/\bPAN\s+MOLD\.?\b/gi, 'pan de molde'],
  [/\bPAP\.?\s*HIG(?:IEN)?\.?\b/gi, 'papel higiénico'],
  [/\bP\.?\s*HIGIEN\.?\b/gi, 'papel higiénico'],
  [/\bDET\.?\s*LIQ\.?\b/gi, 'detergente líquido'],
  [/\bAG\.?\s*MIN\.?\b/gi, 'agua mineral'],
  [/\bCHEF\s+SEL\.?\b/gi, 'Chef Select'],
  [/\bBOSQ\.?\s*VERD\.?\b/gi, 'Bosque Verde'],
  [/\bLA\s+COCINA\s+DE\s+ALDI\b/gi, 'La Cocina de Aldi'],
  [/\bSAL\s+DE\s+PLATA\b/gi, 'Sal de Plata'],
  [/\bEL\s+HORNO\b/gi, 'El Horno'],
  [/\bEL\s+CULTIVADOR\b/gi, 'El Cultivador'],
  [/\bMOSER\s+ROTH\b/gi, 'Moser Roth'],
  [/\bGUT\s+BIO\b/gi, 'GutBio'],
  [/\bATUN\s+CL\.?\b/gi, 'atún claro'],
  [/\bP4\b/gi, '4 ud'],
  [/\bP6\b/gi, '6 ud'],
  [/\bP12\b/gi, '12 ud'],
];

const BRAND_CANONICAL_MAP: ReadonlyArray<{ pattern: RegExp; canonical: string }> = [
  { pattern: /\bMILBONA\b/i, canonical: 'Milbona' },
  { pattern: /\bREALVALLE\b/i, canonical: 'Realvalle' },
  { pattern: /\bBARESA\b/i, canonical: 'Baresa' },
  { pattern: /\bALESTO\b/i, canonical: 'Alesto' },
  { pattern: /\bCHEF\s+SELECT\b/i, canonical: 'Chef Select' },
  { pattern: /\bSOLEVITA\b/i, canonical: 'Solevita' },
  { pattern: /\bCOMBINO\b/i, canonical: 'Combino' },
  { pattern: /\bCROWNFIELD\b/i, canonical: 'Crownfield' },
  { pattern: /\bGELATELLI\b/i, canonical: 'Gelatelli' },
  { pattern: /\bVEMONDO\b/i, canonical: 'Vemondo' },
  { pattern: /\bFRESHONA\b/i, canonical: 'Freshona' },
  { pattern: /\bBELLAROM\b/i, canonical: 'Bellarom' },
  { pattern: /\bCIEN\b/i, canonical: 'Cien' },
  { pattern: /\bFORMIL\b/i, canonical: 'Formil' },
  { pattern: /\bW5\b/i, canonical: 'W5' },
  { pattern: /\bMILSANI\b/i, canonical: 'Milsani' },
  { pattern: /\bGUTBIO\b/i, canonical: 'GutBio' },
  { pattern: /\bLA\s+COCINA(?:\s+DE\s+ALDI)?\b/i, canonical: 'La Cocina' },
  { pattern: /\bEL\s+HORNO\b/i, canonical: 'El Horno' },
  { pattern: /\bEL\s+CULTIVADOR\b/i, canonical: 'El Cultivador' },
  { pattern: /\bBARISSIMO\b/i, canonical: 'Barissimo' },
  { pattern: /\bSAL\s+DE\s+PLATA\b/i, canonical: 'Sal de Plata' },
  { pattern: /\bMOSER\s+ROTH\b/i, canonical: 'Moser Roth' },
  { pattern: /\bTANDIL\b/i, canonical: 'Tandil' },
  { pattern: /\bLACURA\b/i, canonical: 'Lacura' },
  { pattern: /\bESSELT\b/i, canonical: 'Esselt' },
  { pattern: /\b(?:CARREFOUR|CARREF|CRF)\b/i, canonical: 'Carrefour' },
  { pattern: /\b(?:ALCAMPO|ALCAMP|AUCHAN)\b/i, canonical: 'Alcampo' },
  { pattern: /\b(?:HACENDADO|HACEND)\b/i, canonical: 'Hacendado' },
  { pattern: /\bBOSQUE\s+VERDE\b/i, canonical: 'Bosque Verde' },
  { pattern: /\b(?:DELIPLUS|DELIPL)\b/i, canonical: 'Deliplus' },
  { pattern: /\b(?:ALIPENDE|ALIPEND)\b/i, canonical: 'Alipende' },
  { pattern: /\bHIPERCOR\b/i, canonical: 'Hipercor' },
  { pattern: /\bALIADA\b/i, canonical: 'Aliada' },
  { pattern: /\bCONSUM\b/i, canonical: 'Consum' },
  { pattern: /\bACTIVIA\b/i, canonical: 'Activia' },
  { pattern: /\bASTURIANA\b/i, canonical: 'Asturiana' },
  { pattern: /\bPASCUAL\b/i, canonical: 'Pascual' },
  { pattern: /\bDANONE\b/i, canonical: 'Danone' },
  { pattern: /\bGALLO\b/i, canonical: 'Gallo' },
  { pattern: /\bORLANDO\b/i, canonical: 'Orlando' },
  { pattern: /\bMARCILLA\b/i, canonical: 'Marcilla' },
  { pattern: /\bNESCAFE\b/i, canonical: 'Nescafé' },
  { pattern: /\bCOCA[-\s]?COLA\b/i, canonical: 'Coca-Cola' },
  { pattern: /\bMAHOU\b/i, canonical: 'Mahou' },
  { pattern: /\bEL\s+AGUILA\b/i, canonical: 'El Águila' },
];

const TOKEN_ABBREVIATIONS: Record<string, string> = {
  lech: 'leche',
  ent: 'entera',
  semi: 'semidesnatada',
  semid: 'semidesnatada',
  semidesn: 'semidesnatada',
  desn: 'desnatada',
  desnat: 'desnatada',
  yog: 'yogur',
  grieg: 'griego',
  nat: 'natural',
  mant: 'mantequilla',
  manteq: 'mantequilla',
  marg: 'margarina',
  ques: 'queso',
  lonch: 'lonchas',
  rall: 'rallado',
  fresc: 'fresco',
  curad: 'curado',
  semicur: 'semicurado',
  huev: 'huevos',
  camp: 'camperos',
  pech: 'pechuga',
  poll: 'pollo',
  pav: 'pavo',
  jam: 'jamón',
  coc: 'cocido',
  serr: 'serrano',
  iber: 'ibérico',
  salch: 'salchichas',
  hamb: 'hamburguesa',
  atun: 'atún',
  tom: 'tomate',
  frit: 'frito',
  trit: 'triturado',
  macarr: 'macarrones',
  espag: 'espaguetis',
  garb: 'garbanzos',
  lent: 'lentejas',
  alub: 'alubias',
  arr: 'arroz',
  red: 'redondo',
  int: 'integral',
  integ: 'integral',
  gall: 'galletas',
  choc: 'chocolate',
  caf: 'café',
  mol: 'molido',
  caps: 'cápsulas',
  desc: 'descafeinado',
  descaf: 'descafeinado',
  zum: 'zumo',
  nar: 'naranja',
  naranj: 'naranja',
  manz: 'manzana',
  plat: 'plátano',
  pat: 'patata',
  ceb: 'cebolla',
  zanah: 'zanahoria',
  aguac: 'aguacate',
  cerv: 'cerveza',
  refr: 'refresco',
  lavavaj: 'lavavajillas',
  suaviz: 'suavizante',
  pina: 'piña',
  carref: 'Carrefour',
  crf: 'Carrefour',
  alcamp: 'Alcampo',
  hacend: 'Hacendado',
  delipl: 'Deliplus',
  alipend: 'Alipende',
};

function normalizeCompactPackSizes(text: string): string {
  return (
    text
      // Packs compactos: 6X1L, 4X125G, 3X80GR, 6X33CL
      .replace(
        /\b(\d+)\s*[xX]\s*(\d+(?:[.,]\d+)?)\s*(KG|GR|G|ML|CL|DL|L|UD|UDS|CAPS)\b/gi,
        (_m, count: string, amount: string, unit: string) => {
          const u = unit.toLowerCase();
          const prettyUnit =
            u === 'l'
              ? 'L'
              : u === 'gr'
                ? 'g'
                : u === 'uds'
                  ? 'ud'
                  : u === 'caps'
                    ? 'cápsulas'
                    : u;
          return `${count} x ${amount} ${prettyUnit}`;
        },
      )
      // Formatos simples pegados: 1L, 1,5L, 500G, 250GR, 33CL, 750ML, 12UD
      .replace(
        /\b(\d+(?:[.,]\d+)?)\s*(KG|GR|G|ML|CL|DL|L|UD|UDS|CAPS)\b/gi,
        (_m, amount: string, unit: string) => {
          const u = unit.toLowerCase();
          const prettyUnit =
            u === 'l'
              ? 'L'
              : u === 'gr'
                ? 'g'
                : u === 'uds'
                  ? 'ud'
                  : u === 'caps'
                    ? 'cápsulas'
                    : u;
          return `${amount} ${prettyUnit}`;
        },
      )
  );
}

/**
 * Expande abreviaturas habituales de caja española (Lidl, Aldi, Carrefour, Alcampo, ECI...)
 * preservando formato/cantidad y detectando marca comercial o marca blanca.
 */
export function expandReceiptAbbreviation(
  rawDescription: string,
  _supermarketSlug?: SupermarketSlug | string | null,
): ExpandedReceiptProduct {
  let working = rawDescription
    .replace(/\t+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!working) {
    return {
      expandedName: '',
      detectedBrand: null,
      packSizeText: null,
      quantityAndUnit: null,
    };
  }

  // 1. Separar y normalizar cantidades pegadas (1L, 500G, 4X125G, 33CL) antes de expandir tokens
  working = normalizeCompactPackSizes(working);

  // 2. Expansiones de frases compuestas y siglas conocidas
  for (const [pattern, replacement] of PHRASE_EXPANSIONS) {
    working = working.replace(pattern, replacement);
  }

  // 3. Expansión por token
  const rawTokens = working.split(/\s+/).filter(Boolean);
  const expandedTokens = rawTokens.map((token) => {
    // Mantener unidades/números intactos
    if (/^\d+(?:[.,]\d+)?$/.test(token) || /^(?:L|kg|g|ml|cl|dl|ud|x)$/i.test(token)) {
      return token === 'l' ? 'L' : token;
    }

    const stripped = stripAccents(token.replace(/\.+$/, '')).toLowerCase();
    const mapped = TOKEN_ABBREVIATIONS[stripped];
    if (mapped) {
      return mapped;
    }

    // Si el token original estaba todo en mayúsculas, bajarlo a minúsculas para luego capitalizar bien
    if (token === token.toUpperCase() && /[A-ZÁÉÍÓÚÑ]/.test(token)) {
      return token.toLowerCase();
    }

    return token;
  });

  let expandedName = expandedTokens.join(' ').replace(/\s+/g, ' ').trim();

  // 4. Detectar y restaurar capitalización de marcas conocidas
  let detectedBrand: string | null = null;
  for (const brandEntry of BRAND_CANONICAL_MAP) {
    if (brandEntry.pattern.test(expandedName)) {
      if (!detectedBrand) {
        detectedBrand = brandEntry.canonical;
      }
      expandedName = expandedName.replace(brandEntry.pattern, brandEntry.canonical);
    }
  }

  // Capitalizar primera letra de la descripción final
  if (expandedName.length > 0) {
    expandedName = expandedName.charAt(0).toUpperCase() + expandedName.slice(1);
  }

  const quantityAndUnit = extractQuantityAndUnit(expandedName);
  const packSizeText = formatPackSizeFromQuantity(quantityAndUnit);

  return {
    expandedName,
    detectedBrand,
    packSizeText,
    quantityAndUnit,
  };
}

const NON_ITEM_LINE_PATTERNS: ReadonlyArray<RegExp> = [
  /^\s*(?:SUB\s*TOTAL|TOTAL\b|TOTAL\s+A\s+PAGAR|IMPORTE\s+TOTAL|A\s+PAGAR)\b/i,
  /^\s*(?:TARJETA|VISA|MASTERCARD|MAESTRO|DEBITO|CREDITO|EFECTIVO|CAMBIO|ENTREGADO|PAGO\s+CON|CONTACTLESS)\b/i,
  /^\s*(?:IVA|BASE\s+IMP|CUOTA|TIPO\s+IVA|DESGLOSE\s+IVA|BI\s+\d)/i,
  /^\s*(?:NIF|CIF|C\.I\.F|N\.I\.F|TEL(?:EFONO)?\.?|TLF\.?|FAX)\b/i,
  /^\s*(?:FACTURA\s+SIMPLIFICADA|TICKET\s+N|N[º°]\s*TICKET|CAJA\s+\d|CAJERO|OPERADOR|TIENDA\s+\d|FECHA\s*:|HORA\s*:)\b/i,
  /^\s*(?:GRACIAS\s+POR|VUELVA\s+PRONTO|CONSERVE\s+SU|ATENCION\s+AL\s+CLIENTE|AHORRO\s+TOTAL|TOTAL\s+AHORRO|TOTAL\s+DESCUENTOS)\b/i,
  /^\s*(?:DESCRIPCION|ARTICULO|PRODUCTO|CANT\.?\s+PRECIO|UD\.?\s+DESCRIPCION|UDS?\s+PRECIO)\b/i,
  /^\s*(?:AID\s*:|ARC\s*:|AUT\.?\s*:|COMERCIO\s*:|TERMINAL\s*:|OPERACION\s*:)\b/i,
  /^\s*[-=*_#]{3,}\s*$/,
];

const LOYALTY_DISCOUNT_LINE_REGEX =
  /^\s*(?:DTO\.?|DESCUENTO|CUP[OÓ]N|AHORRO|PROMO)\s+(?:LIDL\s+PLUS|CLUB(?:\s+\w+)?|MI\s+CARREFOUR|MUNDO\s+CONSUM|TARJETA\s+\w+|SOCIO|FIDELIDAD)?[^-\d]*?(-?\d+[.,]\d{2})\s*€?\s*[A-Z*]?\s*$/i;

const GENERIC_NEGATIVE_DISCOUNT_REGEX =
  /^\s*(?:DTO\.?|DESCUENTO|CUP[OÓ]N|PROMO)[^-\d]*?(-\d+[.,]\d{2})\s*€?\s*[A-Z*]?\s*$/i;

function isNonItemLine(line: string): boolean {
  return NON_ITEM_LINE_PATTERNS.some((pattern) => pattern.test(line));
}

function stripLeadingEan(raw: string): { ean: string | null; rest: string } {
  const match = /^\s*(\d{8,14})\s+(.+)$/.exec(raw);
  if (match?.[1] && match[2]) {
    return { ean: match[1], rest: match[2].trim() };
  }
  return { ean: null, rest: raw.trim() };
}

function buildParsedItem(params: {
  lineNumber: number;
  rawLine: string;
  rawDescription: string;
  ean: string | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  isWeighted: boolean;
  supermarketSlug: SupermarketSlug | null;
}): ParsedReceiptItem | null {
  const cleanDesc = params.rawDescription
    .replace(/\s+[A-Z*]$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleanDesc.length < 2 || !/[a-záéíóúñ]/i.test(cleanDesc)) {
    return null;
  }
  if (!Number.isFinite(params.unitPrice) || params.unitPrice <= 0) {
    return null;
  }

  const expanded = expandReceiptAbbreviation(cleanDesc, params.supermarketSlug);
  let expandedName = expanded.expandedName;
  let netQuantity = expanded.quantityAndUnit?.quantity ?? null;
  let unitType: UnitType | null = expanded.quantityAndUnit?.unit ?? null;
  let packSizeText = expanded.packSizeText;

  // En productos vendidos a granel al peso ("0,850 kg x 1,99 €/kg = 1,69"),
  // el precio comparable es el €/kg (1,99 €) con formato de referencia "1 kg".
  if (params.isWeighted) {
    netQuantity = 1;
    unitType = 'kg';
    packSizeText = '1 kg';
    if (!/\b1\s*kg\b/i.test(expandedName)) {
      expandedName = `${expandedName} 1 kg`;
    }
  }

  return {
    lineNumber: params.lineNumber,
    rawLine: params.rawLine.trim(),
    rawDescription: cleanDesc,
    expandedName,
    detectedBrand: expanded.detectedBrand,
    ean: params.ean,
    packSizeText,
    netQuantity,
    unitType,
    quantity: params.quantity,
    unitPrice: round2(params.unitPrice),
    lineTotal: round2(params.lineTotal),
    loyaltyPrice: null,
    loyaltyDiscountTotal: null,
    isWeighted: params.isWeighted,
  };
}

/**
 * Parsea texto plano de tickets digitales españoles (*Lidl Plus*, *Mi Carrefour*,
 * *App Alcampo*, *El Corte Inglés*, *Aldi*, *Mercadona*) en líneas normalizadas.
 */
export function parseReceiptText(
  rawText: string,
  options: { supermarketSlugHint?: SupermarketSlug | null } = {},
): ParsedReceiptDocument {
  const supermarketSlug =
    options.supermarketSlugHint ?? detectReceiptSupermarket(rawText);
  const postalCode = extractReceiptPostalCode(rawText);
  const purchaseDate = extractReceiptPurchaseDate(rawText);

  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  const items: ParsedReceiptItem[] = [];
  let skippedLines = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim() ?? '';
    if (!line) {
      continue;
    }

    // 1. Sub-línea de descuento club / Lidl Plus aplicable al producto inmediatamente anterior
    const loyaltyMatch =
      LOYALTY_DISCOUNT_LINE_REGEX.exec(line) ??
      GENERIC_NEGATIVE_DISCOUNT_REGEX.exec(line);
    if (loyaltyMatch?.[1]) {
      const discountAmount = parseSpanishAmount(loyaltyMatch[1]);
      const prev = items[items.length - 1];
      if (prev && discountAmount !== null && discountAmount !== 0) {
        const absDiscount = Math.abs(discountAmount);
        const perUnitDiscount =
          prev.isWeighted || prev.quantity <= 1
            ? absDiscount
            : absDiscount / prev.quantity;
        const candidateLoyalty = round2(prev.unitPrice - perUnitDiscount);
        if (candidateLoyalty > 0 && candidateLoyalty < prev.unitPrice) {
          prev.loyaltyPrice = candidateLoyalty;
          prev.loyaltyDiscountTotal = round2(
            (prev.loyaltyDiscountTotal ?? 0) + absDiscount,
          );
        }
      }
      continue;
    }

    if (isNonItemLine(line)) {
      skippedLines += 1;
      continue;
    }

    const { ean, rest } = stripLeadingEan(line);

    // 2. Línea única con cantidad x precio unitario + total:
    //    Ej: "LECHE ENT MILBONA 1L   6 x 0,91   5,46 B"
    const inlineMultiMatch =
      /^(.+?)\s+(\d+)\s*[xX×]\s*(\d+[.,]\d{2})\s*€?\s+(\d+[.,]\d{2})\s*€?\s*[A-Z*]?\s*$/.exec(
        rest,
      );
    if (inlineMultiMatch) {
      const qty = Number(inlineMultiMatch[2]);
      const unitPrice = parseSpanishAmount(inlineMultiMatch[3]!);
      const lineTotal = parseSpanishAmount(inlineMultiMatch[4]!);
      if (qty >= 1 && unitPrice !== null && lineTotal !== null) {
        const item = buildParsedItem({
          lineNumber: i + 1,
          rawLine: line,
          rawDescription: inlineMultiMatch[1]!,
          ean,
          quantity: qty,
          unitPrice,
          lineTotal,
          isWeighted: false,
          supermarketSlug,
        });
        if (item) {
          items.push(item);
          continue;
        }
      }
    }

    // 3. Línea única estilo Mercadona: "2 LECHE ENTERA HACENDADO 1L  0,95  1,90"
    const leadingQtyTwoPricesMatch =
      /^(\d{1,2})\s+([A-ZÁÉÍÓÚÑ].+?)\s+(\d+[.,]\d{2})\s*€?\s+(\d+[.,]\d{2})\s*€?\s*[A-Z*]?\s*$/.exec(
        rest,
      );
    if (leadingQtyTwoPricesMatch) {
      const qty = Number(leadingQtyTwoPricesMatch[1]);
      const unitPrice = parseSpanishAmount(leadingQtyTwoPricesMatch[3]!);
      const lineTotal = parseSpanishAmount(leadingQtyTwoPricesMatch[4]!);
      if (qty >= 1 && unitPrice !== null && lineTotal !== null) {
        const item = buildParsedItem({
          lineNumber: i + 1,
          rawLine: line,
          rawDescription: leadingQtyTwoPricesMatch[2]!,
          ean,
          quantity: qty,
          unitPrice,
          lineTotal,
          isWeighted: false,
          supermarketSlug,
        });
        if (item) {
          items.push(item);
          continue;
        }
      }
    }

    // 4. Línea única con peso inline: "PLATANO CANARIO  0,850 kg x 1,99 €/kg  1,69"
    const inlineWeightMatch =
      /^(.+?)\s+(\d+[.,]\d{1,3})\s*kg\s*[xX×]\s*(\d+[.,]\d{2})\s*(?:€\/kg|EUR\/kg)?\s+(\d+[.,]\d{2})\s*€?\s*[A-Z*]?\s*$/i.exec(
        rest,
      );
    if (inlineWeightMatch) {
      const weightKg = parseSpanishAmount(inlineWeightMatch[2]!);
      const pricePerKg = parseSpanishAmount(inlineWeightMatch[3]!);
      const lineTotal = parseSpanishAmount(inlineWeightMatch[4]!);
      if (weightKg !== null && pricePerKg !== null && lineTotal !== null) {
        const item = buildParsedItem({
          lineNumber: i + 1,
          rawLine: line,
          rawDescription: inlineWeightMatch[1]!,
          ean,
          quantity: 1,
          unitPrice: pricePerKg,
          lineTotal,
          isWeighted: true,
          supermarketSlug,
        });
        if (item) {
          items.push(item);
          continue;
        }
      }
    }

    // 5. Línea doble: descripción en línea actual + sub-línea de cantidad o peso en línea siguiente
    //    Ej Lidl Plus:
    //    "LECHE ENT MILBONA 1L"
    //    "  6 x 0,91   5,46 B"
    //    o:
    //    "PLATANO CANARIO"
    //    "  0,850 kg x 1,99 €/kg   1,69 B"
    const nextLine = lines[i + 1]?.trim() ?? '';
    if (nextLine && !/\d+[.,]\d{2}\s*€?\s*[A-Z*]?\s*$/.test(rest)) {
      const nextWeightMatch =
        /^(\d+[.,]\d{1,3})\s*kg\s*[xX×]\s*(\d+[.,]\d{2})\s*(?:€\/kg|EUR\/kg)?\s+(\d+[.,]\d{2})\s*€?\s*[A-Z*]?\s*$/i.exec(
          nextLine,
        );
      if (nextWeightMatch) {
        const pricePerKg = parseSpanishAmount(nextWeightMatch[2]!);
        const lineTotal = parseSpanishAmount(nextWeightMatch[3]!);
        if (pricePerKg !== null && lineTotal !== null) {
          const item = buildParsedItem({
            lineNumber: i + 1,
            rawLine: `${line} | ${nextLine}`,
            rawDescription: rest,
            ean,
            quantity: 1,
            unitPrice: pricePerKg,
            lineTotal,
            isWeighted: true,
            supermarketSlug,
          });
          if (item) {
            items.push(item);
            i += 1;
            continue;
          }
        }
      }

      const nextMultiMatch =
        /^(\d+)\s*(?:uds?|unid\.?)?\s*[xX×]\s*(\d+[.,]\d{2})\s*€?\s+(\d+[.,]\d{2})\s*€?\s*[A-Z*]?\s*$/i.exec(
          nextLine,
        );
      if (nextMultiMatch) {
        const qty = Number(nextMultiMatch[1]);
        const unitPrice = parseSpanishAmount(nextMultiMatch[2]!);
        const lineTotal = parseSpanishAmount(nextMultiMatch[3]!);
        if (qty >= 1 && unitPrice !== null && lineTotal !== null) {
          const item = buildParsedItem({
            lineNumber: i + 1,
            rawLine: `${line} | ${nextLine}`,
            rawDescription: rest,
            ean,
            quantity: qty,
            unitPrice,
            lineTotal,
            isWeighted: false,
            supermarketSlug,
          });
          if (item) {
            items.push(item);
            i += 1;
            continue;
          }
        }
      }
    }

    // 6. Línea simple: descripción + precio final (con IVA letra opcional al final)
    //    Ej: "AOVE ALMAZARA 1L   6,45 B" o "1 YOGUR GRIEGO NAT 4X125G  1,35"
    const singleLineMatch =
      /^(?:(\d{1,2})\s+)?(.+?)\s+(\d+[.,]\d{2})\s*€?\s*[A-Z*]?\s*$/.exec(rest);
    if (singleLineMatch) {
      const qty = singleLineMatch[1] ? Number(singleLineMatch[1]) : 1;
      const lineTotal = parseSpanishAmount(singleLineMatch[3]!);
      if (qty >= 1 && lineTotal !== null && lineTotal > 0) {
        const unitPrice = qty > 1 ? round2(lineTotal / qty) : lineTotal;
        const item = buildParsedItem({
          lineNumber: i + 1,
          rawLine: line,
          rawDescription: singleLineMatch[2]!,
          ean,
          quantity: qty,
          unitPrice,
          lineTotal,
          isWeighted: false,
          supermarketSlug,
        });
        if (item) {
          items.push(item);
          continue;
        }
      }
    }

    skippedLines += 1;
  }

  return {
    supermarketSlug,
    postalCode,
    purchaseDate,
    items,
    skippedLines,
  };
}

// ============================================================================
// Extractor determinista de texto para PDFs digitales (0 dependencias externas)
// ============================================================================

function decodeWinAnsiByte(byte: number): string {
  // Mapeo parcial WinAnsiEncoding para caracteres frecuentes en tickets españoles
  if (byte === 0x80) return '€';
  if (byte === 0x91 || byte === 0x92) return "'";
  if (byte === 0x93 || byte === 0x94) return '"';
  if (byte === 0x96 || byte === 0x97) return '-';
  return String.fromCharCode(byte);
}

function decodePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch !== '\\') {
      out += decodeWinAnsiByte(ch.charCodeAt(0) & 0xff);
      continue;
    }

    const next = raw[i + 1];
    if (next === undefined) {
      break;
    }
    i += 1;

    switch (next) {
      case 'n':
        out += '\n';
        break;
      case 'r':
        out += '\r';
        break;
      case 't':
        out += '\t';
        break;
      case 'b':
        out += '\b';
        break;
      case 'f':
        out += '\f';
        break;
      case '(':
      case ')':
      case '\\':
        out += next;
        break;
      case '\r':
        if (raw[i + 1] === '\n') {
          i += 1;
        }
        break;
      case '\n':
        break;
      default:
        if (/[0-7]/.test(next)) {
          let octal = next;
          for (let k = 0; k < 2; k += 1) {
            const d = raw[i + 1];
            if (d && /[0-7]/.test(d)) {
              octal += d;
              i += 1;
            } else {
              break;
            }
          }
          out += decodeWinAnsiByte(parseInt(octal, 8) & 0xff);
        } else {
          out += next;
        }
        break;
    }
  }
  return out;
}

function decodeHexToUnicode(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (!clean) {
    return '';
  }
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  if (padded.length >= 4 && padded.length % 4 === 0) {
    let out = '';
    for (let i = 0; i < padded.length; i += 4) {
      const codeUnit = parseInt(padded.slice(i, i + 4), 16);
      if (Number.isFinite(codeUnit) && codeUnit > 0) {
        out += String.fromCharCode(codeUnit);
      }
    }
    return out;
  }
  let out = '';
  for (let i = 0; i < padded.length; i += 2) {
    const byte = parseInt(padded.slice(i, i + 2), 16);
    if (Number.isFinite(byte)) {
      out += decodeWinAnsiByte(byte);
    }
  }
  return out;
}

function parseToUnicodeCMap(
  content: string,
  cmap: Map<string, string>,
): void {
  if (
    !content.includes('beginbfchar') &&
    !content.includes('beginbfrange')
  ) {
    return;
  }

  const bfcharBlocks = content.matchAll(
    /beginbfchar([\s\S]*?)endbfchar/g,
  );
  for (const block of bfcharBlocks) {
    const entries = block[1]!.matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g,
    );
    for (const entry of entries) {
      const src = entry[1]!.toUpperCase();
      const dst = decodeHexToUnicode(entry[2]!);
      if (dst) {
        cmap.set(src, dst);
      }
    }
  }

  const bfrangeBlocks = content.matchAll(
    /beginbfrange([\s\S]*?)endbfrange/g,
  );
  for (const block of bfrangeBlocks) {
    const entries = block[1]!.matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g,
    );
    for (const entry of entries) {
      const startHex = entry[1]!;
      const endHex = entry[2]!;
      const dstStartHex = entry[3]!;
      const start = parseInt(startHex, 16);
      const end = parseInt(endHex, 16);
      const dstStart = parseInt(dstStartHex, 16);
      const width = startHex.length;
      if (
        Number.isFinite(start) &&
        Number.isFinite(end) &&
        Number.isFinite(dstStart) &&
        end >= start &&
        end - start <= 512
      ) {
        for (let code = start; code <= end; code += 1) {
          const key = code.toString(16).toUpperCase().padStart(width, '0');
          cmap.set(key, String.fromCharCode(dstStart + (code - start)));
        }
      }
    }
  }
}

function decodePdfHexString(hex: string, cmap: Map<string, string>): string {
  const clean = hex.replace(/\s+/g, '').toUpperCase();
  if (!clean) {
    return '';
  }

  if (cmap.size > 0) {
    // Probar pasos de 4 hex (CID 2 bytes) y 2 hex (1 byte)
    const step = clean.length % 4 === 0 && cmap.has(clean.slice(0, 4)) ? 4 : 2;
    let mapped = '';
    let hits = 0;
    for (let i = 0; i + step <= clean.length; i += step) {
      const chunk = clean.slice(i, i + step);
      const found = cmap.get(chunk);
      if (found !== undefined) {
        mapped += found;
        hits += 1;
      } else {
        mapped += decodeHexToUnicode(chunk);
      }
    }
    if (hits > 0) {
      return mapped;
    }
  }

  return decodeHexToUnicode(clean);
}

function extractTextFromPdfContentStream(
  content: string,
  cmap: Map<string, string>,
): string {
  const lines: string[] = [];
  let currentLine = '';

  const flushLine = () => {
    const trimmed = currentLine.replace(/\s+/g, ' ').trim();
    if (trimmed) {
      lines.push(trimmed);
    }
    currentLine = '';
  };

  const btBlocks = content.matchAll(/BT\b([\s\S]*?)ET\b/g);
  for (const block of btBlocks) {
    const body = block[1] ?? '';
    let lastY: number | null = null;
    let i = 0;
    const len = body.length;

    const readLiteral = (): string => {
      // body[i] === '('
      i += 1;
      let depth = 1;
      let raw = '';
      while (i < len && depth > 0) {
        const ch = body[i]!;
        if (ch === '\\' && i + 1 < len) {
          raw += ch + body[i + 1]!;
          i += 2;
          continue;
        }
        if (ch === '(') {
          depth += 1;
          raw += ch;
        } else if (ch === ')') {
          depth -= 1;
          if (depth > 0) {
            raw += ch;
          }
        } else {
          raw += ch;
        }
        i += 1;
      }
      return decodePdfLiteralString(raw);
    };

    const readHex = (): string => {
      // body[i] === '<'
      i += 1;
      let hex = '';
      while (i < len && body[i] !== '>') {
        hex += body[i]!;
        i += 1;
      }
      if (body[i] === '>') {
        i += 1;
      }
      return decodePdfHexString(hex, cmap);
    };

    const numStack: number[] = [];
    let pendingText = '';

    while (i < len) {
      const ch = body[i]!;
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }

      if (ch === '(') {
        pendingText = readLiteral();
        continue;
      }

      if (ch === '<' && body[i + 1] !== '<') {
        pendingText = readHex();
        continue;
      }

      if (ch === '[') {
        i += 1;
        let arrayText = '';
        while (i < len && body[i] !== ']') {
          const inner = body[i]!;
          if (/\s/.test(inner)) {
            i += 1;
            continue;
          }
          if (inner === '(') {
            arrayText += readLiteral();
          } else if (inner === '<' && body[i + 1] !== '<') {
            arrayText += readHex();
          } else if (/[-\d.+]/.test(inner)) {
            let numStr = '';
            while (i < len && /[-\d.+]/.test(body[i]!)) {
              numStr += body[i]!;
              i += 1;
            }
            const kerning = Number(numStr);
            if (Number.isFinite(kerning) && kerning < -120) {
              arrayText += ' ';
            }
          } else {
            i += 1;
          }
        }
        if (body[i] === ']') {
          i += 1;
        }
        pendingText = arrayText;
        continue;
      }

      if (/[-\d.+]/.test(ch)) {
        let numStr = '';
        while (i < len && /[-\d.+]/.test(body[i]!)) {
          numStr += body[i]!;
          i += 1;
        }
        const parsed = Number(numStr);
        if (Number.isFinite(parsed)) {
          numStack.push(parsed);
        }
        continue;
      }

      // Leer operador PDF (Tj, TJ, Td, TD, Tm, T*, ', ", etc.)
      let op = '';
      while (i < len && !/[\s()<>[\]/]/.test(body[i]!)) {
        op += body[i]!;
        i += 1;
      }

      if (!op) {
        i += 1;
        continue;
      }

      if (op === 'Tj' || op === 'TJ') {
        if (pendingText) {
          currentLine += pendingText;
          pendingText = '';
        }
        numStack.length = 0;
      } else if (op === "'" || op === '"') {
        flushLine();
        if (pendingText) {
          currentLine += pendingText;
          pendingText = '';
        }
        numStack.length = 0;
      } else if (op === 'T*') {
        flushLine();
        numStack.length = 0;
      } else if (op === 'Td' || op === 'TD') {
        const ty = numStack.length >= 1 ? numStack[numStack.length - 1]! : 0;
        const tx = numStack.length >= 2 ? numStack[numStack.length - 2]! : 0;
        if (Math.abs(ty) >= 2) {
          flushLine();
        } else if (Math.abs(tx) >= 8 && currentLine && !currentLine.endsWith(' ')) {
          currentLine += ' ';
        }
        numStack.length = 0;
      } else if (op === 'Tm') {
        const y = numStack.length >= 1 ? numStack[numStack.length - 1]! : null;
        if (y !== null && lastY !== null && Math.abs(y - lastY) >= 2) {
          flushLine();
        } else if (currentLine && !currentLine.endsWith(' ')) {
          currentLine += ' ';
        }
        if (y !== null) {
          lastY = y;
        }
        numStack.length = 0;
      } else {
        numStack.length = 0;
      }
    }

    flushLine();
  }

  return lines.join('\n');
}

/**
 * Extrae texto de un PDF digital (incluyendo streams comprimidos `/FlateDecode` y mapas `ToUnicode`)
 * sin dependencias externas pesadas.
 */
export function extractTextFromPdfBuffer(pdfBytes: Uint8Array): string {
  const buf = Buffer.from(pdfBytes);
  const header = buf.subarray(0, 16).toString('latin1');
  if (!header.includes('%PDF-')) {
    throw new Error('El archivo no tiene una cabecera PDF válida (%PDF-).');
  }

  const latin1 = buf.toString('latin1');
  const decodedStreams: string[] = [];
  const cmap = new Map<string, string>();

  const streamRegex = /<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)\r?\n?endstream/g;
  let match: RegExpExecArray | null;

  while ((match = streamRegex.exec(latin1)) !== null) {
    const dict = match[1] ?? '';
    const streamBodyLatin1 = match[2] ?? '';
    const rawStream = Buffer.from(streamBodyLatin1, 'latin1');

    let streamText: string | null = null;
    if (/\/FlateDecode\b/.test(dict)) {
      try {
        const inflated = inflateSync(rawStream, {
          maxOutputLength: MAX_PDF_INFLATED_STREAM_BYTES,
        });
        streamText = inflated.toString('latin1');
      } catch {
        try {
          const inflatedRaw = inflateRawSync(rawStream, {
            maxOutputLength: MAX_PDF_INFLATED_STREAM_BYTES,
          });
          streamText = inflatedRaw.toString('latin1');
        } catch {
          streamText = null;
        }
      }
    } else if (!/\/DCTDecode\b|\/JPXDecode\b|\/CCITTFaxDecode\b/.test(dict)) {
      streamText = streamBodyLatin1;
    }

    if (streamText) {
      parseToUnicodeCMap(streamText, cmap);
      decodedStreams.push(streamText);
    }
  }

  const extractedBlocks: string[] = [];
  for (const streamText of decodedStreams) {
    if (streamText.includes('BT') && streamText.includes('ET')) {
      const text = extractTextFromPdfContentStream(streamText, cmap);
      if (text.trim()) {
        extractedBlocks.push(text);
      }
    }
  }

  // Fallback para PDFs sin objetos stream (contenido BT..ET directo en el documento)
  if (extractedBlocks.length === 0 && latin1.includes('BT') && latin1.includes('ET')) {
    const fallback = extractTextFromPdfContentStream(latin1, cmap);
    if (fallback.trim()) {
      extractedBlocks.push(fallback);
    }
  }

  return extractedBlocks.join('\n').trim();
}
