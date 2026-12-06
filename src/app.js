import {marked} from 'marked';
import compression from 'compression';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import {readFileSync} from "fs";
import config from './lib/config.js';
import cache from './lib/cache.js';
import path from 'path';
import * as meta from './lib/meta.js';
import * as icon from './lib/icon.js';
import * as debrid from './lib/debrid.js';
import {getIndexers} from './lib/jackett.js';
import * as jackettio from "./lib/jackettio.js";
import {decodeUserConfig, isPublicIp} from './lib/util.js';
import {getStatus, renderStatus} from './lib/status.js';
import log from './lib/log.js';

// Express application (routes). The server is started by index.js.

const welcomeMessageHtml = config.welcomeMessage ? `${marked.parse(config.welcomeMessage)}<div class="my-4 border-top border-secondary-subtle"></div>` : '';
export const addon = JSON.parse(readFileSync(path.join(import.meta.dirname, '../package.json')));
const configureTemplate = readFileSync(path.join(import.meta.dirname, 'template/configure.html')).toString();

// Error video shown in the player for each debrid error
const ERROR_VIDEOS = {
  [debrid.ERROR.NOT_READY]: 'not_ready',
  [debrid.ERROR.EXPIRED_API_KEY]: 'expired_api_key',
  [debrid.ERROR.NOT_PREMIUM]: 'not_premium',
  [debrid.ERROR.ACCESS_DENIED]: 'access_denied',
  [debrid.ERROR.TWO_FACTOR_AUTH]: 'two_factor_auth'
};

const publicUrl = (req) => `${req.hostname == 'localhost' ? 'http' : 'https'}://${req.hostname}`;

// Request parameters from the URL
const TYPES = ['movie', 'series'];
const ID_PATTERN = /^tt\d{1,10}(:\d{1,4}:\d{1,5})?$/;
const TORRENT_ID_PATTERN = /^[\w.-]{1,100}$/;
const isValidRequest = ({type, id}) => TYPES.includes(type) && ID_PATTERN.test(id) && (type == 'movie') == !id.includes(':');

// User config of the request. The client IP is only sent to the debrid service when it is a public IP:
// a local network IP (when the addon is used at home) means nothing to it.
const requestUserConfig = (req) => Object.assign(decodeUserConfig(req.params.userConfig), {ip: isPublicIp(req.clientIp) ? req.clientIp : ''});

export const app = express();

const respond = (res, data) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', '*')
  res.setHeader('Content-Type', 'application/json')
  res.send(data)
};

function rateLimitHandler(req, res, next, options){
  if(req.originalUrl.includes('/download/')){
    return res.redirect(302, '/videos/error.mp4');
  }
  if(req.originalUrl.includes('/stream/')){
    const resetInMs = new Date(req.rateLimit.resetTime) - new Date();
    return respond(res, {streams: [{
      name: `${config.addonName}`,
      title: `🛑 Too many requests, please try in ${Math.ceil(resetInMs / 1000 / 60)} minute(s).`,
      url: '#'
    }]});
  }
  return res.status(options.statusCode).send(options.message);
}

const limiter = rateLimit({
  windowMs: config.rateLimitWindow * 1000,
  max: config.rateLimitRequest,
  legacyHeaders: false,
  standardHeaders: 'draft-7',
  keyGenerator: (req) => req.clientIp || req.ip,
  handler: rateLimitHandler
});

// Playing a video: more requests allowed than for searches
const downloadLimiter = rateLimit({
  windowMs: config.rateLimitWindow * 1000,
  max: config.rateLimitRequest * 3,
  legacyHeaders: false,
  standardHeaders: 'draft-7',
  keyGenerator: (req) => req.clientIp || req.ip,
  handler: rateLimitHandler
});

app.set('trust proxy', config.trustProxy);
app.disable('x-powered-by');

// Addon URLs contain the user config (debrid API key): pages never send them to other sites as referrer
app.use((req, res, next) => {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

app.use((req, res, next) => {
  req.clientIp = req.ip;
  if(config.trustCfIpHeader && req.get('CF-Connecting-IP')){
    req.clientIp = req.get('CF-Connecting-IP');
  }
  next();
});

app.use(compression());
app.use(express.static(path.join(import.meta.dirname, 'static'), {maxAge: 86400e3}));

app.get('/', (req, res) => {
  res.redirect('/configure')
  res.end();
});

app.get('/icon', async (req, res) => {
  const filePath = await icon.getLocation();
  res.contentType(path.basename(filePath));
  res.setHeader('Cache-Control', `public, max-age=${3600}`);
  return res.sendFile(filePath);
});

// Docker healthcheck (not logged)
app.get('/health', async (req, res) => {
  try {
    await cache.get('health');
    res.json({status: 'ok', version: addon.version});
  }catch(err){
    res.status(503).json({status: 'error', error: err.message});
  }
});

if(config.statusPage){
  // Addon state (indexers health, cache), without secrets
  app.get('/status.json', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.json(await getStatus(addon.version));
    }catch(err){
      res.status(500).json({error: err.message});
    }
  });
  app.get('/status', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.send(renderStatus(await getStatus(addon.version), config.addonName));
    }catch(err){
      res.status(500).send('Status unavailable');
    }
  });
}

