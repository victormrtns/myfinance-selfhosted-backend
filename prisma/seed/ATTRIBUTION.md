# TACO

`taco.csv` vem da Tabela Brasileira de Composição de Alimentos (TACO), 4ª edição revisada e ampliada,
NEPA/UNICAMP, 2011 (https://www.nepa.unicamp.br/taco/), no formato CSV publicado pelo projeto
taco-api (https://github.com/isaquetdiniz/taco-api, licença MIT, © 2022 Isaque Diniz).
Valores "Tr" (traço), "NA" e "*" são importados como 0; carboidratos negativos, como 0.
Leite integral (458) e desnatado UHT (457) vêm sem energia e macros na TACO ("*"); usamos os valores do USDA FoodData Central para esses dois itens.
