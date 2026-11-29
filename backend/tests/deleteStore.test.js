const { request } = require('./helpers/app');
const { createActiveStoreWithAdmin, createProduct, createSuperAdmin, superToken, createUser } = require('./helpers/factories');
const { pool } = require('../src/config/db');

describe('Super Admin deletes a store that has real history', () => {
  it('a store with sales, refunds, online orders, purchase orders and staff is deleted', async () => {
    const { store, token } = await createActiveStoreWithAdmin();
    const A = { Authorization: `Bearer ${token}` };
    await createUser(store.id, { role: 'cashier' });
    const p = await createProduct(store.id, { costPrice: 100 });
    await pool.query('UPDATE products SET shelf_qty = 20 WHERE id = $1', [p.id]);
    // A paid sale and a refund
    const order = (await request().post(`/api/stores/${store.id}/orders`).set(A).send({})).body;
    await request().post(`/api/stores/${store.id}/orders/${order.id}/items`).set(A).send({ productId: p.id, quantity: 2 });
    const paid = await request().post(`/api/stores/${store.id}/orders/${order.id}/pay`).set(A).send({ paymentMethod: 'cash' });
    const item = (await pool.query('SELECT id FROM order_items WHERE order_id = $1', [order.id])).rows[0];
    await request().post(`/api/stores/${store.id}/orders/${order.id}/refund`).set(A).send({ items: [{ orderItemId: item.id, quantity: 1 }], method: 'cash', reason: 'test' });
    // An online order
    await request().post(`/api/marketplace/${store.id}/orders`).send({ items: [{ productId: p.id, quantity: 1 }], guestName: 'Ada', guestPhone: '0803', fulfilmentMethod: 'pickup' });
    expect(paid.status).toBeLessThan(300);

    const sa = { Authorization: `Bearer ${superToken(await createSuperAdmin())}` };
    const del = await request().delete(`/api/super/stores/${store.id}`).set(sa);
    expect(del.body.error || '').toBe('');
    expect(del.status).toBe(204);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM products WHERE store_id = $1', [store.id])).rows[0].n).toBe(0);
  });
});

describe('Lock / unlock a store', () => {
  it('Super Admin unlocks a store locked for non-payment and its staff can work again', async () => {
    const { createActiveStoreWithAdmin, createSuperAdmin, superToken } = require('./helpers/factories');
    const { pool } = require('../src/config/db');
    const { store, token } = await createActiveStoreWithAdmin();
    const sa = { Authorization: `Bearer ${superToken(await createSuperAdmin())}` };
    await pool.query('UPDATE stores SET locked = true WHERE id = $1', [store.id]);
    const blocked = await request().get(`/api/stores/${store.id}/products`).set('Authorization', `Bearer ${token}`);
    expect(blocked.body.code).toBe('STORE_LOCKED');
    expect((await request().patch(`/api/super/stores/${store.id}`).set(sa).send({ locked: false })).status).toBe(200);
    expect((await request().get(`/api/stores/${store.id}/products`).set('Authorization', `Bearer ${token}`)).status).toBe(200);
  });
});

describe('Unlock for a number of days', () => {
  it('stays unlocked during the period, then locks again by itself', async () => {
    const { createActiveStoreWithAdmin, createSuperAdmin, superToken } = require('./helpers/factories');
    const { relockExpiredUnlocks } = require('../src/jobs/billingJob');
    const { store } = await createActiveStoreWithAdmin();
    const sa = { Authorization: `Bearer ${superToken(await createSuperAdmin())}` };
    await pool.query('UPDATE stores SET locked = true WHERE id = $1', [store.id]);
    expect((await request().patch(`/api/super/stores/${store.id}`).set(sa).send({ locked: false, unlockDays: 0 })).status).toBe(400);
    const r = await request().patch(`/api/super/stores/${store.id}`).set(sa).send({ locked: false, unlockDays: 3 });
    expect(r.status).toBe(200);
    expect(r.body.locked).toBe(false);
    const days = (new Date(r.body.unlocked_until) - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(2.9); expect(days).toBeLessThan(3.1);
    await relockExpiredUnlocks();
    expect((await pool.query('SELECT locked FROM stores WHERE id = $1', [store.id])).rows[0].locked).toBe(false); // still in the period
    await pool.query("UPDATE stores SET unlocked_until = now() - interval '1 minute' WHERE id = $1", [store.id]); // time is up
    await relockExpiredUnlocks();
    const after = (await pool.query('SELECT locked, unlocked_until FROM stores WHERE id = $1', [store.id])).rows[0];
    expect(after).toEqual({ locked: true, unlocked_until: null });
    // Unlocking with no days is for good.
    const forGood = await request().patch(`/api/super/stores/${store.id}`).set(sa).send({ locked: false });
    expect(forGood.body.unlocked_until).toBeNull();
  });
});
