import { ingredientMatchKey } from '../../public/shared/ingredient-match-key.ts';
import { neededFromPantry } from './pantry-take.js';
import { aggregateMealIngredients } from './shopping-import.js';

import { reservedPantryStock } from './pantry-reservations.js';

const round = n => Math.round(n * 100) / 100;

const labels = {
  pcs: 'stk',
  pkg: 'pakker',
  can: 'dåser',
  bottle: 'flasker',
  jar: 'glas',
  bag: 'poser',
  tube: 'tuber',
  roll: 'ruller',
  box: 'æsker',
  portion: 'portioner'
};

export function calculatePantryShortfall(
  database, ingredients, { today } = {}
) {
  if (!today) throw new Error('Household date required');

  const matches = database.prepare(`
    SELECT m.ingredient_key,
           p.id AS product_id,
           p.unit,
           COALESCE((
             SELECT SUM(pi.quantity)
             FROM pantry_items pi
             WHERE pi.product_id = p.id
               AND pi.unit = p.unit
               AND pi.quantity > 0
               AND (
                 pi.expires_on IS NULL
                 OR pi.expires_on >= ?
               )
           ), 0) AS stock
    FROM pantry_product_matches m
    JOIN pantry_products p ON p.id = m.product_id
  `).all(today);

  const byName = new Map(
    matches.map(m => [m.ingredient_key, m])
  );

  const reserved = reservedPantryStock(database);
  const available = new Map(
    matches.map(m => [
      m.product_id, Math.max(0, round(Number(m.stock) - (reserved.get(m.product_id) || 0)))
    ])
  );

  const missing = [];
  const covered = [];
  const unknown = [];

  for (const ingredient of ingredients) {
    const match = byName.get(
      ingredientMatchKey(ingredient.name)
    );

    if (!match) {
      missing.push(ingredient);
      unknown.push(ingredient.name);
      continue;
    }

    const need = neededFromPantry(
      ingredient.quantity, match.unit
    );

    if ('reason' in need) {
      missing.push(ingredient);
      unknown.push(ingredient.name);
      continue;
    }

    const required = round(need.amount);
    const stock = available.get(match.product_id) || 0;
    const used = Math.min(stock, required);
    const shortage = round(required - used);

    available.set(
      match.product_id, round(stock - used)
    );

    if (used > 0) {
      covered.push({
        name: ingredient.name,
        ingredient_id: ingredient.id,
        product_id: match.product_id,
        quantity: used,
        unit: match.unit
      });
    }

    if (shortage > 0) {
      missing.push({
        ...ingredient,
        quantity: `${shortage} ${
          labels[match.unit] || match.unit
        }`
      });
    }
  }

  return {
    rows: aggregateMealIngredients(missing),
    missing,
    covered,
    unknown
  };
}
