import {setTimeout} from 'timers/promises';
import {isIPv4, isIPv6} from 'node:net';

export function numberPad(number, count){
  return `${number}`.padStart(count || 2, 0);
}

export function parseWords(str){
  return str.replace(/[^a-zA-Z0-9]+/g, ' ').split(' ').filter(Boolean);
}

export function sortBy(...keys){
  return (a, b) => {
    if(typeof(keys[0]) == 'string')keys = [keys];
    for(const [key, reverse] of keys){
      if(a[key] > b[key])return reverse ? -1 : 1;
      if(a[key] < b[key])return reverse ? 1 : -1;
    }
    return 0;
  }
}

export function bytesToSize(bytes){
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  if (!(bytes > 0)) return '0 Byte';
  const i = parseInt(Math.floor(Math.log(bytes) / Math.log(1024)));
  return (Math.round(bytes / Math.pow(1024, i) * 100) / 100) + ' ' + sizes[i];
}

export function wait(ms){
  return setTimeout(ms);
}

/**
 * Runs the calls with the same key one at a time (in order), without polling.
 * @returns {(key: string, fn: () => Promise) => Promise}
 */
export function keyedLock(){
  const tails = new Map();
  return async (key, fn) => {
    const previous = tails.get(key) || Promise.resolve();
    let release;
    const tail = previous.then(() => new Promise(resolve => release = resolve));
    tails.set(key, tail);
    await previous;
    try {
      return await fn();
    }finally{
      release();
      if(tails.get(key) === tail)tails.delete(key);
    }
  };
}

export async function promiseTimeout(promise, ms){
  const ac = new AbortController();
  const waitPromise = setTimeout(ms, null, { signal: ac.signal })
    .then(() => Promise.reject(new Error(`Max execution time reached ${ms}ms`)));
  // The timer rejects with AbortError when the promise settles first: ignore it
  waitPromise.catch(() => {});
  return Promise.race([waitPromise, promise.finally(() => ac.abort())]);
}

// User config is stored in addon URLs as base64url JSON. Older URLs used base64 (btoa), still accepted.
export function encodeUserConfig(userConfig){
  return Buffer.from(JSON.stringify(userConfig), 'utf8').toString('base64url');
}

export function decodeUserConfig(value){
  const buffer = Buffer.from(`${value || ''}`, 'base64');
  let json = buffer.toString('utf8');
  // Configs created with btoa() are latin1 encoded
  if(json.includes('\uFFFD'))json = buffer.toString('latin1');
  // Keys that could change object prototypes are dropped
  let userConfig;
  try {
    userConfig = JSON.parse(json, (key, value) => ['__proto__', 'constructor', 'prototype'].includes(key) ? undefined : value);
  }catch(err){
    throw new Error('Invalid user config');
  }
  if(!userConfig || typeof userConfig !== 'object' || Array.isArray(userConfig)){
    throw new Error('Invalid user config');
  }
  return userConfig;
}

/**
 * True for a public IP address, false for local network, loopback and invalid addresses.
 */
export function isPublicIp(ip){
  ip = `${ip || ''}`.replace(/^::ffff:/i, '');
  if(isIPv4(ip)){
    const [a, b] = ip.split('.').map(Number);
    return !(a == 10 || a == 127 || a == 0 || (a == 169 && b == 254) || (a == 172 && b >= 16 && b <= 31)
      || (a == 192 && b == 168) || (a == 100 && b >= 64 && b <= 127) || a >= 224);
  }
  if(isIPv6(ip)){
    const lower = ip.toLowerCase();
    return !(lower == '::1' || lower == '::' || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower));
  }
  return false;
}
