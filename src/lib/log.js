// Log with levels. LOG_LEVEL: error, warn, info (default) or debug.
//  error: the addon or a request failed
//  warn: a service (indexer, debrid, Jackett) failed, results may be missing
//  info: requests, played streams, startup
//  debug: details of each search

const LEVELS = {error: 0, warn: 1, info: 2, debug: 3};

export const level = Object.hasOwn(LEVELS, `${process.env.LOG_LEVEL || ''}`.toLowerCase())
  ? process.env.LOG_LEVEL.toLowerCase()
  : 'info';

const enabled = (name) => LEVELS[name] <= LEVELS[level];

export default {
  error: (...args) => enabled('error') && console.error(...args),
  warn: (...args) => enabled('warn') && console.warn(...args),
  info: (...args) => enabled('info') && console.log(...args),
  debug: (...args) => enabled('debug') && console.log(...args)
};
