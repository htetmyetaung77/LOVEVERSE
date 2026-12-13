'use strict';
/* Starts a real embedded PostgreSQL for integration tests.
   Usage: node test/pg-helper.js <port> <dataDir>
   Prints READY once the `loveverse_test` database exists; stops on SIGTERM.
   Local test credentials only — never used outside ephemeral test clusters. */
const EmbeddedPostgres = require('embedded-postgres').default;

async function main() {
  const port = Number(process.argv[2]);
  const databaseDir = process.argv[3];
  const pg = new EmbeddedPostgres({
    databaseDir,
    user: 'postgres',
    password: 'test-password',
    port,
    persistent: false,
    // This environment has no en_US.UTF-8 locale; embedded-postgres defaults
    // --lc-messages=en_US.UTF-8, which makes initdb fail. Override it.
    initdbFlags: ['--lc-messages=C.UTF-8', '--locale=C.UTF-8'],
    onLog: () => {},
    onError: (e) => console.error(String(e)),
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('loveverse_test');
  console.log('READY');
  process.on('SIGTERM', async () => {
    try {
      await pg.stop();
    } finally {
      process.exit(0);
    }
  });
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
