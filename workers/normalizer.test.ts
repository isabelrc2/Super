import { describe, it, expect } from 'vitest';
import {
  extractQuantityAndUnit,
  normalizeSearchText,
  normalizeUnitType,
  resolveUnitPrice,
} from './normalizer';

describe('extractQuantityAndUnit', () => {
  it('extrae litros simples (L)', () => {
    expect(extractQuantityAndUnit('Leche entera Hacendado 1 L')).toEqual({
      quantity: 1,
      unit: 'l',
    });
  });

  it('convierte gramos a kilogramos (g)', () => {
    expect(extractQuantityAndUnit('Pechuga de pollo 500 g')).toEqual({
      quantity: 0.5,
      unit: 'kg',
    });
  });

  it('convierte gramos sin espacio y sufijo gr a kilogramos', () => {
    expect(extractQuantityAndUnit('Jamón serrano 250gr')).toEqual({
      quantity: 0.25,
      unit: 'kg',
    });
  });

  it('extrae kilogramos sin espacio (1kg)', () => {
    expect(extractQuantityAndUnit('Arroz redondo 1kg')).toEqual({
      quantity: 1,
      unit: 'kg',
    });
  });

  it('soporta coma decimal en kilogramos', () => {
    expect(extractQuantityAndUnit('Queso rallado 1,5 kg')).toEqual({
      quantity: 1.5,
      unit: 'kg',
    });
  });

  it('convierte centilitros a litros (cl)', () => {
    expect(extractQuantityAndUnit('Coca-Cola Zero lata 33cl')).toEqual({
      quantity: 0.33,
      unit: 'l',
    });
  });

  it('convierte mililitros a litros (ml)', () => {
    expect(extractQuantityAndUnit('Aceite de oliva 750 ml')).toEqual({
      quantity: 0.75,
      unit: 'l',
    });
  });

  it('multiplica packs de gramos y convierte a kg', () => {
    expect(extractQuantityAndUnit('Yogur natural pack 6 x 125 g')).toEqual({
      quantity: 0.75,
      unit: 'kg',
    });
  });

  it('multiplica packs de centilitros y convierte a litros', () => {
    expect(extractQuantityAndUnit('Cerveza 12 x 33 cl')).toEqual({
      quantity: 3.96,
      unit: 'l',
    });
  });

  it('multiplica packs sin espacios con coma decimal y mayúsculas', () => {
    expect(extractQuantityAndUnit('Agua mineral 6x1,5L')).toEqual({
      quantity: 9,
      unit: 'l',
    });
  });

  it('multiplica packs pequeños de gramos (3 x 80 g)', () => {
    expect(extractQuantityAndUnit('Atún claro 3 x 80 g')).toEqual({
      quantity: 0.24,
      unit: 'kg',
    });
  });

  it('prioriza el patrón de pack sobre el formato simple', () => {
    expect(extractQuantityAndUnit('Leche 6 x 1 L')).toEqual({
      quantity: 6,
      unit: 'l',
    });
  });

  it('multiplica packs de unidades (ud)', () => {
    expect(extractQuantityAndUnit('Bolígrafos pack 4 x 1 ud')).toEqual({
      quantity: 4,
      unit: 'ud',
    });
  });

  it('multiplica packs con uds, rollos y cápsulas', () => {
    expect(extractQuantityAndUnit('Esponjas pack 4 x 2 uds')).toEqual({
      quantity: 8,
      unit: 'ud',
    });
    expect(extractQuantityAndUnit('Papel higiénico pack 2 x 6 rollos')).toEqual({
      quantity: 12,
      unit: 'ud',
    });
    expect(extractQuantityAndUnit('Café pack 3 x 10 cápsulas')).toEqual({
      quantity: 30,
      unit: 'ud',
    });
  });

  it('extrae unidades simples (ud)', () => {
    expect(extractQuantityAndUnit('Huevos frescos 12 ud')).toEqual({
      quantity: 12,
      unit: 'ud',
    });
  });

  it('normaliza rollos como unidades (ud)', () => {
    expect(extractQuantityAndUnit('Papel higiénico 12 rollos')).toEqual({
      quantity: 12,
      unit: 'ud',
    });
  });

  it('normaliza cápsulas con tilde como unidades (ud)', () => {
    expect(extractQuantityAndUnit('Café 10 cápsulas')).toEqual({
      quantity: 10,
      unit: 'ud',
    });
  });

  it('es insensible a mayúsculas con coma decimal', () => {
    expect(extractQuantityAndUnit('LECHE SEMIDESNATADA 1,5 L')).toEqual({
      quantity: 1.5,
      unit: 'l',
    });
  });

  it('devuelve null cuando no hay unidad reconocida', () => {
    expect(extractQuantityAndUnit('Pack 2 latas')).toBeNull();
    expect(extractQuantityAndUnit('Plátano de Canarias')).toBeNull();
  });

  it('interpreta separador de miles con punto en gramos, mililitros y unidades', () => {
    expect(extractQuantityAndUnit('Jamón cocido 1.000 g')).toEqual({
      quantity: 1,
      unit: 'kg',
    });
    expect(extractQuantityAndUnit('Caldo de pollo 1.500 ml')).toEqual({
      quantity: 1.5,
      unit: 'l',
    });
    expect(extractQuantityAndUnit('Agua pack 6 x 1.500 ml')).toEqual({
      quantity: 9,
      unit: 'l',
    });
    expect(extractQuantityAndUnit('Palillos 1.000 ud')).toEqual({
      quantity: 1000,
      unit: 'ud',
    });
    expect(extractQuantityAndUnit('Orégano 0.025 kg')).toEqual({
      quantity: 0.025,
      unit: 'kg',
    });
  });

  it('soporta packs mixtos aditivos, packs con unidad intermedia, abreviaturas y granel', () => {
    expect(extractQuantityAndUnit('Surtido galletas 2 x 150 g + 1 x 100 g')).toEqual({
      quantity: 0.4,
      unit: 'kg',
    });
    expect(extractQuantityAndUnit('Detergente gel 1,5 l + 500 ml gratis')).toEqual({
      quantity: 2,
      unit: 'l',
    });
    expect(extractQuantityAndUnit('Yogur natural 6 uds x 125 g')).toEqual({
      quantity: 0.75,
      unit: 'kg',
    });
    expect(extractQuantityAndUnit('Refresco 6 u. x 33 cl')).toEqual({
      quantity: 1.98,
      unit: 'l',
    });
    expect(extractQuantityAndUnit('Tomate pera a granel 1,2 kilos aprox.')).toEqual({
      quantity: 1.2,
      unit: 'kg',
    });
    expect(extractQuantityAndUnit('Aceite girasol 5 litros')).toEqual({
      quantity: 5,
      unit: 'l',
    });
    expect(extractQuantityAndUnit('Lavavajillas 40 pastillas')).toEqual({
      quantity: 40,
      unit: 'ud',
    });
    expect(extractQuantityAndUnit('Infusión manzanilla 20 sobres')).toEqual({
      quantity: 20,
      unit: 'ud',
    });
    expect(extractQuantityAndUnit('Toallitas bebé 72 toallitas')).toEqual({
      quantity: 72,
      unit: 'ud',
    });
  });

  it('no convierte formatos no estándar de droguería/hogar (m, lv) a kg/l/ud', () => {
    expect(extractQuantityAndUnit('Papel de aluminio Bosque Verde 30 m')).toBeNull();
    expect(extractQuantityAndUnit('Detergente ropa 46 lavados')).toBeNull();
  });
});

