import 'dotenv/config';
import { createProductionApp } from './src/server/app.ts';

const PORT = Number(process.env.PORT) || 3000;
const SHUTDOWN_TIMEOUT_MS = 10_000;

async function startServer() {
  const { app, readiness } = await createProductionApp();

  const server = app.listen(PORT, '0.0.0.0', () => {
    readiness.markReady();
    console.log(`SmartSales AI server listening on http://0.0.0.0:${PORT}`);
  });

  // Exceed Google Cloud Load Balancer 60s idle timeout cleanly
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  const handleShutdown = (signal: string) => {
    if (readiness.isShuttingDown()) return;
    readiness.markShuttingDown();
    console.log(`Received ${signal}; draining HTTP connections cleanly...`);

    const forceTimer = setTimeout(() => {
      console.error('Forced shutdown after graceful close timeout.');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceTimer.unref();

    server.closeIdleConnections?.();
    server.close((err) => {
      clearTimeout(forceTimer);
      if (err) {
        console.error('Error while closing HTTP server:', err);
        process.exit(1);
      }
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => handleShutdown('SIGTERM'));
  process.on('SIGINT', () => handleShutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start SmartSales AI server:', err);
  process.exit(1);
});
