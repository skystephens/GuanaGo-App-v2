import axios from 'axios';
import { timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as z from 'zod/v4';

const READ_ONLY_API_PATHS = [
  /^\/api\/health$/,
  /^\/api\/services(?:\/[A-Za-z0-9_-]+)?$/,
  /^\/api\/directory(?:\/categories|\/slug\/[A-Za-z0-9_-]+|\/[A-Za-z0-9_-]+)?$/,
  /^\/api\/accommodations\/catalog$/,
  /^\/api\/cowork\/(?:catalogo-b2b|catalogo-completo)$/,
  /^\/api\/paquetes-internacionales$/,
  /^\/api\/taxis(?:\/rates)?$/,
];

const ADMIN_RESERVATIONS_PATH = '/api/reservations/all';

export function isAllowedReadOnlyPath(path) {
  return !path.includes('%') &&
    !path.includes('?') &&
    !path.includes('#') &&
    !path.includes('\\') &&
    !path.includes('//') &&
    READ_ONLY_API_PATHS.some((allowedPath) => allowedPath.test(path));
}

function textResult(value, isError = false) {
  return {
    isError,
    content: [{
      type: 'text',
      text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
    }],
  };
}

async function apiRequest(baseUrl, method, path, {
  query,
  body,
  authorization,
  allowReadOnlyPost = false,
  allowWrite = false,
  allowAdminReservations = false,
} = {}) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const isAuthorizedAdminReservations =
    allowAdminReservations &&
    method === 'GET' &&
    normalizedPath === ADMIN_RESERVATIONS_PATH &&
    /^Bearer\s+\S+$/i.test(authorization || '');
  const isApprovedReadOnlyPost =
    allowReadOnlyPost &&
    method === 'POST' &&
    normalizedPath === '/api/services/check-availability';
  const isApprovedWrite =
    allowWrite &&
    method === 'POST' &&
    ['/api/reservations', '/api/chatbot/message'].includes(normalizedPath);
  if (!isAuthorizedAdminReservations &&
      !isApprovedReadOnlyPost &&
      !isApprovedWrite &&
      (method !== 'GET' || !isAllowedReadOnlyPath(normalizedPath))) {
    throw new Error('api_request is limited to GET requests on approved read-only API paths');
  }

  const headers = {};
  if (authorization) headers.Authorization = authorization;

  let response;
  try {
    response = await axios({
      baseURL: baseUrl,
      url: normalizedPath,
      method,
      params: query,
      data: body,
      headers,
      timeout: 30000,
      validateStatus: () => true,
    });
  } catch (error) {
    console.info(JSON.stringify({
      audit: true,
      service: 'mcp',
      event: 'api_request_failed',
      method,
      path: normalizedPath,
      error_type: error?.name || 'Error',
      timestamp: new Date().toISOString(),
    }));
    throw error;
  }

  console.info(JSON.stringify({
    audit: true,
    service: 'mcp',
    event: 'api_request_completed',
    method,
    path: normalizedPath,
    status: response.status,
    timestamp: new Date().toISOString(),
  }));

  return {
    status: response.status,
    data: response.data,
  };
}

export function createMcpServer(baseUrl, { allowWrite = process.env.MCP_ALLOW_WRITE === 'true' } = {}) {
  const server = new McpServer({
    name: 'guanago-api',
    version: '1.0.0',
  }, {
    instructions: 'GuanaGO API tools. Use api_request for every route that has no dedicated convenience tool. Mutating operations require the correct API authorization token.',
  });

  server.registerTool('health_check', {
    description: 'Check GuanaGO API health.',
  }, async () => textResult(await apiRequest(baseUrl, 'GET', '/api/health')));

  server.registerTool('list_services', {
    description: 'List tourism services.',
    inputSchema: {
      query: z.record(z.string(), z.unknown()).optional(),
      authorization: z.string().optional(),
    },
  }, async ({ query, authorization }) =>
    textResult(await apiRequest(baseUrl, 'GET', '/api/services', { query, authorization }))
  );

  server.registerTool('get_service', {
    description: 'Get a tourism service by ID.',
    inputSchema: {
      id: z.string().min(1),
      authorization: z.string().optional(),
    },
  }, async ({ id, authorization }) =>
    textResult(await apiRequest(baseUrl, 'GET', `/api/services/${encodeURIComponent(id)}`, { authorization }))
  );

  server.registerTool('check_service_availability', {
    description: 'Check availability for a tourism service.',
    inputSchema: {
      body: z.record(z.string(), z.unknown()),
      authorization: z.string().optional(),
    },
  }, async ({ body, authorization }) =>
    textResult(await apiRequest(baseUrl, 'POST', '/api/services/check-availability', {
      body,
      authorization,
      allowReadOnlyPost: true,
    }))
  );

  server.registerTool('list_directory', {
    description: 'List directory places.',
    inputSchema: {
      query: z.record(z.string(), z.unknown()).optional(),
      authorization: z.string().optional(),
    },
  }, async ({ query, authorization }) =>
    textResult(await apiRequest(baseUrl, 'GET', '/api/directory', { query, authorization }))
  );

  server.registerTool('list_reservations', {
    description: 'List all reservations. Requires a Bearer JWT with an admin role.',
    inputSchema: {
      authorization: z.string().regex(/^Bearer\s+\S+$/i, 'A Bearer admin JWT is required'),
    },
  }, async ({ authorization }) =>
    textResult(await apiRequest(baseUrl, 'GET', ADMIN_RESERVATIONS_PATH, {
      authorization,
      allowAdminReservations: true,
    }))
  );

  if (allowWrite) {
    server.registerTool('create_reservation', {
      description: 'Create a reservation.',
      inputSchema: {
        body: z.record(z.string(), z.unknown()),
        authorization: z.string().min(1),
      },
    }, async ({ body, authorization }) =>
      textResult(await apiRequest(baseUrl, 'POST', '/api/reservations', { body, authorization, allowWrite: true }))
    );

    server.registerTool('chatbot_message', {
      description: 'Send a message to the GuanaGO chatbot.',
      inputSchema: {
        body: z.record(z.string(), z.unknown()),
        authorization: z.string().optional(),
      },
    }, async ({ body, authorization }) =>
      textResult(await apiRequest(baseUrl, 'POST', '/api/chatbot/message', { body, authorization, allowWrite: true }))
    );
  }

  server.registerTool('api_request', {
    title: 'GuanaGO API request',
    description: 'Call an approved read-only GuanaGO API route using GET. Only the health, services, directory, reservations, accommodations, cowork, international packages, and taxi read paths are allowed.',
    inputSchema: {
      method: z.literal('GET'),
      path: z.string().min(1),
      query: z.record(z.string(), z.unknown()).optional(),
      authorization: z.string().optional(),
    },
  }, async ({ method, path, query, authorization }) => {
    try {
      return textResult(await apiRequest(baseUrl, method, path, { query, authorization }));
    } catch (error) {
      return textResult({
        error: error?.message || 'API request failed',
      }, true);
    }
  });

  return server;
}

export async function handleMcpRequest(req, res) {
  const server = createMcpServer(`http://127.0.0.1:${process.env.PORT || 5000}`);

  try {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    res.on('close', () => {
      transport.close();
      server.close();
    });
  } catch (error) {
    console.error(JSON.stringify({
      audit: true,
      service: 'mcp',
      event: 'request_failed',
      error_type: error?.name || 'Error',
      timestamp: new Date().toISOString(),
    }));
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: {
          code: -32603,
          message: 'Internal MCP server error',
        },
        id: null,
      });
    }
  }
}
