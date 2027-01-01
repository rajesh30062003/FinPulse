import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import apiRouter from './routes/api.js';
import { initDatabase, getMongoStatus, validateDataDirStartup } from './db.js';
import { sanitizeApplicationLog } from './services/cryptoService.js';
import { SchedulerService } from './services/scheduler.js';
import { EmailService } from './services/emailService.js';
import {
  assertProductionJwtSecrets,
  createSanitizedErrorHandler,
  createSecurityHeadersMiddleware,
  createStrictCorsGuard,
  isOriginAllowed,
  resolveTrustProxyHops,
} from './services/securityConfig.js';

dotenv.config();

const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 5000;

export function createStandaloneApp() {
  const expressApp = express();
  expressApp.set('trust proxy', resolveTrustProxyHops(process.env));

  const corsOptions: cors.CorsOptions = {
    origin: (origin, callback) => {
      if (isOriginAllowed(origin, process.env)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'Accept',
      'Origin',
      'x-refresh-token',
      'x-idempotency-key',
      'x-expected-updated-at',
    ]
  };

  expressApp.use(createSecurityHeadersMiddleware());
  expressApp.use(createStrictCorsGuard());
  expressApp.use(cors(corsOptions));
  expressApp.options('*', cors(corsOptions));

  expressApp.use(express.json());
  expressApp.use(express.urlencoded({ extended: true }));
  expressApp.use(cookieParser());

  // Health check endpoints required for Render deployment and monitoring
  expressApp.get('/health', (req, res) => {
    res.json({
      status: 'ok',
      service: 'FinPulse Backend API',
      database: getMongoStatus(),
      timestamp: new Date().toISOString()
    });
  });

  expressApp.get('/api/health', (req, res) => {
    res.json({
      status: 'ok',
      service: 'FinPulse Backend API',
      database: getMongoStatus(),
      timestamp: new Date().toISOString()
    });
  });

  expressApp.get('/', (req, res) => {
    res.json({
      name: 'FinPulse Financial Management API',
      status: 'online',
      healthCheck: '/api/health',
      database: getMongoStatus(),
      endpoints: {
        auth: '/api/auth',
        accounts: '/api/accounts',
        transactions: '/api/transactions',
        budget: '/api/budget',
        creditCards: '/api/credit-cards',
        investments: '/api/investments',
        emergencyFund: '/api/emergency-fund',
        savingsGoals: '/api/savings-goals',
        analytics: '/api/analytics',
        ai: '/api/ai',
        support: '/api/support'
      }
    });
  });

  // Mount all existing financial API routes
  expressApp.use('/api', apiRouter);

  // Catch-all 404 handler that returns pure JSON instead of default HTML
  expressApp.use((req, res) => {
    res.status(404).json({
      error: `Endpoint not found: ${req.method} ${req.originalUrl}`,
      status: 404,
      help: 'Ensure requests include the /api prefix or verify API route spelling'
    });
  });

  // Global error handler guaranteeing valid sanitized JSON responses
  expressApp.use(createSanitizedErrorHandler());

  return expressApp;
}

const app = createStandaloneApp();

// Start server and initialize database & scheduled jobs using authoritative process.env
export async function start() {
  try {
    // Fail closed at startup on invalid FINPULSE_DATA_DIR or missing/weak production JWT secrets
    validateDataDirStartup();
    assertProductionJwtSecrets(process.env);
    console.log('Initializing FinPulse backend services...');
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

    app.listen(port, '0.0.0.0', () => {
      console.log(`FinPulse Backend Server running on port ${port} (0.0.0.0:${port})`);
      console.log(`Health check ready at: http://localhost:${port}/api/health`);
    });
  } catch (err: any) {
    console.error('Fatal error starting backend server:', sanitizeApplicationLog(err?.message || err));
    process.exit(1);
  }
}

const isTestRuntime =
  process.env.NODE_ENV === 'test' ||
  Boolean(process.env.NODE_TEST_CONTEXT) ||
  process.env.FINPULSE_SKIP_AUTOSTART === 'true';

if (!isTestRuntime) {
  start();
}

export default app;
