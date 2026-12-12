/**
 * tests/unit/precisie-geld.test.js
 *
 * PRECISIE-RATEL (klasse 9 — geld-exactheid). Bewijst over de invoerruimte dat
 * de geld-primitieven exact en symmetrisch zijn. Borgt de fixes van de
 * precisie-audit 2026-06-19:
 *  - parseBedrag_: NL/US-separatorconventies blijven stabiel.
 *  - rondBedrag_: decimale half-up, symmetrisch voor niet-nulresultaten;
 *    afgeronde nul wordt canoniek +0 om presentatie als -€ 0,00 te voorkomen.
 *  - formatBedrag_: geen "-€ 0,00" voor sub-halve-cent negatief.
 */
'use strict';

const { createGasRuntime } = require('../__helpers__/gas-runtime');
const ctx = createGasRuntime(['Utils.gs']);

describe('parseBedrag_ — NL én US formaat correct (chokepoint)', () => {
  const cases = [
    ['1,50', 1.5], ['99,99', 99.99],
    ['1.234,56', 1234.56], ['1.000.000,00', 1000000],
    ['1.000', 1000], ['10.000', 10000],
    ['1.23', 1.23], ['10.50', 10.5],
    ['1,234.56', 1234.56], ['1,234,567.89', 1234567.89],
    ['€ 1.234,56', 1234.56], [' €99,00 ', 99],
    ['-1.234,56', -1234.56],
  ];
  cases.forEach(([inp, exp]) => {
    test(`parseBedrag_(${JSON.stringify(inp)}) = ${exp}`, () => {
      expect(ctx.parseBedrag_(inp)).toBeCloseTo(exp, 2);
    });
  });

  test('round-trip parse→format→parse is stabiel (NL-formaat)', () => {
    for (let cents = 0; cents <= 100000; cents += 137) {
      const euro = cents / 100;
      const heen = ctx.formatBedrag_(euro);
      expect(ctx.parseBedrag_(heen)).toBeCloseTo(euro, 2);
    }
  });
});

describe('rondBedrag_ — exact + symmetrisch', () => {
  test('decimale half-up op positieve en negatieve tie', () => {
    expect(ctx.rondBedrag_(1.005)).toBe(1.01);
    expect(ctx.rondBedrag_(-1.005)).toBe(-1.01);
    expect(ctx.rondBedrag_(2.675)).toBe(2.68);
    expect(ctx.rondBedrag_(-2.675)).toBe(-2.68);
    expect(ctx.rondBedrag_(0.1 + 0.2)).toBe(0.3);
  });
  test('symmetrisch buiten nul; nul wordt canoniek positief', () => {
    for (let cents = -50000; cents <= 50000; cents += 7) {
      const x = cents / 1000;
      const positief = ctx.rondBedrag_(x);
      const negatief = ctx.rondBedrag_(-x);
      expect(negatief).toBe(-positief);
      if (positief === 0) {
        expect(Object.is(positief, -0)).toBe(false);
        expect(Object.is(negatief, -0)).toBe(false);
      }
    }
  });
  test('som van afgeronde delen blijft op de cent (Σ-deel = geheel)', () => {
    let som = 0;
    for (let i = 0; i < 10000; i++) som = ctx.rondBedrag_(som + 0.01);
    expect(som).toBe(100);
  });
});

describe('formatBedrag_ — geen getekend nul', () => {
  test('sub-halve-cent negatief → "€ 0,00", niet "-€ 0,00"', () => {
    expect(ctx.formatBedrag_(-0.002)).not.toMatch(/-/);
    expect(ctx.formatBedrag_(-0.002)).toMatch(/0,00/);
  });
  test('echt negatief blijft negatief', () => {
    expect(ctx.formatBedrag_(-99)).toMatch(/^-/);
  });
});
