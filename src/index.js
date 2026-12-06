import config from './lib/config.js';
import cache, {clean as cleanCache} from './lib/cache.js';
import log from './lib/log.js';
import * as icon from './lib/icon.js';
import {cleanTorrentFolder, createTorrentFolder} from './lib/torrentInfos.js';
import {app, addon} from './app.js';

// A background task must not stop the addon: errors are logged
process.on('unhandledRejection', err => log.error('Unhandled error:', err?.stack || err));

const logError = (task) => (err) => log.warn(`${task} failed: ${err?.message || err}`);

const server = app.listen(config.port, async () => {

  // Always shown, whatever the log level
  console.log('───────────────────────────────────────');
  console.log(`Started addon ${addon.name} v${addon.version}`);
  console.log(`Server listen at: http://localhost:${config.port}`);
  console.log('───────────────────────────────────────');

  let tunnel;
  if(config.localtunnel){
    try {
      // Loaded only when enabled
      const {default: localtunnel} = await import('localtunnel');
      const subdomain = await cache.get('localtunnel:subdomain');
      tunnel = await localtunnel({port: config.port, subdomain});
      await cache.set('localtunnel:subdomain', tunnel.clientId, {ttl: 86400*365});
      log.info(`Your addon is available on the following address: ${tunnel.url}/configure`);
      tunnel.on('close', () => log.info('Tunnels are closed'));
      tunnel.on('error', logError('Localtunnel'));
    }catch(err){
      logError('Localtunnel')(err);
    }
  }

  icon.download().catch(logError('Icon download'));

  const intervals = [];
  await createTorrentFolder();
  intervals.push(setInterval(() => cleanTorrentFolder().catch(logError('Torrent folder clean')), 3600e3));

  // Expired entries, size limit and disk space
  cleanCache().catch(logError('Cache clean'));
  intervals.push(setInterval(() => cleanCache().catch(logError('Cache clean')), 3600e3));

  function closeGracefully(signal) {
    log.info(`Received signal to terminate: ${signal}`);
    if(tunnel)tunnel.close();
    intervals.forEach(interval => clearInterval(interval));
    server.close(() => {
      log.info('Server closed');
      cache.close();
      process.kill(process.pid, signal);
    });
    // Idle keep-alive connections would keep the server open
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  }
  process.once('SIGINT', closeGracefully);
  process.once('SIGTERM', closeGracefully);

});
