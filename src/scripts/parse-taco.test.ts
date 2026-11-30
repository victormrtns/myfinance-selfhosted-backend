import { describe, it, expect } from 'vitest';
import { parseTacoCsv } from './parse-taco.js';

const header = '"id","description","category","humidity_percents","energy_kcal","energy_kj","protein_g","lipid_g","cholesterol_mg","carbohydrate_g"';

describe('parseTacoCsv', () => {
  it('parses quoted names with commas and numeric columns', () => {
    const csv = `${header}\n3,"Arroz, tipo 1, cozido","Cereais e derivados",69.1,128.258,536.6,2.52,0.227,NA,28.05`;
    expect(parseTacoCsv(csv)).toEqual([
      { tacoId: 3, name: 'Arroz, tipo 1, cozido', category: 'Cereais e derivados', kcal100g: 128.26, protein100g: 2.52, fat100g: 0.23, carbs100g: 28.05 },
    ]);
  });
  it('maps Tr / NA / * and negative values to 0', () => {
    const csv = `${header}\n9,"X","Y",1,Tr,1,*,NA,1,-0.02`;
    expect(parseTacoCsv(csv)[0]).toMatchObject({ kcal100g: 0, protein100g: 0, fat100g: 0, carbs100g: 0 });
  });
});
