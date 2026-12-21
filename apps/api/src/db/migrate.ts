import 'dotenv/config';
import { loadConfig } from '../config';
import { MarketDatabase } from './database';
import { seedDatabase } from './seed';

const config = loadConfig();
const db = new MarketDatabase(config.sqliteDbPath);
db.applySchema();
if (process.argv.includes('--seed')) {
  seedDatabase(db);
}
console.log(`Database schema ready at ${db.dbPath}`);
db.close();
