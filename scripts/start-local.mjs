import { readLocalEnvironment, checkPortAvailable, startServer, waitForServer, printHostInstructions } from './local-runtime.mjs';
let server;
try {
  const env = readLocalEnvironment();
  await checkPortAvailable();
  server = startServer(env);
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
  server.on('exit', code => { process.exitCode = code || 0; });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill());
  await waitForServer(server);
  printHostInstructions(env);
} catch (error) { console.error(error.message); server?.kill(); process.exitCode = 1; }
