import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import cors from 'cors';
import dotenv from 'dotenv';
import fs from 'fs';
import axios from 'axios';
import { createHash, timingSafeEqual } from 'node:crypto';
import { handleMcpRequest } from './backend/mcp/server.js';

// Import routes
import authRoutes from './backend/routes/auth.js';
import servicesRoutes from './backend/routes/services.js';
import reservationsRoutes from './backend/routes/reservations.js';
import directoryRoutes from './backend/routes/directory.js';
import chatbotRoutes from './backend/routes/chatbot.js';
import taxisRoutes from './backend/routes/taxis.js';
import tasksRoutes from './backend/routes/tasks.js';
import availabilityRoutes from './backend/routes/availability.js';
import systemRoutes from './backend/routes/system.js';
import accommodationsRoutes from './backend/routes/accommodations.js';
import agentRoutes from './backend/routes/agent.js';
import quotationsRoutes from './backend/routes/quotations.js';
import storageRoutes from './backend/routes/storage.js';
import coworkRoutes from './backend/routes/cowork.js';
import publicQuoteRoutes from './backend/routes/publicQuote.js';
import publicVoucherRoutes from './backend/routes/publicVoucher.js';
import paymentsRoutes  from './backend/routes/payments.js';
import homeConfigRoutes from './backend/routes/homeConfig.js';
import paquetesIntlRoutes from './backend/routes/paquetesInternacionales.js';
import docsRoutes from './backend/routes/docs.js';
import calendarRoutes from './backend/routes/calendar.js';
import crmRoutes from './backend/routes/crm.js';
import copaIslaRoutes from './backend/routes/copaIsla.js';
import trasladosRoutes from './backend/routes/traslados.js';
import tycoonRoutes from './backend/routes/tycoon.js';
import hubRoutes      from './backend/routes/hub.js';
import leadsRoutes       from './backend/routes/leads.js';
import agentesRoutes     from './backend/routes/agentes.js';
import adminUsersRoutes  from './backend/routes/adminUsers.js';
import taxiZonesRoutes        from './backend/routes/taxiZones.js';
import disponibilidadAdmin    from './backend/routes/disponibilidadAdmin.js';
import disponibilidadProxy    from './backend/routes/disponibilidadProxy.js';

// Import middleware
import { requestLogger } from './backend/middleware/logger.js';
import { errorHandler, notFound } from './backend/middleware/errorHandler.js';
import { config } from './backend/config.js';

dotenv.config();

const app = express();
app.set('trust proxy', 1);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = config.port;

// Verificar que dist existe
const distPath = path.join(__dirname, 'dist');
console.log(`📁 Sirviendo desde: ${distPath}`);
console.log(`📁 Existe dist: ${fs.existsSync(distPath)}`);

if (fs.existsSync(distPath)) {
  console.log(`📂 Archivos en dist:`, fs.readdirSync(distPath));
}