describe('normalizeSearchText', () => {
  it('elimina la marca blanca Hacendado y pasa a minúsculas', () => {
    expect(normalizeSearchText('Leche Entera HACENDADO 1 L')).toBe(
      'leche entera 1 l',
    );
  });

  it('elimina tildes y la marca blanca Carrefour', () => {
    expect(normalizeSearchText('Café Molido Natural Carrefour')).toBe(
      'cafe molido natural',
    );
  });

  it('elimina la marca blanca Dia y las tildes', () => {
    expect(normalizeSearchText('Galletas Dia María')).toBe('galletas maria');
  });

  it('elimina la marca blanca compuesta Bosque Verde', () => {
    expect(
      normalizeSearchText('Papel higiénico Bosque Verde 12 rollos'),
    ).toBe('papel higienico 12 rollos');
  });

  it('elimina la marca blanca Deliplus', () => {
    expect(normalizeSearchText('Gel Deliplus Aloe Vera')).toBe('gel aloe vera');
  });

  it('elimina la marca blanca compuesta El Mercado', () => {
    expect(normalizeSearchText('Tomate El Mercado')).toBe('tomate');
  });

  it('elimina las marcas blancas BM y BM Selecta', () => {
    expect(normalizeSearchText('Leche entera UHT BM 1 l')).toBe(
      'leche entera uht 1 l',
    );
    expect(normalizeSearchText('Paté ibérico BM Selecta 125 g')).toBe(
      'pate iberico 125 g',
    );
  });

  it('respeta límites de palabra y no recorta "Diario"', () => {
    expect(normalizeSearchText('Yogur Diario')).toBe('yogur diario');
  });

  it('reemplaza guiones por espacios', () => {
    expect(normalizeSearchText('Coca-Cola Zero')).toBe('coca cola zero');
  });

  it('conserva comas decimales en el texto normalizado', () => {
    expect(normalizeSearchText('Aceite 1,5 L')).toBe('aceite 1,5 l');
  });

  it('normaliza la letra ñ a n', () => {
    expect(normalizeSearchText('Piña en su jugo')).toBe('pina en su jugo');
  });

  it('no elimina "día" ni locuciones temporales como "menú del día" o "crema de día"', () => {
    expect(normalizeSearchText('Menú del día')).toBe('menu del dia');
    expect(normalizeSearchText('Crema hidratante de día Deliplus')).toBe(
      'crema hidratante de dia',
    );
    expect(normalizeSearchText('menu del dia')).toBe('menu del dia');
    expect(normalizeSearchText('crema de dia')).toBe('crema de dia');
  });

  it('elimina la marca blanca Consum', () => {
    expect(normalizeSearchText('Leche Entera Consum 1 L')).toBe(
      'leche entera 1 l',
    );
  });

  it('elimina las marcas blancas de Ahorramas (Alipende, Lanta, Lasencia, Meque, Ahorramas)', () => {
    expect(normalizeSearchText('Leche entera Alipende 1l')).toBe(
      'leche entera 1l',
    );
    expect(normalizeSearchText('Detergente líquido Lanta 40 lavados')).toBe(
      'detergente liquido 40 lavados',
    );
    expect(normalizeSearchText('Gel de baño Lasencia 750 ml')).toBe(
      'gel de bano 750 ml',
    );
    expect(normalizeSearchText('Pienso perro Meque 4 kg')).toBe(
      'pienso perro 4 kg',
    );
    expect(normalizeSearchText('Aceite oliva Ahorramas 1 L')).toBe(
      'aceite oliva 1 l',
    );
  });

  it('elimina las marcas blancas de El Corte Inglés (El Corte Inglés, Aliada, Hipercor) y Alcampo (Alcampo, Auchan)', () => {
    expect(normalizeSearchText('Leche entera El Corte Inglés 1 L')).toBe(
      'leche entera 1 l',
    );
    expect(normalizeSearchText('Macarrones Aliada 500 g')).toBe(
      'macarrones 500 g',
    );
    expect(normalizeSearchText('Aceite oliva Hipercor 1 L')).toBe(
      'aceite oliva 1 l',
    );
    expect(normalizeSearchText('Arroz redondo Alcampo 1 kg')).toBe(
      'arroz redondo 1 kg',
    );
    expect(normalizeSearchText('Leche entera Auchan pack 6 x 1 L')).toBe(
      'leche entera pack 6 x 1 l',
    );
  });

  it('elimina las marcas blancas de Lidl (Milbona, Nixe, Vemondo, Ocean Sea, Kania, Baresa, Lidl) y Aldi (Milsani, Myvay, GutBio, Barissimo, Aldi)', () => {
    expect(normalizeSearchText('Leche entera Milbona 1 L')).toBe(
      'leche entera 1 l',
    );
    expect(normalizeSearchText('NIXE Atún claro natural 6 x 80 g')).toBe(
      'atun claro natural 6 x 80 g',
    );
    expect(normalizeSearchText('Vemondo Bebida de avena con calcio 1 L')).toBe(
      'bebida de avena con calcio 1 l',
    );
    expect(normalizeSearchText('Ocean Sea Rodajas de pez emperador 200 g')).toBe(
      'rodajas de pez emperador 200 g',
    );
    expect(normalizeSearchText('Salsa yogurt Kania Lidl 300 ml')).toBe(
      'salsa yogurt 300 ml',
    );
    expect(normalizeSearchText('Leche entera Milsani Aldi 1 L')).toBe(
      'leche entera 1 l',
    );
    expect(normalizeSearchText('Bebida de almendras MYVAY 1 L')).toBe(
      'bebida de almendras 1 l',
    );
    expect(normalizeSearchText('Avena ecológica GutBio 500 g')).toBe(
      'avena ecologica 500 g',
    );
    expect(normalizeSearchText('Café molido natural Barissimo 250 g')).toBe(
      'cafe molido natural 250 g',
    );
    // Conserva "Special K" y el atributo "bio"
    expect(normalizeSearchText('Cereales Special K bio 375 g')).toBe(
      'cereales special k bio 375 g',
    );
  });
});

