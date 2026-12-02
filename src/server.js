const { openDatabase, DEMO_PASSWORD } = require('./db');
const { createApp } = require('./app');
const log = require('./logger');

const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || require('node:path').join(__dirname, '..', 'kudos.db');

const db = openDatabase(DB_PATH);
createApp(db).listen(PORT, () => {
  log.info('server_started', { port: PORT, db: DB_PATH });
  console.log(`Kudos running at http://localhost:${PORT}  (demo password: ${DEMO_PASSWORD})`);
});
