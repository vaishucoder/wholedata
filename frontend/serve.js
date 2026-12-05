const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 8000);
const BACKEND = { host: process.env.BACKEND_HOST || 'localhost', port: Number(process.env.BACKEND_PORT || 5000) };

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8'
};

// API paths that should be proxied to the backend
function isApiPath(reqPath) {
  return reqPath.startsWith('/api/') ||
         reqPath.startsWith('/rest/') ||
         reqPath.startsWith('/uploads/') ||
         reqPath === '/admin' ||
         reqPath.startsWith('/admin/');
}

function proxyToBackend(req, res) {
  const options = {
    hostname: BACKEND.host,
    port: BACKEND.port,
    path: req.url,
    method: req.method,
    headers: {
      ...req.headers,
      host: `${BACKEND.host}:${BACKEND.port}`,
      // the real client IP, so the backend's rate limits work through this proxy
      'x-forwarded-for': req.socket.remoteAddress || ''
    }
  };

  const proxyReq = http.request(options, (proxyRes) => {
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res);
  });


  proxyReq.on('error', () => {
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      error: 'Backend not reachable',
      message: 'Make sure the backend server is running on port 5000. Run START.bat to start both servers.'
    }));
  });

  req.pipe(proxyReq);
}

const server = http.createServer((req, res) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    });
    return res.end();
  }

  let reqPath;
  try {
    reqPath = decodeURIComponent(req.url.split('?')[0]);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    return res.end('Bad request');
  }

  // Proxy all API and admin calls to backend at port 5000
  if (isApiPath(reqPath)) {
    return proxyToBackend(req, res);
  }

  // Serve static files
  if (reqPath === '/') reqPath = '/index.html';

  const filePath = path.join(__dirname, reqPath);
  // Never let a decoded path escape the frontend folder (e.g. /..%2Fbackend/fest.db)
  if (!filePath.startsWith(__dirname + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('Forbidden');
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      const notFound = path.join(__dirname, '404.html');
      if (fs.existsSync(notFound)) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return fs.createReadStream(notFound).pipe(res);
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('File Not Found');
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' || ext === '.webmanifest'
        ? 'no-store' : 'public, max-age=3600'
    });
    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, () => {
  console.log(`=======================================================`);
  console.log(`🌐 Public Website:  http://localhost:${PORT}`);
  console.log(`🔗 API Proxy:       /api/* → http://localhost:5000`);
  console.log(`🔧 Admin Panel:     http://localhost:${PORT}/admin`);
  console.log(`=======================================================`);
});
