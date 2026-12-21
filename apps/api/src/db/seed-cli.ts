import 'dotenv/config';
import { loadConfig } from '../config';
import { MarketDatabase } from './database';
import { seedDatabase, DEMO_PASSWORD } from './seed';

const config = loadConfig();
const db = new MarketDatabase(config.sqliteDbPath);
seedDatabase(db);
console.log(`Seeded MarketSphere synthetic data into ${db.dbPath} (demo password: ${DEMO_PASSWORD})`);
db.close();