describe('resolveUnitPrice', () => {
  it('prioriza el precio unitario oficial cuando es válido', () => {
    expect(
      resolveUnitPrice({
        price: 3,
        officialUnitPrice: 1.25,
        quantity: { quantity: 0.75, unit: 'kg' },
      }),
    ).toBe(1.25);
  });

  it('calcula el precio unitario desde la cantidad cuando no hay oficial', () => {
    expect(
      resolveUnitPrice({
        price: 3,
        quantity: { quantity: 0.75, unit: 'kg' },
      }),
    ).toBe(4);
  });

  it('usa el cálculo de respaldo cuando el precio oficial es null, 0 o NaN', () => {
    const qty = { quantity: 0.75, unit: 'kg' as const };
    expect(
      resolveUnitPrice({ price: 3, officialUnitPrice: null, quantity: qty }),
    ).toBe(4);
    expect(
      resolveUnitPrice({ price: 3, officialUnitPrice: 0, quantity: qty }),
    ).toBe(4);
    expect(
      resolveUnitPrice({ price: 3, officialUnitPrice: Number.NaN, quantity: qty }),
    ).toBe(4);
  });

  it('devuelve null cuando no hay precio oficial ni cantidad válida', () => {
    expect(resolveUnitPrice({ price: 3 })).toBeNull();
    expect(
      resolveUnitPrice({ price: 3, officialUnitPrice: null, quantity: null }),
    ).toBeNull();
  });
});

