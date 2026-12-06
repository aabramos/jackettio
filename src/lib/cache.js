import {DatabaseSync} from 'node:sqlite';
import Redis from 'ioredis';
import config from './config.js';

const DEFAULT_TTL = 86400;

/*
 * Key/value cache with expiration, stored in SQLite (built into Node.js) or Redis.
 *  get(key): value or undefined
 *  set(key, value, {ttl}): ttl in seconds
 * Values must be JSON serializable.
 */

class SqliteCache {

  #db;
  #getStmt;
  #setStmt;
  #cleanStmt;

  constructor(file){
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS cache (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS cache_expires_at ON cache (expires_at);
    `);
    this.#getStmt = this.#db.prepare('SELECT value FROM cache WHERE key = ? AND expires_at > ?');
    this.#setStmt = this.#db.prepare('INSERT OR REPLACE INTO cache (key, value, expires_at) VALUES (?, ?, ?)');
    this.#cleanStmt = this.#db.prepare('DELETE FROM cache WHERE expires_at <= ?');
  }

  async get(key){
    const row = this.#getStmt.get(key, Date.now());
    return row ? JSON.parse(row.value) : undefined;
  }

  async set(key, value, {ttl} = {}){
    if(value === undefined)return;
    this.#setStmt.run(key, JSON.stringify(value), Date.now() + (ttl || DEFAULT_TTL) * 1000);
  }

  async clean(){
    const {changes} = this.#cleanStmt.run(Date.now());
    console.log(`Cache cleaned: ${changes} expired entries removed`);
  }

  async vacuum(){
    this.#db.exec('VACUUM');
    console.log('Cache database vacuumed');
  }

}

class RedisCache {

  #client;

  constructor(){
    this.#client = new Redis({
      host: config.redisHost,
      port: config.redisPort,
      password: config.redisPassword,
      db: config.redisDb,
      maxRetriesPerRequest: null
    });
    this.#client.on('error', err => console.error('Redis Cache Error:', err.message || err));
  }

  async get(key){
    const value = await this.#client.get(key);
    return value === null ? undefined : JSON.parse(value);
  }

  async set(key, value, {ttl} = {}){
    if(value === undefined)return;
    await this.#client.set(key, JSON.stringify(value), 'EX', Math.max(1, Math.round(ttl || DEFAULT_TTL)));
  }

  // Redis expires keys by itself
  async clean(){}

  async vacuum(){}

}

let cache;
if(config.cacheType === 'redis'){
  console.log(`Using Redis cache: ${config.redisHost}:${config.redisPort}`);
  cache = new RedisCache();
}else{
  const file = `${config.dataFolder}/jackettio-cache.db`;
  console.log(`Using SQLite cache: ${file}`);
  cache = new SqliteCache(file);
}

export default cache;

export async function clean(){
  return cache.clean();
}

export async function vacuum(){
  return cache.vacuum();
}
