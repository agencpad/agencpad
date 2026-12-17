import { MongoClient } from 'mongodb';
import { config } from './config.js';

let client;
export let db;

export async function connectDb(uri = config.mongoUri, name = config.dbName) {
  client = new MongoClient(uri);
  await client.connect();
  db = client.db(name);
  await db.collection('ap_keys').createIndex({ pubkey: 1 }, { unique: true });
  return db;
}

export const col = (n) => db.collection(`ap_${n}`);
export async function closeDb() { if (client) await client.close(); }
