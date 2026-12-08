import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  detectReceiptSupermarket,
  expandReceiptAbbreviation,
  extractReceiptPostalCode,
  extractReceiptPurchaseDate,
  extractTextFromPdfBuffer,
  isValidSupermarketSlug,
  parseReceiptText,
} from '@/lib/receipt-abbreviations';

function buildCompressedTestPdf(lines: string[], useToUnicode = false): Uint8Array {
  const objects: string[] = [];

  if (useToUnicode) {
    const cmapStream = [
      '/CIDInit /ProcSet findresource begin',
      '12 dict begin',
      'begincmap',
      '2 beginbfchar',
      '<0001> <004C>', // L
      '<0002> <0045>', // E
      'endbfchar',
      'endcmap',
      'end end',
    ].join('\n');
    const cmapDeflated = deflateSync(Buffer.from(cmapStream, 'latin1')).toString(
      'latin1',
    );
    objects.push(
      `1 0 obj\n<< /Filter /FlateDecode /Length ${cmapDeflated.length} >>\nstream\n${cmapDeflated}\nendstream\nendobj`,
    );
  }

  const contentOps = [
    'BT',
    '/F1 10 Tf',
    '1 0 0 1 40 760 Tm',
    ...lines.map((line, index) => {
      const escaped = line
        .replace(/\\/g, '\\\\')
        .replace(/\(/g, '\\(')
        .replace(/\)/g, '\\)');
      return index === 0 ? `(${escaped}) Tj` : `0 -14 Td (${escaped}) Tj`;
    }),
    'ET',
  ].join('\n');

  const contentDeflated = deflateSync(Buffer.from(contentOps, 'latin1')).toString(
    'latin1',
  );
  objects.push(
    `2 0 obj\n<< /Filter /FlateDecode /Length ${contentDeflated.length} >>\nstream\n${contentDeflated}\nendstream\nendobj`,
  );

  const pdfText = `%PDF-1.4\n${objects.join('\n')}\n%%EOF\n`;
  return Uint8Array.from(Buffer.from(pdfText, 'latin1'));
}

describe('receipt-abbreviations: detección de cadena, CP, fecha y expansión de abreviaturas', () => {
  it('valida los 10 slugs de supermercado y detecta cabeceras reales de tickets españoles', () => {
    expect(isValidSupermarketSlug('lidl')).toBe(true);
    expect(isValidSupermarketSlug('aldi')).toBe(true);
    expect(isValidSupermarketSlug('eci')).toBe(true);
    expect(isValidSupermarketSlug('otro')).toBe(false);

    expect(
      detectReceiptSupermarket('LIDL SUPERMERCADOS S.A.U.\nNIF A60195278\nLidl Plus'),
    ).toBe('lidl');
    expect(
      detectReceiptSupermarket('ALDI SUPERMERCADOS S.L.\nC/ Bravo Murillo\n28010 MADRID'),
    ).toBe('aldi');
    expect(
      detectReceiptSupermarket('CENTROS COMERCIALES CARREFOUR S.A.\nMi Carrefour'),
    ).toBe('carrefour');
    expect(
      detectReceiptSupermarket('ALCAMPO S.A.\nClub Alcampo\n28010 MADRID'),
    ).toBe('alcampo');
    expect(
      detectReceiptSupermarket('HIPERCOR S.A.\nEl Corte Ingles'),
    ).toBe('eci');
  });

  it('extrae código postal y fecha de compra en formatos españoles', () => {
    const header =
      'LIDL SUPERMERCADOS S.A.U.\nC/ Fuencarral 120\n28010 MADRID\nFecha: 08/12/2026 17:40';
    expect(extractReceiptPostalCode(header)).toBe('28010');
    expect(extractReceiptPurchaseDate(header)).toBe('2026-12-08');
    expect(extractReceiptPurchaseDate('Compra 05-12-26')).toBe('2026-12-05');
  });

  it('expande abreviaturas truncadas de caja de Lidl, Aldi, Carrefour, Alcampo y ECI', () => {
    const milk = expandReceiptAbbreviation('LECHE ENT MILBONA 1L', 'lidl');
    expect(milk.expandedName).toBe('Leche entera Milbona 1 L');
    expect(milk.detectedBrand).toBe('Milbona');
    expect(milk.packSizeText).toBe('1 L');

    const aove = expandReceiptAbbreviation('AOVE ALMAZARA 1L', 'aldi');
    expect(aove.expandedName).toBe('Aceite de oliva virgen extra almazara 1 L');
    expect(aove.packSizeText).toBe('1 L');

    const yogurt = expandReceiptAbbreviation('YOG GRIEG NAT S/AZUC 4X125G', 'lidl');
    expect(yogurt.expandedName).toBe('Yogur griego natural sin azúcar 4 x 125 g');
    expect(yogurt.quantityAndUnit).toEqual({ quantity: 0.5, unit: 'kg' });

    const turkey = expandReceiptAbbreviation('PECH PAVO LONCH REALVALLE 200G', 'lidl');
    expect(turkey.expandedName).toBe('Pechuga pavo lonchas Realvalle 200 g');
    expect(turkey.detectedBrand).toBe('Realvalle');

    const tuna = expandReceiptAbbreviation('ATUN CL ACEIT GIRAS 3X80G', 'carrefour');
    expect(tuna.expandedName).toBe('Atún claro aceite de girasol 3 x 80 g');
    expect(tuna.quantityAndUnit).toEqual({ quantity: 0.24, unit: 'kg' });

    const cheese = expandReceiptAbbreviation('QUES FRESC BURGOS MILSANI 250G', 'aldi');
    expect(cheese.expandedName).toBe('Queso fresco burgos Milsani 250 g');
    expect(cheese.detectedBrand).toBe('Milsani');
  });
});