app.use((req, res, next) => {
  log.info(`${req.method} ${req.path.replace(/\/eyJ[\w=+\-]+/g, '/*******************')}`);
  next();
});

app.get('/:userConfig?/configure', async(req, res) => {
  const indexers = (await getIndexers().catch(() => []))
    .map(indexer => ({
      value: indexer.id,
      label: indexer.title,
      types: ['movie', 'series'].filter(type => indexer.searching[type].available)
    }));
  const templateConfig = {
    debrids: await debrid.list(),
    addon: {
      version: addon.version,
      name: config.addonName
    },
    userConfig: req.params.userConfig || '',
    defaultUserConfig: config.defaultUserConfig,
    qualities: config.qualities,
    languages: config.languages.map(l => ({value: l.value, label: l.label})).filter(v => v.value != 'multi'),
    metaLanguages: await meta.getLanguages().catch(() => []),
    sorts: config.sorts,
    indexers,
    passkey: {enabled: false},
    immulatableUserConfigKeys: config.immulatableUserConfigKeys
  };
  if(config.replacePasskey){
    templateConfig.passkey = {
      enabled: true,
      infoUrl: config.replacePasskeyInfoUrl,
      pattern: config.replacePasskeyPattern
    }
  }
  // Escape "<" so that values can't close the script tag
  const template = configureTemplate
    .replace('/** import-config */', () => `const config = ${JSON.stringify(templateConfig, null, 2).replace(/</g, '\\u003c')}`)
    .replace('<!-- welcome-message -->', () => welcomeMessageHtml);
  return res.send(template);
});

// https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/advanced.md#using-user-data-in-addons
app.get("/:userConfig?/manifest.json", async(req, res) => {
  const manifest = {
    id: config.addonId,
    version: addon.version,
    name: config.addonName,
    description: config.addonDescription,
    icon: `${publicUrl(req)}/icon`,
    resources: ["stream"],
    types: ["movie", "series"],
    idPrefixes: ["tt"],
    catalogs: [],
    behaviorHints: {configurable: true}
  };
  if(req.params.userConfig){
    try {
      const debridInstance = debrid.instance(decodeUserConfig(req.params.userConfig));
      manifest.name += ` ${debridInstance.shortName}`;
    }catch(err){
      log.warn(`manifest: ${err.message || err}`);
    }
  }
  respond(res, manifest);
});

app.get("/:userConfig/stream/:type/:id.json", limiter, async(req, res) => {

  if(!isValidRequest(req.params)){
    return respond(res, {streams: []});
  }

  try {

    const streams = await jackettio.getStreams(
      requestUserConfig(req),
      req.params.type,
      req.params.id,
      publicUrl(req)
    );

    return respond(res, {streams});

  }catch(err){

    log.warn(req.params.id, err.message || err);
    return respond(res, {streams: []});

  }

});

app.get("/stream/:type/:id.json", async(req, res) => {

  return respond(res, {streams: [{
    name: config.addonName,
    title: `ℹ Kindly configure this addon to access streams.`,
    url: '#'
  }]});

});

app.use('/:userConfig/download/:type/:id/:torrentId/:name?', downloadLimiter, async(req, res, next) => {

  if (req.method !== 'GET' && req.method !== 'HEAD'){
    return next();
  }

  if(!isValidRequest(req.params) || !TORRENT_ID_PATTERN.test(req.params.torrentId)){
    return res.redirect(302, '/videos/error.mp4');
  }

  try {

    const url = await jackettio.getDownload(
      requestUserConfig(req),
      req.params.type,
      req.params.id,
      req.params.torrentId
    );

    const parsed = new URL(url);
    const cut = (value) => value ? `${value.slice(0, 5)}******${value.slice(-5)}` : '';
    log.info(`${req.params.id} : Redirect: ${parsed.protocol}//${parsed.host}${cut(parsed.pathname)}${cut(parsed.search)}`);
    res.redirect(302, url);

  }catch(err){

    log.warn(req.params.id, err.message || err);
    res.redirect(302, `/videos/${ERROR_VIDEOS[err.message] || 'error'}.mp4`);

  }

});

app.use((req, res) => {
  if (req.xhr) {
    res.status(404).send({ error: 'Page not found!' })
  } else {
    res.status(404).send('Page not found!');
  }
});

app.use((err, req, res, next) => {
  log.error(err.stack)
  if (req.xhr) {
    res.status(500).send({ error: 'Something broke!' })
  } else {
    res.status(500).send('Something broke!');
  }
});