describe('normalizeUnitType', () => {
  it('normaliza formatos válidos de unidad independientemente de mayúsculas y espacios', () => {
    expect(normalizeUnitType('L')).toBe('l');
    expect(normalizeUnitType('KG')).toBe('kg');
    expect(normalizeUnitType('UD')).toBe('ud');
    expect(normalizeUnitType(' kg ')).toBe('kg');
    expect(normalizeUnitType('KILO')).toBe('kg');
    expect(normalizeUnitType('LITRO')).toBe('l');
    expect(normalizeUnitType('UNIDAD')).toBe('ud');
    expect(normalizeUnitType('1 Kg')).toBe('kg');
    expect(normalizeUnitType('1 L')).toBe('l');
    expect(normalizeUnitType('1 U')).toBe('ud');
    expect(normalizeUnitType('KG.PESO ESC')).toBe('kg');
    expect(normalizeUnitType('kg. peso esc.')).toBe('kg');
    expect(normalizeUnitType('kg p.e.')).toBe('kg');
    expect(normalizeUnitType('capsula')).toBe('ud');
    expect(normalizeUnitType('Cápsulas')).toBe('ud');
  });

  it('devuelve null para formatos desconocidos o vacíos', () => {
    expect(normalizeUnitType('XX')).toBeNull();
    expect(normalizeUnitType(undefined)).toBeNull();
    expect(normalizeUnitType(null)).toBeNull();
  });
});
