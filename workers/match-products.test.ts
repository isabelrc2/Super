import { describe, expect, it } from 'vitest';
import {
  buildManufacturerComparisonName,
  buildWhiteLabelCanonicalKey,
  computeTrigramSimilarity,
  isWhiteLabelProduct,
  matchCatalogInMemory,
  parseMatchCliArgs,
  type MatchProductInput,
} from './match-products';

describe('parseMatchCliArgs y clasificación de marca blanca', () => {
  it('parsea flags --dry-run y --reset', () => {
    expect(parseMatchCliArgs([])).toEqual({ dryRun: false, reset: false });
    expect(parseMatchCliArgs(['--dry-run', '--reset'])).toEqual({
      dryRun: true,
      reset: true,
    });
    expect(() => parseMatchCliArgs(['--unknown'])).toThrow(/Flag no reconocido/);
  });

  it('distingue marcas blancas (Hacendado, Dia Láctea, Consum) de marcas de fabricante (Asturiana, Carbonell)', () => {
    expect(
      isWhiteLabelProduct({
        raw_name: 'Leche entera Hacendado',
        brand: 'Hacendado',
      }),
    ).toBe(true);
    expect(
      isWhiteLabelProduct({
        raw_name: 'Leche entera Dia Láctea 1 L',
        brand: 'Dia Láctea',
      }),
    ).toBe(true);
    expect(
      isWhiteLabelProduct({
        raw_name: 'Leche Entera Brik 1 L',
        brand: 'CONSUM',
      }),
    ).toBe(true);
    expect(
      isWhiteLabelProduct({
        raw_name: 'Leche entera Asturiana 1 L',
        brand: 'Asturiana',
      }),
    ).toBe(false);
    expect(
      isWhiteLabelProduct({
        raw_name: 'Menú del día casero',
        brand: null,
      }),
    ).toBe(false);
  });
});

describe('buildWhiteLabelCanonicalKey (Nivel 2 - Marca blanca)', () => {
  it('genera la misma clave determinista para marcas blancas equivalentes entre Mercadona, Dia y Consum', () => {
    const mercadona = buildWhiteLabelCanonicalKey({
      raw_name: 'Leche entera Hacendado',
      unit_type: 'l',
    });
    const dia = buildWhiteLabelCanonicalKey({
      raw_name: 'Leche entera Dia Láctea pack 6 x 1 L',
      unit_type: 'l',
    });
    const consum = buildWhiteLabelCanonicalKey({
      raw_name: 'Leche Entera Brik 1 L',
      unit_type: 'l',
    });

    expect(mercadona).toBe('leche_entera_l');
    expect(dia).toBe('leche_entera_l');
    expect(consum).toBe('leche_entera_l');
  });

  it('conserva atributos diferenciales clave como "sin lactosa" y "uht"', () => {
    expect(
      buildWhiteLabelCanonicalKey({
        raw_name: 'Leche entera UHT Hacendado 1 L',
        unit_type: 'l',
      }),
    ).toBe('leche_entera_uht_l');

    expect(
      buildWhiteLabelCanonicalKey({
        raw_name: 'Leche entera sin lactosa Dia Láctea 1 L',
        unit_type: 'l',
      }),
    ).toBe('leche_entera_sin_lactosa_l');

    expect(
      buildWhiteLabelCanonicalKey({
        raw_name: 'Aceite de oliva virgen extra Dia La Almazara del Olivar 1 L',
        unit_type: 'l',
      }),
    ).toBe('aceite_oliva_virgen_extra_l');
  });
});

