import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import dotenv from 'dotenv';
import apiRouter from './backend/routes/api.js';
import { initDatabase, validateDataDirStartup } from './backend/db.js';
import { sanitizeApplicationLog } from './backend/services/cryptoService.js';
import { SchedulerService } from './backend/services/scheduler.js';
import { EmailService } from './backend/services/emailService.js';
import {
  assertProductionJwtSecrets,
  createSanitizedErrorHandler,
  createSecurityHeadersMiddleware,
  createStrictCorsGuard,
  isOriginAllowed,
  resolveTrustProxyHops,
} from './backend/services/securityConfig.js';

dotenv.config();

async function startServer() {
  // Fail closed on invalid data directory or missing/weak production JWT secrets
  validateDataDirStartup();
  assertProductionJwtSecrets(process.env);
  const app = express();
  app.set('trust proxy', resolveTrustProxyHops(process.env));
  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
  const isProd = process.env.NODE_ENV === 'production';

  app.use(createSecurityHeadersMiddleware());
  app.use(createStrictCorsGuard());
  app.use(
    cors({
      origin: (origin, callback) => callback(null, isOriginAllowed(origin)),
      credentials: true,
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Requested-With',
        'Accept',
        'Origin',
        'x-refresh-token',
        'x-idempotency-key',
        'x-expected-updated-at',
      ],
    })
  );
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());

  // Initialize DB and cron jobs
  await initDatabase();
  SchedulerService.startScheduledJobs();
  try {
    const emailCheck = await EmailService.verifyConnection();
    console.log(
      `[Email Service:${emailCheck.providerType}] Startup check: ${
        emailCheck.verified
          ? `Verified on ${emailCheck.host}:${emailCheck.port}`
          : sanitizeApplicationLog(emailCheck.message)
      }`
    );
  } catch (err: any) {
    console.log('[Email Service:brevo] Startup check deferred:', sanitizeApplicationLog(err?.message || err));
  }

  // Health check endpoints
  app.get('/health', (req, res) => {
    res.json({ status: 'ok', service: 'FinPulse Fullstack API', timestamp: new Date().toISOString() });
  });

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', service: 'FinPulse Fullstack API', timestamp: new Date().toISOString() });
  });

  // Mount API routes
  app.use('/api', apiRouter);

  // Catch-all 404 handler for unmatched API routes so they return JSON instead of SPA HTML
  app.use('/api', (req, res) => {
    res.status(404).json({
      error: `Endpoint not found: ${req.method} ${req.originalUrl}`,
      status: 404,
      help: 'Verify API route spelling under the /api prefix',
    });
  });

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Global error handler aligned with hardened standalone production server
  app.use(createSanitizedErrorHandler());

  app.listen(port, '0.0.0.0', () => {
    console.log(`FinPulse Financial Application listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal error starting server:', sanitizeApplicationLog(err?.message || err));
  process.exit(1);
});