describe('parseReceiptText', () => {
  it('parsea ticket digital Lidl Plus con multi-unidad, peso €/kg, descuento Lidl Plus e ignora totales/IVA', () => {
    const lidlTicket = [
      'LIDL SUPERMERCADOS S.A.U.',
      'C/ Bravo Murillo 45',
      '28010 MADRID',
      'FACTURA SIMPLIFICADA',
      'Fecha: 08/12/2026 11:20',
      '--------------------------------',
      'LECHE ENT MILBONA 1L',
      '  6 x 0,91   5,46 B',
      'QUES FRESC BURGOS MILBONA 250G   1,49 B',
      'Dto. Lidl Plus                   -0,30',
      'PLATANO CANARIO',
      '  0,850 kg x 1,99 €/kg   1,69 A',
      'AOVE BARESA 1L   6,45 B',
      '--------------------------------',
      'SUBTOTAL                         14,79',
      'TOTAL A PAGAR                    14,79',
      'TARJETA BANCARIA                 14,79',
      'IVA 4% BASE IMP 1,62 CUOTA 0,07',
      'GRACIAS POR SU VISITA',
    ].join('\n');

    const parsed = parseReceiptText(lidlTicket);
    expect(parsed.supermarketSlug).toBe('lidl');
    expect(parsed.postalCode).toBe('28010');
    expect(parsed.purchaseDate).toBe('2026-12-08');
    expect(parsed.items).toHaveLength(4);

    // 1. Multi-unidad 6 x 0,91 -> PVP unitario 0,91 €
    expect(parsed.items[0]).toMatchObject({
      expandedName: 'Leche entera Milbona 1 L',
      detectedBrand: 'Milbona',
      quantity: 6,
      unitPrice: 0.91,
      lineTotal: 5.46,
      loyaltyPrice: null,
    });

    // 2. Descuento Lidl Plus -> PVP general 1,49 €, loyaltyPrice 1,19 €
    expect(parsed.items[1]).toMatchObject({
      expandedName: 'Queso fresco burgos Milbona 250 g',
      unitPrice: 1.49,
      loyaltyPrice: 1.19,
      loyaltyDiscountTotal: 0.3,
    });

    // 3. Peso a granel €/kg -> precio de referencia 1,99 €/kg y formato 1 kg
    expect(parsed.items[2]).toMatchObject({
      isWeighted: true,
      unitPrice: 1.99,
      unitType: 'kg',
      netQuantity: 1,
      lineTotal: 1.69,
    });

    // 4. Línea simple AOVE
    expect(parsed.items[3]).toMatchObject({
      expandedName: 'Aceite de oliva virgen extra Baresa 1 L',
      unitPrice: 6.45,
      unitType: 'l',
      netQuantity: 1,
    });
  });

  it('parsea ticket Mi Carrefour con código EAN inicial y descuento club', () => {
    const carrefourTicket = [
      'CENTROS COMERCIALES CARREFOUR S.A.',
      'CP: 28010 MADRID',
      '07/12/2026',
      '8410500003654 ACTIVIA 0% PINA P4   2,15',
      'Descuento Club Carrefour          -0,25',
      'MACARR CARREF 500G   2 x 0,85   1,70',
      'TOTAL   3,60',
    ].join('\n');

    const parsed = parseReceiptText(carrefourTicket);
    expect(parsed.supermarketSlug).toBe('carrefour');
    expect(parsed.postalCode).toBe('28010');
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0]).toMatchObject({
      ean: '8410500003654',
      unitPrice: 2.15,
      loyaltyPrice: 1.9,
      unitType: 'ud',
      netQuantity: 4,
    });
    expect(parsed.items[1]).toMatchObject({
      expandedName: 'Macarrones Carrefour 500 g',
      quantity: 2,
      unitPrice: 0.85,
      lineTotal: 1.7,
    });
  });
});

describe('extractTextFromPdfBuffer', () => {
  it('extrae texto de un PDF real comprimido con /FlateDecode y lo parsea como ticket', () => {
    const pdfBytes = buildCompressedTestPdf(
      [
        'LIDL SUPERMERCADOS S.A.U.',
        '28010 MADRID',
        'Fecha: 08/12/2026',
        'LECHE ENT MILBONA 1L   0,91 B',
        'YOG GRIEG NAT MILBONA 4X125G   1,39 B',
        'TOTAL   2,30',
      ],
      true,
    );

    const extractedText = extractTextFromPdfBuffer(pdfBytes);
    expect(extractedText).toContain('LIDL SUPERMERCADOS');
    expect(extractedText).toContain('LECHE ENT MILBONA 1L');

    const parsed = parseReceiptText(extractedText);
    expect(parsed.supermarketSlug).toBe('lidl');
    expect(parsed.postalCode).toBe('28010');
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0]?.expandedName).toBe('Leche entera Milbona 1 L');
    expect(parsed.items[0]?.unitPrice).toBe(0.91);
    expect(parsed.items[1]?.unitPrice).toBe(1.39);
  });

  it('rechaza archivos que no son PDF válidos', () => {
    const invalid = Uint8Array.from(Buffer.from('no soy un pdf', 'utf8'));
    expect(() => extractTextFromPdfBuffer(invalid)).toThrow(/PDF/i);
  });
});
