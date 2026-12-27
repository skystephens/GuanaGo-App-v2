import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import reservationsRoutes from '../backend/routes/reservations.js';
import paymentsRoutes from '../backend/routes/payments.js';
import { config } from '../backend/config.js';
import { isAllowedReadOnlyPath } from '../backend/mcp/server.js';

async function startTestServer(app) {
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

function signedApprovedEvent(secret) {
  const event = {
    event: 'transaction.updated',
    data: {
      transaction: {
        id: 'wompi-tx-123456',
        reference: 'GG-rec12345678901234-1712345678',
        status: 'APPROVED',
        amount_in_cents: 100000,
        currency: 'COP',
        payment_method_type: 'CARD',
      },
    },
    timestamp: 1712345678,
    signature: {
      properties: ['transaction.id', 'transaction.status', 'transaction.amount_in_cents'],
    },
  };
  const signedValues = event.signature.properties
    .map((propertyPath) => propertyPath.split('.').reduce((value, key) => value[key], event.data))
    .join('');
  event.signature.checksum = createHash('sha256')
    .update(`${signedValues}${event.timestamp}${secret}`)
    .digest('hex');
  return event;
}

test('reservation voucher lists and all-reservations endpoint require admin authorization', async (t) => {
  const app = express();
  app.use(express.json());
  app.use('/api/reservations', reservationsRoutes);
  const server = await startTestServer(app);
  t.after(() => server.close());
  const nonAdminToken = jwt.sign({ role: 'tourist' }, config.jwtSecret);

  for (const path of [
    '/api/reservations/vouchers',
    '/api/reservations/vouchers/civitatis-servicios',
    '/api/reservations/vouchers/example-id',
    '/api/reservations/all',
  ]) {
    const anonymous = await fetch(`${server.url}${path}`);
    assert.equal(anonymous.status, 401);

    const nonAdmin = await fetch(`${server.url}${path}`, {
      headers: { Authorization: `Bearer ${nonAdminToken}` },
    });
    assert.equal(nonAdmin.status, 403);
  }
});

test('Wompi webhook fails closed without its event secret', async (t) => {
  const previousSecret = process.env.WOMPI_EVENTS_SECRET;
  delete process.env.WOMPI_EVENTS_SECRET;
  const app = express();
  app.use(express.json());
  app.use('/api/payments', paymentsRoutes);
  const server = await startTestServer(app);
  t.after(async () => {
    await server.close();
    if (previousSecret === undefined) delete process.env.WOMPI_EVENTS_SECRET;
    else process.env.WOMPI_EVENTS_SECRET = previousSecret;
  });

  const response = await fetch(`${server.url}/api/payments/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(signedApprovedEvent('unused-secret')),
  });
  assert.equal(response.status, 503);
});

test('Wompi retries with the same transaction ID do not repeat Airtable mutations', async (t) => {
  const secret = 'test-events-secret';
  const previous = {
    secret: process.env.WOMPI_EVENTS_SECRET,
    airtableKey: process.env.AIRTABLE_API_KEY,
    airtableBase: process.env.AIRTABLE_BASE_ID,
    fetch: globalThis.fetch,
  };
  process.env.WOMPI_EVENTS_SECRET = secret;
  process.env.AIRTABLE_API_KEY = 'test-airtable-key';
  process.env.AIRTABLE_BASE_ID = 'test-base';

  const paymentRecords = [];
  let quotationUpdates = 0;
  let paymentCreates = 0;
  globalThis.fetch = async (url, options = {}) => {
    if (url.includes('/Pagos?')) return Response.json({ records: paymentRecords });
    if (url.includes('/CotizacionesGG/')) {
      quotationUpdates += 1;
      return Response.json({ id: 'rec12345678901234' });
    }
    if (url.endsWith('/Pagos') && options.method === 'POST') {
      paymentCreates += 1;
      paymentRecords.push({ fields: JSON.parse(options.body).fields });
      return Response.json({ id: 'rec-payment' });
    }
    throw new Error(`Unexpected Airtable request: ${options.method || 'GET'}`);
  };

  const app = express();
  app.use(express.json());
  app.use('/api/payments', paymentsRoutes);
  const server = await startTestServer(app);
  t.after(async () => {
    await server.close();
    globalThis.fetch = previous.fetch;
    if (previous.secret === undefined) delete process.env.WOMPI_EVENTS_SECRET;
    else process.env.WOMPI_EVENTS_SECRET = previous.secret;
    if (previous.airtableKey === undefined) delete process.env.AIRTABLE_API_KEY;
    else process.env.AIRTABLE_API_KEY = previous.airtableKey;
    if (previous.airtableBase === undefined) delete process.env.AIRTABLE_BASE_ID;
    else process.env.AIRTABLE_BASE_ID = previous.airtableBase;
  });

  const event = signedApprovedEvent(secret);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await previous.fetch(`${server.url}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    });
    assert.equal(response.status, 200);
  }

  assert.equal(quotationUpdates, 1);
  assert.equal(paymentCreates, 1);
  assert.equal(paymentRecords[0].fields.Transaction_ID, event.data.transaction.id);
});

test('MCP read paths reject encoded paths, traversal, and private reservation endpoints', () => {
  assert.equal(isAllowedReadOnlyPath('/api/services'), true);
  assert.equal(isAllowedReadOnlyPath('/api/directory/slug/local-guide'), true);
  assert.equal(isAllowedReadOnlyPath('/api/reservations/all'), false);
  assert.equal(isAllowedReadOnlyPath('/api/services/%2e%2e/reservations'), false);
  assert.equal(isAllowedReadOnlyPath('/api/services//private'), false);
});