// ==================== MIDDLEWARE ====================
const allowedCorsOrigins = new Set(config.corsOrigins);
app.use(cors({
  origin: (origin, callback) => callback(null, !origin || allowedCorsOrigins.has(origin)),
  credentials: true,
  maxAge: 600,
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(requestLogger);

// ==================== MCP SERVER ====================
const MCP_RATE_WINDOW_MS = 60_000;
const MCP_RATE_LIMIT = 60;
const mcpRateLimits = new Map();
let mcpRateLimitChecks = 0;

function auditMcp(event, fields = {}) {
  console.info(JSON.stringify({
    audit: true,
    service: 'mcp',
    event,
    timestamp: new Date().toISOString(),
    ...fields,
  }));
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function consumeMcpRateLimit(key, now) {
  const bucket = mcpRateLimits.get(key);
  if (!bucket || now - bucket.startedAt >= MCP_RATE_WINDOW_MS) {
    mcpRateLimits.set(key, { startedAt: now, count: 1 });
    return true;
  }

  bucket.count += 1;
  return bucket.count <= MCP_RATE_LIMIT;
}

function mcpRateLimit(req, res, next) {
  const now = Date.now();
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const configuredToken = process.env.MCP_AUTH_TOKEN?.trim();
  const authorization = req.get('authorization') || '';
  const bearerMatch = authorization.match(/^Bearer\s+(.+)$/i);
  const expected = Buffer.from(configuredToken || '', 'utf8');
  const suppliedTokens = [
    bearerMatch?.[1]?.trim(),
    (req.get('x-api-key') || '').trim(),
  ].filter(Boolean).map((token) => Buffer.from(token, 'utf8'));
  const tokenMatches = Boolean(configuredToken) && suppliedTokens.some((supplied) =>
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );

  const ipAllowed = consumeMcpRateLimit(`ip:${clientIp}`, now);
  const tokenAllowed = !tokenMatches ||
    consumeMcpRateLimit(`token:${digest(configuredToken)}`, now);

  mcpRateLimitChecks += 1;
  if (mcpRateLimitChecks % 256 === 0 || mcpRateLimits.size > 10_000) {
    for (const [key, bucket] of mcpRateLimits) {
      if (now - bucket.startedAt >= MCP_RATE_WINDOW_MS) mcpRateLimits.delete(key);
    }
    while (mcpRateLimits.size > 10_000) {
      mcpRateLimits.delete(mcpRateLimits.keys().next().value);
    }
  }

  if (!ipAllowed || !tokenAllowed) {
    auditMcp('rate_limited', {
      scope: !ipAllowed ? 'ip' : 'token',
    });
    res.setHeader('Retry-After', '60');
    return res.status(429).json({
      jsonrpc: '2.0',
      error: { code: -32005, message: 'MCP rate limit exceeded' },
      id: null,
    });
  }

  next();
}

app.post('/mcp', mcpRateLimit, (req, res) => {
  const configuredToken = process.env.MCP_AUTH_TOKEN?.trim();
  if (!configuredToken) {
    auditMcp('authentication_unavailable');
    return res.status(503).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'MCP_AUTH_TOKEN is not configured' },
      id: null,
    });
  }

  const expected = Buffer.from(configuredToken, 'utf8');
  const authorization = req.get('authorization') || '';
  const bearerMatch = authorization.match(/^Bearer\s+(.+)$/i);
  const bearerToken = Buffer.from(bearerMatch?.[1]?.trim() || '', 'utf8');
  const apiKey = Buffer.from((req.get('x-api-key') || '').trim(), 'utf8');
  const bearerMatches = bearerToken.length === expected.length && timingSafeEqual(bearerToken, expected);
  const apiKeyMatches = apiKey.length === expected.length && timingSafeEqual(apiKey, expected);

  if (!bearerMatches && !apiKeyMatches) {
    auditMcp('authentication_failed');
    return res.status(401).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Unauthorized MCP server' },
      id: null,
    });
  }

  res.on('finish', () => {
    auditMcp('request_completed', {
      status: res.statusCode,
    });
  });
  return handleMcpRequest(req, res);
});
console.log('✅ Endpoint MCP registrado en POST /mcp');

app.get('/mcp', (_req, res) => res.status(405).json({
  jsonrpc: '2.0',
  error: { code: -32000, message: 'Method not allowed. Use POST.' },
  id: null,
}));

app.delete('/mcp', (_req, res) => res.status(405).json({
  jsonrpc: '2.0',
  error: { code: -32000, message: 'Method not allowed. Use POST.' },
  id: null,
}));

// Proxy de Airtable para GuiaSAI-B2B (reemplaza proxy.php de WordPress).
// DEBE ir ANTES de express.static: el build del B2B copia public/api/proxy.php a
// dist/agencias/api/ y, si static va primero, se sirve el código fuente PHP en vez de ejecutar este proxy.
// El frontend llama: /agencias/api/proxy.php?path=/v0/BASE/TABLA?...
app.all('/agencias/api/proxy.php', airtableRateLimit, (req, res) =>
  forwardToAirtable(req, res, String(req.query.path || ''))
);

