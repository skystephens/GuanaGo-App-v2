/**
 * Middleware para logging de requests
 */
export const requestLogger = (req, res, next) => {
  const start = Date.now();
  
  res.on('finish', () => {
    console.info(JSON.stringify({
      audit: true,
      event: 'http_request_completed',
      method: req.method,
      route: req.route?.path ? `${req.baseUrl}${req.route.path}` : undefined,
      status: res.statusCode,
      duration_ms: Date.now() - start,
      timestamp: new Date().toISOString(),
    }));
  });

  next();
};