describe('matchCatalogInMemory (cascada completa de 3 niveles)', () => {
  const mk = (
    overrides: Partial<MatchProductInput> & {
      id: string;
      supermarket_slug: string;
      raw_name: string;
    },
  ): MatchProductInput => ({
    supermarket_id: `sup-${overrides.supermarket_slug}`,
    external_sku: overrides.id,
    ean_barcode: null,
    brand: null,
    category_name: 'Lácteos',
    unit_type: 'l',
    ...overrides,
  });

  it('Nivel 1 (EAN exacto): vincula productos de fabricante con el mismo EAN entre supermercados', () => {
    const result = matchCatalogInMemory([
      mk({
        id: 'c1',
        supermarket_slug: 'consum',
        raw_name: 'Leche Entera Brik 1 L',
        brand: 'ASTURIANA',
        ean_barcode: '8410297112041',
      }),
      mk({
        id: 'crf1',
        supermarket_slug: 'carrefour',
        raw_name: 'Leche entera Central Lechera Asturiana 1 L',
        brand: 'Asturiana',
        ean_barcode: '8410297112041',
      }),
    ]);

    const a1 = result.assignments.get('c1');
    const a2 = result.assignments.get('crf1');
    expect(a1?.level).toBe(1);
    expect(a2?.level).toBe(1);
    expect(a1?.canonicalId).toBe(a2?.canonicalId);
    expect(result.stats.multiSupermarketGroups).toBe(1);
  });

  it('Nivel 2 (Marca blanca): cruza Mercadona + Dia + Consum aunque Consum traiga EAN privado de marca propia', () => {
    const result = matchCatalogInMemory([
      mk({
        id: 'm1',
        supermarket_slug: 'mercadona',
        raw_name: 'Leche entera Hacendado',
        brand: 'Hacendado',
      }),
      mk({
        id: 'd1',
        supermarket_slug: 'dia',
        raw_name: 'Leche entera Dia Láctea pack 6 x 1 L',
        brand: 'Dia Láctea',
      }),
      mk({
        id: 'co1',
        supermarket_slug: 'consum',
        raw_name: 'Leche Entera Brik 1 L',
        brand: 'CONSUM',
        ean_barcode: '8414807514202',
      }),
      mk({
        id: 'bm1',
        supermarket_slug: 'bm',
        raw_name: 'Leche entera 1 l',
        brand: 'BM',
        ean_barcode: '8410128999999',
      }),
      mk({
        id: 'ah1',
        supermarket_slug: 'ahorramas',
        raw_name: 'Leche entera Alipende 1l',
        brand: 'ALIPENDE',
      }),
      mk({
        id: 'crf1',
        supermarket_slug: 'carrefour',
        raw_name: 'Leche entera Carrefour brik 1 L',
        brand: 'Carrefour',
      }),
      mk({
        id: 'alc1',
        supermarket_slug: 'alcampo',
        raw_name: 'Leche entera Auchan pack 6 x 1 L',
        brand: 'Auchan',
      }),
      mk({
        id: 'eci1',
        supermarket_slug: 'eci',
        raw_name: 'Leche entera El Corte Inglés brik 1 L',
        brand: 'El Corte Inglés',
      }),
      mk({
        id: 'lidl1',
        supermarket_slug: 'lidl',
        raw_name: 'Leche entera Milbona brik 1 L',
        brand: 'Milbona',
      }),
      mk({
        id: 'aldi1',
        supermarket_slug: 'aldi',
        raw_name: 'Leche entera Milsani brik 1 L',
        brand: 'Milsani',
      }),
    ]);

    const am = result.assignments.get('m1');
    const ad = result.assignments.get('d1');
    const ac = result.assignments.get('co1');
    const ab = result.assignments.get('bm1');
    const aa = result.assignments.get('ah1');
    const acrf = result.assignments.get('crf1');
    const aalc = result.assignments.get('alc1');
    const aeci = result.assignments.get('eci1');
    const alidl = result.assignments.get('lidl1');
    const aaldi = result.assignments.get('aldi1');
    expect(am?.level).toBe(2);
    expect(ad?.level).toBe(2);
    expect(ac?.level).toBe(2);
    expect(ab?.level).toBe(2);
    expect(aa?.level).toBe(2);
    expect(acrf?.level).toBe(2);
    expect(aalc?.level).toBe(2);
    expect(aeci?.level).toBe(2);
    expect(alidl?.level).toBe(2);
    expect(aaldi?.level).toBe(2);
    expect(am?.canonicalId).toBe(ad?.canonicalId);
    expect(ad?.canonicalId).toBe(ac?.canonicalId);
    expect(ac?.canonicalId).toBe(ab?.canonicalId);
    expect(ab?.canonicalId).toBe(aa?.canonicalId);
    expect(aa?.canonicalId).toBe(acrf?.canonicalId);
    expect(acrf?.canonicalId).toBe(aalc?.canonicalId);
    expect(aalc?.canonicalId).toBe(aeci?.canonicalId);
    expect(aeci?.canonicalId).toBe(alidl?.canonicalId);
    expect(alidl?.canonicalId).toBe(aaldi?.canonicalId);
    expect(result.stats.threePlusSupermarketGroups).toBe(1);
  });

  it('Nivel 3 (pg_trgm > 0.85): enlaza huérfanos de fabricante con misma unidad base y rechaza <= 0.85 o distinta unidad', () => {
    const consumAsturiana = mk({
      id: 'co-ast',
      supermarket_slug: 'consum',
      raw_name: 'Leche Entera Brik 1 L',
      brand: 'ASTURIANA',
      ean_barcode: '8410297112041',
      unit_type: 'l',
    });
    const diaAsturiana = mk({
      id: 'dia-ast',
      supermarket_slug: 'dia',
      raw_name: 'Leche entera Asturiana 1 L',
      brand: 'Asturiana',
      unit_type: 'l',
    });
    // Mismo nombre pero distinta unidad base (kg vs l) -> NO debe enlazar
    const wrongUnit = mk({
      id: 'dia-wrong-unit',
      supermarket_slug: 'dia',
      raw_name: 'Leche entera Asturiana 500 g',
      brand: 'Asturiana',
      unit_type: 'kg',
    });
    // Producto distinto cuya similitud es <= 0.85 -> debe quedar independiente
    const differentProduct = mk({
      id: 'dia-pascual-des',
      supermarket_slug: 'dia',
      raw_name: 'Leche desnatada calcio Pascual 1 L',
      brand: 'Pascual',
      unit_type: 'l',
    });

    expect(
      buildManufacturerComparisonName(consumAsturiana),
    ).toBe('leche entera asturiana');
    expect(
      computeTrigramSimilarity(
        buildManufacturerComparisonName(consumAsturiana),
        buildManufacturerComparisonName(diaAsturiana),
      ),
    ).toBe(1);
    expect(
      computeTrigramSimilarity(
        buildManufacturerComparisonName(consumAsturiana),
        buildManufacturerComparisonName(differentProduct),
      ),
    ).toBeLessThanOrEqual(0.85);

    const result = matchCatalogInMemory([
      consumAsturiana,
      diaAsturiana,
      wrongUnit,
      differentProduct,
    ]);

    expect(result.assignments.get('co-ast')?.level).toBe(1);
    expect(result.assignments.get('dia-ast')?.level).toBe(3);
    expect(result.assignments.get('dia-ast')?.canonicalId).toBe(
      result.assignments.get('co-ast')?.canonicalId,
    );
    expect(result.assignments.get('dia-wrong-unit')?.level).toBe('independent');
    expect(result.assignments.get('dia-wrong-unit')?.canonicalId).not.toBe(
      result.assignments.get('co-ast')?.canonicalId,
    );
    expect(result.assignments.get('dia-pascual-des')?.level).toBe('independent');
    expect(result.assignments.get('dia-pascual-des')?.canonicalId).not.toBe(
      result.assignments.get('co-ast')?.canonicalId,
    );
  });

  it('Nivel 2: cruza marcas blancas reales de Lidl (Nixe, Vemondo) y Aldi (Myvay, BIO) frente a cadenas directas', () => {
    const result = matchCatalogInMemory([
      mk({
        id: 'merc-avena',
        supermarket_slug: 'mercadona',
        raw_name: 'Bebida de avena con calcio Hacendado 1 L',
        brand: 'Hacendado',
        unit_type: 'l',
      }),
      mk({
        id: 'lidl-avena',
        supermarket_slug: 'lidl',
        raw_name: 'Vemondo Bebida de avena con calcio 6x1 l',
        brand: 'Vemondo',
        unit_type: 'l',
      }),
      mk({
        id: 'aldi-avena',
        supermarket_slug: 'aldi',
        raw_name: 'Bebida de avena con calcio MYVAY 1 l',
        brand: 'MYVAY',
        unit_type: 'l',
      }),
      mk({
        id: 'merc-atun',
        supermarket_slug: 'mercadona',
        raw_name: 'Atún claro natural Hacendado pack 6 x 80 g',
        brand: 'Hacendado',
        unit_type: 'kg',
      }),
      mk({
        id: 'lidl-atun',
        supermarket_slug: 'lidl',
        raw_name: 'NIXE Atún claro natural',
        brand: 'NIXE',
        unit_type: 'kg',
      }),
    ]);

    expect(result.assignments.get('lidl-avena')?.level).toBe(2);
    expect(result.assignments.get('aldi-avena')?.level).toBe(2);
    expect(result.assignments.get('lidl-avena')?.canonicalId).toBe(
      result.assignments.get('merc-avena')?.canonicalId,
    );
    expect(result.assignments.get('aldi-avena')?.canonicalId).toBe(
      result.assignments.get('merc-avena')?.canonicalId,
    );
    expect(result.assignments.get('lidl-atun')?.level).toBe(2);
    expect(result.assignments.get('lidl-atun')?.canonicalId).toBe(
      result.assignments.get('merc-atun')?.canonicalId,
    );
  });
});
