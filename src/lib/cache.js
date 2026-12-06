import {DatabaseSync} from 'node:sqlite';
import {statSync} from 'node:fs';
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
  #file;
  #getStmt;
  #setStmt;
  #cleanStmt;

  constructor(file){
    this.#file = file;
    try {
      this.#db = new DatabaseSync(file);
    }catch(err){
      throw new Error(`Cannot open the cache database ${file} (${err.message}). Check that DATA_FOLDER exists and is writable by the user of the addon (uid 1000 in Docker).`);
    }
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
    if(!row)return undefined;
    try {
      return JSON.parse(row.value);
    }catch(err){
      return undefined;
    }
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

  async stats(){
    const {total, active} = this.#db.prepare('SELECT COUNT(*) AS total, SUM(expires_at > ?) AS active FROM cache').get(Date.now());
    const size = ['', '-wal'].reduce((sum, suffix) => {
      try { return sum + statSync(this.#file + suffix).size; }catch(err){ return sum; }
    }, 0);
    return {type: 'sqlite', entries: active || 0, expiredEntries: (total || 0) - (active || 0), sizeBytes: size};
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
    if(value === null)return undefined;
    try {
      return JSON.parse(value);
    }catch(err){
      return undefined;
    }
  }

  async set(key, value, {ttl} = {}){
    if(value === undefined)return;
    await this.#client.set(key, JSON.stringify(value), 'EX', Math.max(1, Math.round(ttl || DEFAULT_TTL)));
  }

  // Redis expires keys by itself
  async clean(){}

  async vacuum(){}

  async stats(){
    return {type: 'redis', entries: await this.#client.dbsize()};
  }

}

let cache;
if(config.cacheType === 'redis'){
  console.log(`Using Redis cache: ${config.redisHost}:${config.redisPort}`);
  cache = new RedisCache();
}else{
  const file = `${config.dataFolder}/jackettio-cache.db`;
  console.log(`Using SQLite cache: ${file}`);
  cache = new SqliteCache(file);
  // Cache file of the versions before 1.8.1, not used anymore
  try {
    statSync(`${config.dataFolder}/cache.db`);
    console.log(`The old cache file ${config.dataFolder}/cache.db is not used anymore, it can be deleted`);
  }catch(err){}
}

export default cache;

export async function clean(){
  return cache.clean();
}

export async function vacuum(){
  return cache.vacuum();
}
