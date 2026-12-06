import {DatabaseSync} from 'node:sqlite';
import {statSync} from 'node:fs';
import Redis from 'ioredis';
import config from './config.js';
import log from './log.js';

const DEFAULT_TTL = 86400;
// When the cache is over its maximum size, it is reduced to 90% of it
const EVICT_TARGET = 0.9;
// The WAL file is truncated to this size after each checkpoint
const WAL_SIZE_LIMIT = 64 * 1024 * 1024;

/*
 * Key/value cache with expiration, stored in SQLite (built into Node.js) or Redis.
 *  get(key): value or undefined
 *  set(key, value, {ttl}): ttl in seconds
 *  clean(): removes expired entries and keeps the cache under its maximum size
 * Values must be JSON serializable.
 */

class SqliteCache {

  #db;
  #file;
  #maxBytes;
  #getStmt;
  #setStmt;
  #cleanStmt;

  constructor(file, {maxBytes = 0} = {}){
    this.#file = file;
    this.#maxBytes = maxBytes;
    try {
      this.#db = new DatabaseSync(file);
    }catch(err){
      throw new Error(`Cannot open the cache database ${file} (${err.message}). Check that DATA_FOLDER exists and is writable by the user of the addon (uid 1000 in Docker).`);
    }
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT};
      CREATE TABLE IF NOT EXISTS cache (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS cache_expires_at ON cache (expires_at);
    `);
    // Space freed by removed entries is given back to the disk after each clean (incremental vacuum).
    // Databases created by older versions are converted once (full vacuum).
    if(this.#pragma('auto_vacuum') != 2){
      this.#db.exec('PRAGMA auto_vacuum = INCREMENTAL; VACUUM;');
    }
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
    const evicted = this.#evict();
    this.#db.exec('PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(TRUNCATE);');
    log.debug(`Cache cleaned: ${changes} expired entries removed`);
    if(evicted)log.info(`Cache over ${Math.round(this.#maxBytes / 1024 ** 2)} MB: ${evicted} entries removed`);
  }

  async stats(){
    const {total, active} = this.#db.prepare('SELECT COUNT(*) AS total, SUM(expires_at > ?) AS active FROM cache').get(Date.now());
    const size = ['', '-wal'].reduce((sum, suffix) => {
      try { return sum + statSync(this.#file + suffix).size; }catch(err){ return sum; }
    }, 0);
    return {
      type: 'sqlite',
      entries: active || 0,
      expiredEntries: (total || 0) - (active || 0),
      sizeBytes: size,
      usedBytes: this.#usedBytes(),
      maxBytes: this.#maxBytes
    };
  }

  close(){
    try { this.#db.close(); }catch(err){}
  }

  #pragma(name){
    return Object.values(this.#db.prepare(`PRAGMA ${name}`).get() || {})[0];
  }

  // Size of the pages holding data (free pages excluded)
  #usedBytes(){
    return (this.#pragma('page_count') - this.#pragma('freelist_count')) * this.#pragma('page_size');
  }

  /**
   * Removes the entries closest to expiring until the cache is back under its maximum size.
   * @returns {number} removed entries
   */
  #evict(){
    if(!this.#maxBytes)return 0;
    const used = this.#usedBytes();
    if(used <= this.#maxBytes)return 0;
    const {payload} = this.#db.prepare('SELECT SUM(LENGTH(key) + LENGTH(CAST(value AS BLOB))) AS payload FROM cache').get();
    if(!payload)return 0;
    // Pages also hold the index and some free space: data to remove is scaled accordingly
    const toFree = (used - this.#maxBytes * EVICT_TARGET) * payload / used;
    const {changes} = this.#db.prepare(`
      DELETE FROM cache WHERE key IN (
        SELECT key FROM (
          SELECT key, LENGTH(key) + LENGTH(CAST(value AS BLOB)) AS size,
            SUM(LENGTH(key) + LENGTH(CAST(value AS BLOB))) OVER (ORDER BY expires_at, key ROWS UNBOUNDED PRECEDING) AS freed
          FROM cache
        ) WHERE freed - size < ?
      )
    `).run(toFree);
    return changes;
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
    this.#client.on('error', err => log.error('Redis Cache Error:', err.message || err));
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

  // Redis expires keys by itself, its size is limited by its maxmemory setting
  async clean(){}

  async stats(){
    return {type: 'redis', entries: await this.#client.dbsize()};
  }

  close(){
    this.#client.disconnect();
  }

}

let cache;
if(config.cacheType === 'redis'){
  log.info(`Using Redis cache: ${config.redisHost}:${config.redisPort}`);
  cache = new RedisCache();
}else{
  const file = `${config.dataFolder}/jackettio-cache.db`;
  log.info(`Using SQLite cache: ${file}${config.cacheMaxMb ? ` (max ${config.cacheMaxMb} MB)` : ''}`);
  cache = new SqliteCache(file, {maxBytes: config.cacheMaxMb * 1024 ** 2});
  // Cache file of the versions before 1.8.1, not used anymore
  try {
    statSync(`${config.dataFolder}/cache.db`);
    log.info(`The old cache file ${config.dataFolder}/cache.db is not used anymore, it can be deleted`);
  }catch(err){}
}

export default cache;

export {SqliteCache};

export async function clean(){
  return cache.clean();
}
