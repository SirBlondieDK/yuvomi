import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.window = { yuvomi: {} };
const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
const { announceTransfer } = await import('../public/utils/kitchen-transfer.ts');

test('only confirmed reservations with ingredient IDs offer a stock-only undo, subject to access', async () => {
  const toasts = [];
  const posts = [];
  globalThis.window.yuvomi.showToast = (...args) => toasts.push(args);
  globalThis.__apiStub = { get: async () => ({ data: {} }), post: async (...args) => { posts.push(args); return { data: {} }; } };
  const access = shopping => setPermissions({ admin: false, modules: { shopping, meals: 'write' }, widgets: {}, capabilities: {} });
  const action = (reserved, ingredientIds) => {
    announceTransfer({ message: 'Test', reserved, ingredientIds });
    return toasts.at(-1)[3];
  };
  try {
    access('write');
    assert.equal(action(0, [5]), null);
    assert.equal(action(1, []), null);
    await action(1, [5])();
    assert.deepEqual(posts, [['/shopping/items/undo-transfer', { ids: [], ingredient_ids: [5] }]]);
    access('read');
    assert.equal(action(1, [5]), null);
  } finally {
    clearPermissions();
    delete globalThis.__apiStub;
  }
});
