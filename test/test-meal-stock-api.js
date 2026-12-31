import test from 'node:test';
import assert from 'node:assert/strict';
import { createContactsMealsApp } from './contacts-meals-app.js';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'test-secret';
const db = (await import('../server/db.js')).get();
const { resolvePermissions, buildSessionModuleAccess } = await import('../server/authorize/index.ts');
const { assignPantryProduct } = await import('../server/services/pantry-products.js');

test('meal plan → preview → reserve → consume → undo both operations', async (t) => {
  const uid = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role,family_role) VALUES('cook','Cook','x','member','parent')").run().lastInsertRowid);
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(uid);
  const app = await createContactsMealsApp({
    mount: ['meals'],
    auth(req,res,next) {
      req.authUserId = uid;
      req.authRole = user.role;
      req.session = {userId:uid,role:user.role};
      req.sessionModuleAccess = buildSessionModuleAccess(resolvePermissions(db,user));
      next();
    },
    after: [
      ['/api/v1/shopping',(await import('../server/routes/shopping/index.ts')).default],
      ['/api/v1/recipes',(await import('../server/routes/recipes.js')).default],
      ['/api/v1/pantry',(await import('../server/routes/pantry.js')).default],
    ],
  });
  const server = app.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await new Promise(resolve=>server.once('listening',resolve));
  async function post(url,body,status=200) {
    const response = await fetch('http://127.0.0.1:'+server.address().port+'/api/v1/'+url,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status,status,JSON.stringify(data));
    return data.data;
  }
  const insert = (sql,...args)=>Number(db.prepare(sql).run(...args).lastInsertRowid);
  const list = insert("INSERT INTO shopping_lists(name,created_by) VALUES ('Test',?)",uid);
  const batch = insert("INSERT INTO pantry_items(name,quantity,unit,created_by) VALUES ('Mel',500,'g',?)",uid);
  assignPantryProduct(db,batch,{userId:uid});
  db.prepare("INSERT INTO pantry_product_matches(ingredient_key,product_id,confirmed_by) SELECT 'mel',product_id,? FROM pantry_items WHERE id=?").run(uid,batch);
  const recipe = insert("INSERT INTO recipes(title,servings,created_by) VALUES('Test',2,?)",uid);
  insert("INSERT INTO recipe_ingredients(recipe_id,name,quantity,category) VALUES(?,'Mel','200 g','Mel')",recipe);
  const date='2027-01-03';
  const meal = await post('meals',{date,meal_type:'lunch',title:'Test',recipe_id:recipe,ingredients:[{name:'Mel',quantity:'600 g'}]},201);
  const url = 'shopping/'+list+'/import-meal-plan';
  const range = {from:date,to:date};
  const stock = ()=>db.prepare('SELECT quantity FROM pantry_items WHERE id=?').get(batch).quantity;
  const reserved = ()=>db.prepare('SELECT COALESCE(SUM(quantity),0) n FROM pantry_reservations').get().n;
  assert.equal((await post(url,{...range,preview:true})).items[0].quantity,'100 g');
  const transfer = await post(url,range);
  assert.equal(reserved(),500);
  assert.equal(stock(),500);
  assert.equal((await post(url,range)).transferred,0);
  const take = 'recipes/'+recipe+'/take-from-pantry';
  await post(take,{mealId:meal.id+100},409);
  const {changes,reservationUndo} = await post(take,{mealId:meal.id});
  assert.ok(reservationUndo);
  assert.equal(stock(),0);
  assert.equal(reserved(),0);
  await post('pantry/take/undo',{changes,reservationUndo});
  assert.equal(stock(),500);
  assert.equal(reserved(),500);
  await post('shopping/items/undo-transfer',{ids:transfer.added_ids,ingredient_ids:transfer.ingredient_ids});
  assert.equal(reserved(),0);
});