// Static files — los archivos con hash (JS/CSS de Vite) se cachean agresivo
// porque su nombre cambia con cada build. index.html NUNCA debe cachearse:
// es el que le dice al navegador cuál es el hash actual del bundle.
app.use((req, res, next) => (req.path.endsWith('.php') ? res.status(404).end() : next()));
app.use(express.static(distPath, { 
  maxAge: '1h',
  etag: false,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('index.html')) {
      res.setHeader('Cache-Control', 'no-store');
    }
  },
}));

// ==================== API ROUTES ====================

import validateAdminPinRoutes from './backend/routes/validateAdminPin.js';
import airtableProxyRoutes, { forwardToAirtable, rateLimit as airtableRateLimit } from './backend/routes/airtableProxy.js';
import debugRoutes from './backend/routes/debug.js';
import userAuthRoutes from './backend/routes/userAuth.js';
import firebaseAuthRoutes from './backend/routes/firebaseAuth.js';
console.log('🔧 Configurando rutas API...');

app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    timestamp: new Date().toISOString(),
    environment: config.nodeEnv,
    version: '1.0.0'
  });
});

// Diagnóstico de configuración (para verificar variables de entorno en producción)
app.get('/api/config-check', (req, res) => {
  const airtableKey = process.env.AIRTABLE_API_KEY;
  const airtableBase = process.env.AIRTABLE_BASE_ID;
  
  res.json({
    timestamp: new Date().toISOString(),
    environment: config.nodeEnv,
    airtable: {
      hasApiKey: Boolean(airtableKey),
      hasBaseId: Boolean(airtableBase),
      baseId: airtableBase || 'NOT_SET'
    },
    envVarsLoaded: Object.keys(process.env).filter(k => k.startsWith('AIRTABLE') || k.startsWith('VITE')).length
  });
});

// Proxy seguro de Airtable (el token vive solo en el servidor)
app.use('/api/airtable', airtableProxyRoutes);

// Auth routes
app.use('/api/auth', authRoutes);

// User authentication routes (register/login)
app.use('/api/user-auth', userAuthRoutes);

// Firebase authentication routes
app.use('/api/firebase-auth', firebaseAuthRoutes);

// Admin PIN validation route
app.use('/api/validate-admin-pin', validateAdminPinRoutes);

// DEBUG routes (desarrollo)
app.use('/api/debug', debugRoutes);

// Services routes
app.use('/api/services', servicesRoutes);

// Reservations routes
app.use('/api/reservations', reservationsRoutes);

// Availability Requests routes
app.use('/api/availability-requests', availabilityRoutes);

// Directory routes
app.use('/api/directory', directoryRoutes);

// Chatbot routes
app.use('/api/chatbot', chatbotRoutes);

// Taxi routes
app.use('/api/taxis', taxisRoutes);

// Taxi zone editor — guarda/lee polígonos GPS de las 5 zonas
app.use('/api/taxi-zones', taxiZonesRoutes);

// Tasks routes (Panel de Tareas + Make.com)
app.use('/api/tasks', tasksRoutes);

// System routes (estructura backend)
app.use('/api/system', systemRoutes);

// Accommodations submissions routes
app.use('/api/accommodations', accommodationsRoutes);

// Agent IA multi-modo (turista / cotizador / admin) + Firestore
app.use('/api/agent', agentRoutes);

// Quotations (cotizaciones B2B)
app.use('/api/quotations', quotationsRoutes);

// Cowork B2B — catálogo OTA y calculadora grupos
app.use('/api/cowork', coworkRoutes);

// Firebase Storage (imágenes de servicios)
app.use('/api/storage', storageRoutes);

console.log('✅ Rutas API configuradas');

// ==================== GUIASAI B2B ====================
const agenciasDistPath = path.join(__dirname, 'dist', 'agencias');

