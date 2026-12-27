import dotenv from 'dotenv';
dotenv.config();

const defaultCorsOrigins = process.env.NODE_ENV === 'production'
  ? ['https://guiasanandresislas.com', 'https://app.guiasanandresislas.com']
  : [
      'https://guiasanandresislas.com',
      'https://app.guiasanandresislas.com',
      'http://localhost:3000',
      'http://localhost:5173',
    ];
const corsOrigins = (process.env.CORS_ORIGIN || defaultCorsOrigins.join(','))
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

if (corsOrigins.some((origin) => {
  try {
    const parsed = new URL(origin);
    return origin.includes('*') ||
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.origin !== origin;
  } catch {
    return true;
  }
})) {
  throw new Error('CORS_ORIGIN must contain explicit HTTP(S) origins; wildcard origins are not allowed');
}

export const config = {
  port: process.env.PORT || 5000,
  nodeEnv: process.env.NODE_ENV || 'development',
  
  // Groq AI (legacy - se mantiene como fallback)
  groqApiKey: process.env.GROQ_API_KEY,

  // Claude / Anthropic (motor principal de IA)
  anthropicApiKey: process.env.ANTHROPIC_API_KEY,
  
  // Airtable (para catálogo de servicios)
  // Solo AIRTABLE_API_KEY (servidor). Nunca usar variables VITE_* para secretos: Vite las incrusta en el JS público.
  airtable: {
    apiKey: process.env.AIRTABLE_API_KEY,
    baseId: process.env.AIRTABLE_BASE_ID || process.env.VITE_AIRTABLE_BASE_ID || 'appiReH55Qhrbv4Lk',
  },
  
  // Make.com Webhooks
  makeWebhooks: {
    directory: process.env.MAKE_WEBHOOK_DIRECTORY || 'https://hook.us1.make.com/gleyxf83giw4xqr7i6i94mb7syclmh2o',
    services: process.env.MAKE_WEBHOOK_SERVICES || 'https://hook.us1.make.com/klnf8ruz7znu31mlig5y7osajbney2p3',
    reservations: process.env.MAKE_WEBHOOK_RESERVATIONS || 'https://hook.us1.make.com/YOUR_RESERVATIONS_WEBHOOK',
    payments: process.env.MAKE_WEBHOOK_PAYMENTS || 'https://hook.us1.make.com/YOUR_PAYMENTS_WEBHOOK',
    chatbot: process.env.MAKE_WEBHOOK_CHATBOT || 'https://hook.us1.make.com/YOUR_CHATBOT_WEBHOOK',
    taxis: process.env.MAKE_WEBHOOK_TAXIS || 'https://hook.us1.make.com/YOUR_TAXIS_WEBHOOK',
    users: process.env.MAKE_WEBHOOK_USERS || 'https://hook.us1.make.com/8lz93j5qs3m5qu4cakeukxeq6hhgx6hc'
    ,logsTrazabilidad: process.env.MAKE_WEBHOOK_LOGS_TRAZABILIDAD || 'https://hook.us1.make.com/YOUR_LOGS_TRAZABILIDAD_WEBHOOK',
    pagos: process.env.MAKE_WEBHOOK_PAGOS || ''
  },
  
  // Hedera Blockchain
  hedera: {
    accountId: process.env.HEDERA_ACCOUNT_ID,
    privateKey: process.env.HEDERA_PRIVATE_KEY,
    network: process.env.HEDERA_NETWORK || 'testnet'
  },
  
  // JWT Secret
  jwtSecret: process.env.JWT_SECRET || 'your-secret-key-change-in-production',
  
  // CORS
  corsOrigins,

  // Feature flags / switches
  featureFlags: {
    includeUnpublished: process.env.INCLUDE_UNPUBLISHED === 'true'
  }
};
