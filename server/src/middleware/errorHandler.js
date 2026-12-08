export function notFound(req, res) {
  res
    .status(404)
    .json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
}

export function errorHandler(error, _req, res, _next) {
  const status =
    error.message === "Origin not allowed by CORS" ? 403 : error.status || 500;
  if (status >= 500) console.error(error);
  res
    .status(status)
    .json({ error: status === 500 ? "Internal server error" : error.message });
}
