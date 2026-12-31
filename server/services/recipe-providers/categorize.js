const FALLBACK_CATEGORY = "Diverse";

const RULES = [
  ["Konserves", /på dåse|konserves|tomatpuré|tomatpure|kokosmælk|syltede|soltørrede/i],
  ["Olie og eddike", /olie|eddike|balsamico/i],
  ["Krydderier", /tørret|stødt|krydderi|bouillon|salt|^peber$|karry$|paprika$|kanel|muskat|spidskommen/i],
  ["Saucer og dressinger", /sauce|sovs|dressing|pesto|remoulade|sennep|chutney|kulør|ketchup|mayonnaise|karrypasta/i],
  ["Pålæg", /serranoskinke|kogt skinke|^skinke$|skinkestrimler|skinketern|pepperoni|roastbeef i skiver/i],
  ["Fjerkræ", /kylling|kalkun|andebryst|andekød|hønsekød/i],
  ["Oksekød", /oksekød|oksemørbrad|oksefilet|roastbeef|kalvekød|bøf/i],
  ["Svinekød", /svinekød|grisekød|bacon|flæsk|kotelet|nakkefilet|pølse|salsiccia|svinemørbrad/i],
  ["Fisk og skaldyr", /fisk|laks|torsk|rejer|tun|musling|makrel/i],
  ["Mejeri og æg", /mælk|fløde|smør|yoghurt|creme fraiche|mozzarella|parmesan|cheddar|burrata|feta|æg|ost$/i],
  ["Pasta, ris og gryn", /pasta|spaghetti|tortellini|gnocchi|nudler|ris$|havregryn|suppehorn|bulgur|couscous/i],
  ["Mel, sukker og bagning", /mel$|sukker|gær|bagepulver|natron|honning|rasp|vanilje/i],
  ["Brød og bagværk", /brød|boller|tortilla|ciabatta|tarteletter|butterdej|pita/i],
  ["Frugt og grønt", /kartof|løg|tomat|gulerod|peberfrugt|salat|spinat|agurk|broccoli|blomkål|spidskål|citron|lime|banan|æble|avocado|asparges|persille|basilikum|timian|rosmarin|dild|ingefær|koriander|estragon|selleri|græskar|jordskok|champignon|svampe|bønner|ærter|majs|chili|squash|rodfrugt/i],
  ["Drikkevarer", /^vand$|juice|sodavand|kaffe|^te$|^øl$|^vin$/i],
  ["Snacks og slik", /chokolade|slik|chips|peanuts|popcorn/i],
  ["Færdigretter og rester", /færdigret|rester/i]
];

const LABELS = {
  "fruit & vegetables": "Frugt og grønt",
  "frugt og grønt": "Frugt og grønt",
  "obst & gemüse": "Frugt og grønt",
  "dairy": "Mejeri og æg",
  "milchprodukte": "Mejeri og æg",
  "mejeri og æg": "Mejeri og æg",
  "oils": "Olie og eddike",
  "spices": "Krydderier",
  "krydderier": "Krydderier",
  "bakery": "Brød og bagværk",
  "backwaren": "Brød og bagværk"
};

export function categorizeIngredient({ labelName, foodName } = {}) {
  const name = String(foodName || "").trim();
  for (const [category, pattern] of RULES) {
    if (pattern.test(name)) return category;
  }
  return LABELS[String(labelName || "").trim().toLowerCase()]
    || FALLBACK_CATEGORY;
}
