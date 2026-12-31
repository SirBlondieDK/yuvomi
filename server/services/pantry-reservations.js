import { randomUUID } from 'node:crypto';
import { ingredientMatchKey } from '../../public/shared/ingredient-match-key.ts';

const initialized = new WeakSet();
export function ensurePantryReservations(database) {
  if (initialized.has(database) && database.prepare("SELECT 1 FROM sqlite_master WHERE name='pantry_take_receipts'").get()) return;
  database.exec(`
    CREATE TABLE IF NOT EXISTS pantry_reservations (
      ingredient_id INTEGER PRIMARY KEY
        REFERENCES meal_ingredients(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL
        REFERENCES pantry_products(id) ON DELETE CASCADE,
      quantity REAL NOT NULL CHECK(quantity > 0),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_pantry_reservations_product
      ON pantry_reservations(product_id);
    CREATE TRIGGER IF NOT EXISTS pantry_release_on_unmark
    AFTER UPDATE OF on_shopping_list ON meal_ingredients
    WHEN NEW.on_shopping_list = 0
    BEGIN
      DELETE FROM pantry_reservations
      WHERE ingredient_id = NEW.id;
    END;

    CREATE TRIGGER IF NOT EXISTS pantry_release_on_edit
    AFTER UPDATE OF name, quantity, meal_id ON meal_ingredients
    WHEN OLD.name IS NOT NEW.name
      OR OLD.quantity IS NOT NEW.quantity
      OR OLD.meal_id IS NOT NEW.meal_id
    BEGIN
      DELETE FROM pantry_reservations
      WHERE ingredient_id = NEW.id;
    END;

    CREATE TRIGGER IF NOT EXISTS pantry_release_on_delete
    AFTER DELETE ON meal_ingredients
    BEGIN
      DELETE FROM pantry_reservations
      WHERE ingredient_id = OLD.id;
    END;

  `);
  if (!database.prepare('PRAGMA table_info(pantry_reservations)').all().some(c => c.name === 'ingredient_key')) {
    database.exec('ALTER TABLE pantry_reservations ADD COLUMN ingredient_key TEXT');
    const update = database.prepare('UPDATE pantry_reservations SET ingredient_key=? WHERE ingredient_id=?');
    for (const row of database.prepare('SELECT i.name,i.id FROM meal_ingredients i JOIN pantry_reservations r ON r.ingredient_id=i.id').all()) {
      update.run(ingredientMatchKey(row.name), row.id);
    }
  }
  database.exec(`
    CREATE TABLE IF NOT EXISTS pantry_take_receipts (
      token TEXT PRIMARY KEY, changes_json TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pantry_take_releases (
      token TEXT NOT NULL REFERENCES pantry_take_receipts(token) ON DELETE CASCADE,
      ingredient_id INTEGER NOT NULL REFERENCES meal_ingredients(id) ON DELETE CASCADE,
      ingredient_key TEXT NOT NULL, product_id INTEGER NOT NULL REFERENCES pantry_products(id) ON DELETE CASCADE,
      quantity REAL NOT NULL, PRIMARY KEY(token,ingredient_id)
    );
    CREATE TRIGGER IF NOT EXISTS pantry_reset_changed_ingredient
    AFTER UPDATE OF name,quantity,meal_id ON meal_ingredients
    WHEN OLD.name IS NOT NEW.name OR OLD.quantity IS NOT NEW.quantity OR OLD.meal_id IS NOT NEW.meal_id
    BEGIN
      UPDATE meal_ingredients SET on_shopping_list=0 WHERE id=NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS pantry_forget_undo
    AFTER UPDATE OF on_shopping_list ON meal_ingredients WHEN NEW.on_shopping_list=0
    BEGIN
      DELETE FROM pantry_take_releases WHERE ingredient_id=NEW.id;
      DELETE FROM pantry_reservations WHERE ingredient_id=NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS pantry_reset_recipe
    AFTER UPDATE OF recipe_id ON meals WHEN NEW.recipe_id IS NOT OLD.recipe_id
    BEGIN
      UPDATE meal_ingredients SET on_shopping_list=0 WHERE meal_id=NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS pantry_reset_unit
    AFTER UPDATE OF unit ON pantry_products WHEN OLD.unit IS NOT NEW.unit
    BEGIN
      UPDATE meal_ingredients SET on_shopping_list=0 WHERE id IN
        (SELECT ingredient_id FROM pantry_reservations WHERE product_id=OLD.id);
      DELETE FROM pantry_take_releases WHERE product_id=OLD.id;
    END;
  `);
  for (const event of ['DELETE','UPDATE']) {
    database.exec(`CREATE TRIGGER IF NOT EXISTS pantry_unlink_${event}
      BEFORE ${event} ON pantry_product_matches
      ${event === 'UPDATE' ? 'WHEN OLD.product_id IS NOT NEW.product_id OR OLD.ingredient_key IS NOT NEW.ingredient_key' : ''}
      BEGIN
        UPDATE meal_ingredients SET on_shopping_list=0 WHERE id IN
          (SELECT ingredient_id FROM pantry_reservations WHERE ingredient_key=OLD.ingredient_key AND product_id=OLD.product_id);
        DELETE FROM pantry_take_releases WHERE ingredient_key=OLD.ingredient_key AND product_id=OLD.product_id;
      END;`);
  }
  initialized.add(database);
}

