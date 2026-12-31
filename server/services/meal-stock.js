import { calculatePantryShortfall } from './pantry-shortfall.js';
import { ensurePantryReservations, reservePantryStock } from './pantry-reservations.js';
import { handOverToShoppingList, previewHandover, previewItems, shoppingNameKey } from './kitchen-handover.js';
import { todayKey } from '../utils/timezone.js';

export function previewMealStock(database, listId, counted, whole, usual, today = todayKey(database)) {
  const { rows, covered } = calculatePantryShortfall(database, counted.ingredients, { today });
  const items = previewItems(database, listId, rows, usual);
  const keys = new Set(items.map(i => shoppingNameKey(i.name)));
  const selected = new Set(counted.ingredients.map(i => shoppingNameKey(i.name)));
  for (const item of previewItems(database, listId, whole.rows, usual)) {
    const key = shoppingNameKey(item.name);
    if (!keys.has(key)) items.push(selected.has(key) ? { ...item, quantity: '0', outcome: 'skipped', covered: true } : item);
  }
  return { ...previewHandover(database, listId, rows), items, ...(covered.length ? { reserved: covered.length } : {}) };
}

// The caller owns the transaction, including materialisation and list writes.
export function transferMealStock(database, listId, source, enabled, today) {
  if (!enabled) return handOverToShoppingList(database,listId,source.rows,{ addAmounts: true });
  ensurePantryReservations(database);
  const { rows, covered } = calculatePantryShortfall(database, source.ingredients, { today: today ?? todayKey(database) });
  const result = handOverToShoppingList(database,listId,rows,{ addAmounts: true });
  const marked = new Set(result.ingredient_ids);
  const mark = database.prepare('UPDATE meal_ingredients SET on_shopping_list=1 WHERE id=? AND on_shopping_list=0');
  for (const entry of covered) {
    const id = entry.ingredient_id;
    if (!marked.has(id)) {
      if (!id || !mark.run(id).changes) throw new Error('Meal ingredient changed during transfer');
      result.ingredient_ids.push(id);
      marked.add(id);
    }
    reservePantryStock(database,id,entry.product_id,entry.quantity);
  }
  return covered.length ? { ...result, reserved: covered.length } : result;
}