// (El proxy de Airtable del B2B está definido arriba, antes de express.static)
// Archivos estáticos de GuiaSAI-B2B
app.use('/agencias', express.static(agenciasDistPath, { maxAge: '1h', etag: false }));

// SPA fallback para GuiaSAI-B2B
app.use('/agencias', (req, res) => {
  const indexPath = path.join(agenciasDistPath, 'index.html');
  if (fs.existsSync(indexPath)) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(indexPath, { etag: false, lastModified: false });
  } else {
    res.status(404).send('GuiaSAI B2B not built. Run: cd guiasai-b2b && npm run build');
  }
});

// ==================== PUBLIC QUOTATION PAGE ====================
// /cotizacion/:id — página pública sin auth (compartible con clientes)
app.use('/cotizacion', publicQuoteRoutes);

// ==================== PUBLIC VOUCHER PAGE ====================
// /voucher/:id — voucher público con punto de encuentro + Google Maps
app.use('/voucher', publicVoucherRoutes);

// ==================== PAYMENT LINKS ====================
// POST /api/payments/create   → genera link de pago firmado (PayU)
// GET  /pagar/:referenceCode  → página de pago auto-submit a PayU
// POST /api/payments/webhook  → confirmación de pago desde PayU
app.use('/api/payments', paymentsRoutes);
app.use('/api/home-config', homeConfigRoutes);
app.use('/api/paquetes-internacionales', paquetesIntlRoutes);
app.use('/api/docs', docsRoutes);
app.use('/api/calendar', calendarRoutes);
app.use('/api/crm', crmRoutes);
app.use('/api/copa', copaIslaRoutes);
app.use('/api/traslados', trasladosRoutes);
app.use('/api/tycoon', tycoonRoutes);
app.use('/pagar', paymentsRoutes);

// ==================== IMAGE PROXY (PDF generation) ====================
app.get('/api/proxy-image', async (req, res) => {
  const { url } = req.query;
  if (!url || typeof url !== 'string') return res.status(400).json({ error: 'Missing url' });
  if (!url.startsWith('https://'))     return res.status(403).json({ error: 'HTTPS only' });
  try {
    const upstream = await axios.get(url, {
      responseType: 'arraybuffer',
      headers: { 'User-Agent': 'GuanaGO-PDF/1.0' },
      timeout: 10000,
    });
    const ct = upstream.headers['content-type'] || 'image/jpeg';
    res.set('Content-Type', ct.startsWith('image/') ? ct : 'image/jpeg');
    res.set('Cache-Control', 'public, max-age=3600');
    res.send(Buffer.from(upstream.data));
  } catch (err) {
    console.error('[proxy-image]', err.message);
    res.status(502).json({ error: 'Fetch failed' });
  }
});

// ==================== LEADS & AGENTES ====================
app.use('/api/leads',        leadsRoutes);
app.use('/api/agentes',      agentesRoutes);
app.use('/api/admin/users',  adminUsersRoutes);

// ==================== HUB & COTIZAR & REGISTRO ==================
// MUST be before the SPA catch-all
app.use('/hub', hubRoutes);
app.get('/cotizar', (req, res) =>
  res.sendFile(path.join(__dirname, 'backend', 'docs', 'cotizar.html'))
);
app.get('/registro-alojamiento', (req, res) =>
  res.sendFile(path.join(__dirname, 'backend', 'docs', 'alojamiento-registro.html'))
);

// ==================== DISPONIBILIDAD ALOJAMIENTOS ====================
app.use('/disponibilidad-admin', disponibilidadAdmin);
app.use('/api/disponibilidad', disponibilidadProxy);
app.get('/disponibilidad-propietario', (req, res) =>
  res.sendFile(path.join(__dirname, 'public', 'disponibilidad-propietario.html'))
);

