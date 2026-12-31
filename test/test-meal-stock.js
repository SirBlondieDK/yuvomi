import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mealPlanSource, leaveOut } from '../server/services/kitchen-handover.js';
import { previewMealStock, transferMealStock } from '../server/services/meal-stock.js';
import { takeIngredientsFromPantry, restoreTakenFromPantry } from '../server/services/pantry-take.js';
import { releaseTaken, undoMealTake, reservedPantryStock } from '../server/services/pantry-reservations.js';

const today = '2026-12-31';
function fixture() {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE meals(id INTEGER PRIMARY KEY, recipe_id INTEGER,date TEXT);
    CREATE TABLE meal_ingredients(id INTEGER PRIMARY KEY,meal_id INTEGER REFERENCES meals ON DELETE CASCADE,name TEXT,quantity TEXT,category TEXT,position INTEGER,on_shopping_list INTEGER DEFAULT 0);
    CREATE TABLE recipe_ingredients(id INTEGER PRIMARY KEY,recipe_id INTEGER,name TEXT,quantity TEXT,category TEXT);
    CREATE TABLE pantry_products(id INTEGER PRIMARY KEY,name TEXT,unit TEXT);
    CREATE TABLE pantry_product_matches(ingredient_key TEXT PRIMARY KEY,product_id INTEGER REFERENCES pantry_products ON DELETE CASCADE);
    CREATE TABLE pantry_items(id INTEGER PRIMARY KEY,product_id INTEGER,unit TEXT,quantity REAL,expires_on TEXT,version INTEGER DEFAULT 1);
    CREATE TABLE shopping_items(id INTEGER PRIMARY KEY,list_id INTEGER,name TEXT,quantity TEXT,category TEXT,added_from_meal INTEGER,is_checked INTEGER DEFAULT 0);
    CREATE TABLE sync_config(key TEXT,value TEXT);
    CREATE TABLE users(id INTEGER PRIMARY KEY,deactivated_at TEXT);
    CREATE TABLE reminders(entity_type TEXT,entity_id INTEGER);
    INSERT INTO meals VALUES (1,9,'2027-01-01'),(2,9,'2027-01-02');
    INSERT INTO recipe_ingredients VALUES(1,9,'Mel','400 g','Mel');
    INSERT INTO meal_ingredients(id,meal_id,name,quantity,category,position) VALUES(1,1,'Mel','600 g','Mel',0);
    INSERT INTO pantry_products VALUES(1,'Mel','g'),(2,'Andet','g');
    INSERT INTO pantry_product_matches VALUES('mel',1);
    INSERT INTO pantry_items VALUES(1,1,'g',750,NULL,1),(2,1,'g',500,'2000-01-01',1);
  `);
  const source = (range={from:'2027-01-01',to:'2027-01-02'},materialize=false) => mealPlanSource(d,range,{materialize});
  const run = (range, enabled=true) => transferMealStock(d,1,source(range,true),enabled,today);
  const stock = () => d.prepare('SELECT quantity FROM pantry_items WHERE id=1').get().quantity;
  const reserved = () => reservedPantryStock(d).get(1) ?? 0;
  return {d,source,run,stock,reserved};
}

test('preview respects saved six portions, excludes expired stock, no writes, then overlapping imports',()=>{
  const {d,source,run,stock,reserved}=fixture();
  const whole=source();
  const preview=previewMealStock(d,1,whole,whole,new Set(),today);
  assert.equal(preview.items[0].quantity,'250 g');
  assert.equal(d.prepare('SELECT COUNT(*) n FROM meal_ingredients').get().n,1);
  assert.equal(d.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='pantry_reservations'").get().n,0);
  const first=run({mealId:1});
  assert.deepEqual(first.ingredient_ids,[1]);
  assert.equal(first.added_ids.length,0);
  assert.equal(reserved(),600);
  assert.equal(run().added_ids.length,1);
  assert.equal(d.prepare('SELECT quantity FROM shopping_items').get().quantity,'250 g');
  assert.equal(stock(),750);
  assert.equal(reserved(),750);
  assert.deepEqual(run().ingredient_ids,[]);
  d.exec('UPDATE meal_ingredients SET on_shopping_list=0 WHERE id=1');
  assert.equal(reserved(),150);
  assert.equal(run({mealId:1}).added_ids.length,0);
  assert.equal(reserved(),750);
});
test('no permission, unconfirmed link, excluded and incompatible units',()=>{
  const {d,source,run,reserved}=fixture();
  assert.equal(leaveOut(source(),['Mel']).ingredients.length,0);
  run({mealId:1},false);
  assert.equal(reserved(),0);
  assert.equal(d.prepare('SELECT quantity FROM shopping_items').get().quantity,'600 g');
  d.exec("UPDATE recipe_ingredients SET quantity='1 dl'");
  run();
  assert.equal(reserved(),0);
  d.exec("DELETE FROM pantry_product_matches; UPDATE meal_ingredients SET on_shopping_list=0");
  run();
  assert.equal(reserved(),0);
});
test('consume and undo for one meal, including partial use and replay rejection',()=>{
  const {d,run,stock,reserved}=fixture();
  run();
  const result=takeIngredientsFromPantry(d,[{name:'Mel',quantity:'300 g',pantry_product_id:1}],{freshOnly:true});
  releaseTaken(d,1,result);
  assert.equal(stock(),450);
  assert.equal(reserved(),450);
  assert.equal(d.prepare('SELECT quantity FROM pantry_reservations WHERE ingredient_id=2').get().quantity,150);
  const undo=()=>undoMealTake(d,result.reservationUndo,result.changes,()=>restoreTakenFromPantry(d,result.changes));
  assert.equal(undoMealTake(d,result.reservationUndo,[],()=>assert.fail()),null);
  assert.equal(undo().restored,1);
  assert.equal(stock(),750);
  assert.equal(reserved(),750);
  assert.equal(undo(),null);
});
for (const sql of [
  "UPDATE meal_ingredients SET quantity='100 g' WHERE id=1",
  'UPDATE meals SET recipe_id=3 WHERE id=1',
  'DELETE FROM meals WHERE id=1',
  'UPDATE pantry_product_matches SET product_id=2',
  'DELETE FROM pantry_product_matches',
  "UPDATE pantry_products SET unit='kg' WHERE id=1",
]) test('invalidate on '+sql,()=>{
  const {d,run,reserved}=fixture();
  run({mealId:1});
  d.exec(sql);
  assert.equal(reserved(),0);
});

test('two confirmed names sharing stock, exclusions and Danish units',()=>{
  const {d,source,run,reserved}=fixture();
  d.exec(`UPDATE pantry_products SET unit='can' WHERE id=1;
    UPDATE pantry_items SET quantity=3,unit='can' WHERE id=1;
    UPDATE meal_ingredients SET quantity='2 dåser';
    UPDATE recipe_ingredients SET name='Hvedemel',quantity='2 dåser';
    INSERT INTO pantry_product_matches VALUES('hvedemel',1)`);
  const whole=source();
  const preview=previewMealStock(d,1,whole,whole,new Set(),today);
  assert.deepEqual(preview.items.map(i=>i.quantity).sort(),['0','1 dåser']);
  const filtered=previewMealStock(d,1,leaveOut(whole,['Mel']),whole,new Set(),today);
  assert.equal(filtered.added,0);
  assert.equal(filtered.items.find(i=>i.name==='Hvedemel').quantity,'0');
  run();
  assert.equal(reserved(),3);
  d.exec("DELETE FROM pantry_product_matches WHERE ingredient_key='mel'");
  assert.equal(reserved(),1);
});

test('undo after unlink cannot resurrect a reservation',()=>{
  const {d,run,stock,reserved}=fixture();
  run({mealId:1});
  const result=takeIngredientsFromPantry(d,[{name:'Mel',quantity:'600 g',pantry_product_id:1}],{freshOnly:true});
  releaseTaken(d,1,result);
  d.exec("DELETE FROM pantry_product_matches; INSERT INTO pantry_product_matches VALUES('mel',1)");
  undoMealTake(d,result.reservationUndo,result.changes,()=>restoreTakenFromPantry(d,result.changes));
  assert.equal(stock(),750);
  assert.equal(reserved(),0);
});

test('edits preserve existing shopping marks on non-reserved lines',()=>{
  const {d,run}=fixture();
  d.exec("DELETE FROM pantry_product_matches");
  run();
  d.exec("UPDATE meal_ingredients SET quantity='300 g' WHERE id=1");
  assert.equal(d.prepare('SELECT on_shopping_list FROM meal_ingredients WHERE id=1').get().on_shopping_list,1);
});
