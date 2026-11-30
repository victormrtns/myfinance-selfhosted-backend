// Default serving units for common foods, keyed by TACO id (names checked against taco.csv).
export const TACO_UNITS: Record<number, { unitName: string; unitGrams: number }> = {
  3: { unitName: 'colher de sopa', unitGrams: 25 },   // Arroz, tipo 1, cozido
  7: { unitName: 'colher de sopa', unitGrams: 15 },   // Aveia, flocos, crua
  52: { unitName: 'fatia', unitGrams: 25 },           // Pão, trigo, forma, integral
  53: { unitName: 'pão', unitGrams: 50 },             // Pão, trigo, francês
  182: { unitName: 'banana', unitGrams: 70 },         // Banana, prata, crua
  222: { unitName: 'maçã', unitGrams: 130 },          // Maçã, Fuji, com casca, crua
  458: { unitName: 'copo (200 ml)', unitGrams: 206 }, // Leite, de vaca, integral
  488: { unitName: 'ovo', unitGrams: 50 },            // Ovo, de galinha, inteiro, cozido/10minutos
  489: { unitName: 'ovo', unitGrams: 50 },            // Ovo, de galinha, inteiro, cru
  490: { unitName: 'ovo', unitGrams: 50 },            // Ovo, de galinha, inteiro, frito
  561: { unitName: 'concha', unitGrams: 80 },         // Feijão, carioca, cozido
};
