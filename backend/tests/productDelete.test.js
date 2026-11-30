const { request } = require('./helpers/app');
const { createActiveStoreWithAdmin, createProduct, createUser, tokenFor } = require('./helpers/factories');
const { pool } = require('../src/config/db');

const A = (token) => ({ Authorization: `Bearer ${token}` });

describe('Deleting products', () => {
  it('deletes unused products for good and archives ones with sales', async () => {
    const { store, token } = await createActiveStoreWithAdmin();
    const unused = await createProduct(store.id, { sku: 'DEL-1' });
    const unused2 = await createProduct(store.id, { sku: 'DEL-2' });
    const sold = await createProduct(store.id, { sku: 'SOLD-1', shelfQty: 5 });
    const order = await request().post(`/api/stores/${store.id}/orders`).set(A(token)).send({});
    const line = await request().post(`/api/stores/${store.id}/orders/${order.body.id}/items`).set(A(token)).send({ productId: sold.id, quantity: 1 });
    expect(line.status).toBe(201);

    const other = await createActiveStoreWithAdmin();
    const foreign = await createProduct(other.store.id, { sku: 'NOT-MINE' });

    const r = await request().post(`/api/stores/${store.id}/products/delete`).set(A(token))
      .send({ productIds: [unused.id, unused2.id, sold.id, foreign.id] });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ deleted: 2, archived: 1, notFound: 1 });

    const { rows } = await pool.query('SELECT id, archived_at FROM products WHERE id = ANY($1::uuid[])', [[unused.id, unused2.id, sold.id, foreign.id]]);
    const byId = Object.fromEntries(rows.map((x) => [x.id, x]));
    expect(byId[unused.id]).toBeUndefined();
    expect(byId[sold.id].archived_at).not.toBeNull();
    expect(byId[foreign.id].archived_at).toBeNull(); // another store's product is untouched
  });

  it('a wrongly imported list (with opening stock) can be deleted in one go', async () => {
    const { store, token } = await createActiveStoreWithAdmin();
    await request().post(`/api/stores/${store.id}/products/import`).set(A(token))
      .send({ rows: [{ Name: 'Mouse A', Price: '100', Stock: 5 }, { Name: 'Mouse B', Price: '200', Stock: 3 }] });
    const { rows: ps } = await pool.query('SELECT id FROM products WHERE store_id = $1', [store.id]);
    const r = await request().post(`/api/stores/${store.id}/products/delete`).set(A(token)).send({ productIds: ps.map((p) => p.id) });
    expect(r.body).toMatchObject({ deleted: 2, archived: 0 });
    expect((await pool.query('SELECT count(*)::int AS n FROM products WHERE store_id = $1', [store.id])).rows[0].n).toBe(0);
  });

  it('only admins and managers can delete', async () => {
    const { store } = await createActiveStoreWithAdmin();
    const p = await createProduct(store.id, { sku: 'C-1' });
    const cashier = await createUser(store.id, { role: 'cashier' });
    const r = await request().post(`/api/stores/${store.id}/products/delete`).set(A(tokenFor(cashier))).send({ productIds: [p.id] });
    expect(r.status).toBe(403);
  });
});

describe('Simple add and edit', () => {
  it('saves the expiry typed when adding, and edits name and selling price later', async () => {
    const { store, token } = await createActiveStoreWithAdmin();
    const add = await request().post(`/api/stores/${store.id}/products`).set(A(token))
      .send({ name: 'Yoghurt', sku: `YOG-${Date.now()}`, costPrice: 400, priceMultiplier: 1.25, initialBackroomQty: 12, putOnShelf: 12, expiryDate: '2027-01-15' });
    expect(add.status).toBe(201);
    const { rows: b } = await pool.query('SELECT expiry_date::text AS d, quantity_received FROM batches WHERE product_id = $1', [add.body.id]);
    expect(b[0]).toMatchObject({ d: '2027-01-15', quantity_received: 12 });

    const edit = await request().put(`/api/stores/${store.id}/products/${add.body.id}`).set(A(token))
      .send({ name: 'Yoghurt 500ml', costPrice: 400, priceMultiplier: 600 / 400, category: 'Dairy' });
    expect(edit.status).toBe(200);
    const p = (await request().get(`/api/stores/${store.id}/products`).set(A(token))).body.find((x) => x.id === add.body.id);
    expect(p).toMatchObject({ name: 'Yoghurt 500ml', category: 'Dairy' });
    expect(Number(p.selling_price)).toBe(600);
  });
});

describe('Owner sets store room / shelf quantities', () => {
  it('saves the difference as adjustments; cashiers cannot', async () => {
    const { store, token } = await createActiveStoreWithAdmin();
    const p = await createProduct(store.id, { sku: `ST-${Date.now()}` });
    const r = await request().put(`/api/stores/${store.id}/products/${p.id}/stock`).set(A(token)).send({ backroomQty: 12, shelfQty: 5 });
    expect(r.status).toBe(200);
    expect([Number(r.body.backroom_qty), Number(r.body.shelf_qty)]).toEqual([12, 5]);
    const down = await request().put(`/api/stores/${store.id}/products/${p.id}/stock`).set(A(token)).send({ shelfQty: 2 });
    expect([Number(down.body.backroom_qty), Number(down.body.shelf_qty)]).toEqual([12, 2]);
    const { rows } = await pool.query("SELECT type, quantity FROM stock_movements WHERE product_id = $1 AND note LIKE 'Stock set%' ORDER BY created_at", [p.id]);
    expect(rows.map((x) => [x.type, Number(x.quantity)])).toEqual([['backroom_adjustment', -8], ['adjustment', 5], ['adjustment', -3]]); // the sample product starts with 20 in the store room
    expect((await request().put(`/api/stores/${store.id}/products/${p.id}/stock`).set(A(token)).send({ shelfQty: -1 })).status).toBe(400);
    const cashier = await createUser(store.id, { role: 'cashier' });
    expect((await request().put(`/api/stores/${store.id}/products/${p.id}/stock`).set(A(tokenFor(cashier))).send({ shelfQty: 9 })).status).toBe(403);
  });
});