export function reservedPantryStock(database) {
  if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pantry_reservations'").get()) return new Map();
  const rows = database.prepare(`
    SELECT r.product_id, SUM(r.quantity) AS quantity
    FROM pantry_reservations r
    JOIN meal_ingredients i ON i.id = r.ingredient_id
    WHERE i.on_shopping_list = 1
    GROUP BY r.product_id
  `).all();

  return new Map(
    rows.map(row => [
      row.product_id,
      Number(row.quantity)
    ])
  );
}

export function reservePantryStock(
  database, ingredientId, productId, quantity
) {
  if (!Number.isFinite(quantity) || quantity <= 0) return;

  database.prepare(`
    INSERT INTO pantry_reservations
      (ingredient_id, product_id, quantity, ingredient_key)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(ingredient_id) DO UPDATE SET
      product_id = excluded.product_id,
      quantity = excluded.quantity, ingredient_key = excluded.ingredient_key
  `).run(ingredientId, productId, quantity, ingredientMatchKey(database.prepare('SELECT name FROM meal_ingredients WHERE id=?').get(ingredientId).name));
}

export function releasePantryReservation(
  database, ingredientId
) {
  database.prepare(`
    DELETE FROM pantry_reservations
    WHERE ingredient_id = ?
  `).run(ingredientId);
}

const round = n => Math.round(n * 100) / 100;
const receiptKey = changes => JSON.stringify(changes.map(c => [c.pantry_item_id, c.quantity_taken]));

// Only real deductions can release stock. Keep the undo data on the server.
export function releaseTaken(database, mealId, result) {
  if (!result.changes.length) return;
  ensurePantryReservations(database);
  const token = randomUUID();
  database.prepare('DELETE FROM pantry_take_receipts WHERE created_at < ?').run(Date.now() - 86400000);
  database.prepare('INSERT INTO pantry_take_receipts VALUES (?,?,?)').run(token, receiptKey(result.changes), Date.now());
  const rows = database.prepare(`
    SELECT r.* FROM pantry_reservations r JOIN meal_ingredients i ON i.id=r.ingredient_id
    WHERE i.meal_id=? AND r.product_id=? AND r.ingredient_key=? ORDER BY i.position,i.id`);
  for (const item of result.taken) {
    let left = item.quantity_taken;
    for (const r of rows.all(mealId, item.pantry_product_id, ingredientMatchKey(item.name))) {
      if (left <= 0) break;
      const used = Math.min(left,r.quantity);
      database.prepare(`INSERT INTO pantry_take_releases VALUES (?,?,?,?,?)
        ON CONFLICT(token,ingredient_id) DO UPDATE SET quantity=quantity+excluded.quantity`)
        .run(token,r.ingredient_id,r.ingredient_key,r.product_id,used);
      if (used === r.quantity) releasePantryReservation(database,r.ingredient_id);
      else reservePantryStock(database,r.ingredient_id,r.product_id,round(r.quantity-used));
      left = round(left-used);
    }
  }
  result.reservationUndo = token;
}

export function undoMealTake(database, token, changes, restore) {
  ensurePantryReservations(database);
  const receipt = database.prepare('SELECT * FROM pantry_take_receipts WHERE token=?').get(token);
  if (!receipt || receipt.changes_json !== receiptKey(changes)) return null;
  const item = database.prepare('SELECT product_id, unit FROM pantry_items WHERE id=?');
  const batches = changes.map(c => item.get(c.pantry_item_id));
  if (batches.some(b => !b)) return null;
  const result = restore();
  const rows = database.prepare(`
    SELECT u.*,COALESCE(r.quantity,0) AS existing,p.unit FROM pantry_take_releases u
    JOIN meal_ingredients i ON i.id=u.ingredient_id AND i.on_shopping_list=1
    JOIN pantry_product_matches m ON m.ingredient_key=u.ingredient_key AND m.product_id=u.product_id
    JOIN pantry_products p ON p.id=u.product_id
    LEFT JOIN pantry_reservations r ON r.ingredient_id=i.id
    WHERE u.token=?`).all(token);
  for (const row of rows) {
    if (batches.some(b => b.product_id===row.product_id && b.unit===row.unit)) {
      reservePantryStock(database,row.ingredient_id,row.product_id,round(row.quantity+row.existing));
    }
  }
  database.prepare('DELETE FROM pantry_take_receipts WHERE token=?').run(token);
  return result;
}
