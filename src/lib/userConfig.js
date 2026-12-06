import config from './config.js';

// The user config comes from the addon URL: anyone can send any value.
// Every value is checked and converted to the expected type, with limits.

const SORT_KEYS = ['quality', 'size', 'seeders'];
const BOOLEAN_KEYS = ['hideUncached', 'forceCacheNextEpisode', 'excludeLowQuality', 'torboxSearch', 'useStremThru', 'enableMediaFlow'];
const STRING_KEYS = ['debridId', 'debridApiKey', 'stremthruStore', 'passkey', 'metaLanguage', 'mediaflowApiPassword', 'mediaflowPublicIp', 'ip'];
const URL_KEYS = ['stremthruUrl', 'mediaflowProxyUrl'];
const MAX_STRING = 2000;

const clampInt = (value, min, max, fallback) => {
  const number = parseInt(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

const toBoolean = (value) => value === true || value === 'true';

const stringList = (value, max, maxLength) => (Array.isArray(value) ? value : [])
  .filter(item => typeof item === 'string' || typeof item === 'number')
  .map(item => `${item}`.slice(0, maxLength))
  .slice(0, max);

function sortList(value, fallback){
  if(!Array.isArray(value))return fallback;
  const sorts = value
    .filter(item => Array.isArray(item) && SORT_KEYS.includes(item[0]))
    .map(([key, reverse]) => [key, toBoolean(reverse)])
    .slice(0, SORT_KEYS.length);
  return sorts.length ? sorts : fallback;
}

function httpUrl(value){
  if(typeof value !== 'string' || !value)return '';
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? value.slice(0, MAX_STRING) : '';
  }catch(err){
    return '';
  }
}

/**
 * Default config + user config, with every value validated.
 * Keys locked by the server owner (IMMULATABLE_USER_CONFIG_KEYS) keep the default value.
 */
export function sanitizeUserConfig(userConfig){
  const defaults = config.defaultUserConfig;
  const input = {...(userConfig && typeof userConfig === 'object' ? userConfig : {})};
  config.immulatableUserConfigKeys.forEach(key => delete input[key]);
  const value = (key) => Object.hasOwn(input, key) ? input[key] : defaults[key];

  const qualityValues = config.qualities.map(q => q.value);
  const languageValues = config.languages.map(l => l.value);

  const result = {
    qualities: (Array.isArray(value('qualities')) ? value('qualities') : defaults.qualities)
      .map(q => parseInt(q)).filter(q => qualityValues.includes(q)),
    excludeKeywords: stringList(value('excludeKeywords'), 50, 100),
    maxTorrents: clampInt(value('maxTorrents'), 1, 50, defaults.maxTorrents),
    priotizeLanguages: stringList(value('priotizeLanguages'), 20, 20).filter(lang => languageValues.includes(lang)),
    priotizePackTorrents: clampInt(value('priotizePackTorrents'), 0, 30, defaults.priotizePackTorrents),
    sortCached: sortList(value('sortCached'), defaults.sortCached),
    sortUncached: sortList(value('sortUncached'), defaults.sortUncached),
    indexers: stringList(value('indexers'), 200, 100),
    indexerTimeoutSec: clampInt(value('indexerTimeoutSec'), 3, 120, defaults.indexerTimeoutSec),
    maxFileSizeGb: Math.min(1000, Math.max(0, parseFloat(value('maxFileSizeGb')) || 0))
  };
  if(!result.qualities.length)result.qualities = defaults.qualities;
  if(!result.indexers.length)result.indexers = ['all'];

  BOOLEAN_KEYS.forEach(key => result[key] = toBoolean(value(key)));
  STRING_KEYS.forEach(key => result[key] = typeof value(key) === 'string' ? value(key).slice(0, MAX_STRING) : '');
  URL_KEYS.forEach(key => result[key] = httpUrl(value(key)));

  return result;
}