// ==================== MICROSITIOS DE ALIADOS ====================
// Página pública por negocio del Directorio_Mapa: /aliado/bushi-food
// El HTML lee el slug del path y consulta /api/directory/slug/:slug
app.get('/aliado/:slug', (req, res) =>
  res.sendFile(path.join(__dirname, 'public', 'micrositio-aliado.html'))
);

// ==================== SPA FALLBACK ====================
// Servir index.html para cualquier ruta no API (GuanaGO)
app.use((req, res, next) => {
  // The SPA shell is only for browser navigation, never API or MCP requests.
  if (
    req.method !== 'GET' ||
    req.path === '/api' ||
    req.path.startsWith('/api/') ||
    req.path === '/mcp' ||
    req.path.startsWith('/mcp/')
  ) {
    return next();
  }

  const indexPath = path.join(distPath, 'index.html');
  console.log(`📄 Sirviendo SPA: ${req.path} -> index.html`);

  if (fs.existsSync(indexPath)) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(indexPath, { etag: false, lastModified: false });
  } else {
    console.error(`❌ index.html no encontrado en ${indexPath}`);
    res.status(200).send(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>GuanaGO - Build Required</title>
        </head>
        <body>
          <h1>🚧 App no construida</h1>
          <p>Ejecuta: <code>npm run build</code></p>
          <p>O visita: <a href="/api/health">/api/health</a> para verificar la API</p>
        </body>
      </html>
    `);
  }
});

// ==================== AI ASSISTANT (Claude proxy) ====================
app.post('/api/ai/chat', async (req, res) => {
  const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
  const GROQ_API_KEY = process.env.GROQ_API_KEY;

  const { messages, systemPrompt, model: requestedModel } = req.body;
  if (!messages || !Array.isArray(messages)) {
    return res.status(400).json({ error: 'Se requiere array de messages' });
  }

  // Preferir Claude, fallback a Groq si no hay key
  if (ANTHROPIC_API_KEY) {
    try {
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });

      const response = await anthropic.messages.create({
        model: requestedModel || 'claude-haiku-4-5-20251001',
        max_tokens: 1024,
        system: systemPrompt || 'Eres un asistente de GuanaGO para San Andrés Isla.',
        messages: messages.filter(m => m.role === 'user' || m.role === 'assistant'),
      });

      return res.json({
        reply: response.content[0]?.text || '',
        model: response.model,
        usage: response.usage,
      });
    } catch (err) {
      console.error('❌ Claude chat error:', err.message);
      // si falla Claude, intenta con Groq
    }
  }

  // Fallback: Groq
  if (!GROQ_API_KEY) {
    return res.status(503).json({ error: 'No hay ANTHROPIC_API_KEY ni GROQ_API_KEY en .env' });
  }
  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [
          { role: 'system', content: systemPrompt || 'Eres un asistente de proyecto.' },
          ...messages,
        ],
        temperature: 0.7,
        max_tokens: 1024,
      }),
    });
    const data = await response.json();
    res.json({ reply: data.choices?.[0]?.message?.content || '', model: 'llama-3.3-70b (fallback)' });
  } catch (err) {
    console.error('AI chat fallback error:', err);
    res.status(500).json({ error: 'Error al contactar el servicio de IA' });
  }
});

// ==================== ERROR HANDLING ====================
app.use(notFound);
app.use(errorHandler);

// ==================== START SERVER ====================
const server = app.listen(PORT, () => {
  console.log('\n🚀 =======================================');
  console.log(`   GuanaGO Backend Server`);
  console.log('   =======================================');
  console.log(`   🌐 URL: http://localhost:${PORT}`);
  console.log(`   📊 Environment: ${config.nodeEnv}`);
  console.log(`   📡 API Base: http://localhost:${PORT}/api`);
  console.log('   =======================================\n');
}).on('error', (err) => {
  console.error('❌ Error al iniciar servidor:', err);
  if (err.code === 'EADDRINUSE') {
    console.error(`❌ El puerto ${PORT} ya está en uso`);
    process.exit(1);
  }
});
