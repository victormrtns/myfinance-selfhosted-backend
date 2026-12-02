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

// TACO has "*" (no data) for the energy and macros of plain fluid milk, which would import as 0 kcal.
// Per-100 g values from USDA FoodData Central (whole milk 3.25% fat; skim milk).
export const TACO_NUTRIENT_OVERRIDES: Record<number, { kcal100g: number; protein100g: number; carbs100g: number; fat100g: number }> = {
  457: { kcal100g: 34, protein100g: 3.37, carbs100g: 4.96, fat100g: 0.08 }, // Leite, de vaca, desnatado, UHT
  458: { kcal100g: 61, protein100g: 3.15, carbs100g: 4.8, fat100g: 3.25 },  // Leite, de vaca, integral
};
