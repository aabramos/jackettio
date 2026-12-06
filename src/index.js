import config from './lib/config.js';
import cache, {vacuum as vacuumCache, clean as cleanCache} from './lib/cache.js';
import * as icon from './lib/icon.js';
import {cleanTorrentFolder, createTorrentFolder} from './lib/torrentInfos.js';
import {app, addon} from './app.js';

// A background task must not stop the addon: errors are logged
process.on('unhandledRejection', err => console.error('Unhandled error:', err?.stack || err));

const logError = (task) => (err) => console.log(`${task} failed: ${err?.message || err}`);

const server = app.listen(config.port, async () => {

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
      console.log(`Your addon is available on the following address: ${tunnel.url}/configure`);
      tunnel.on('close', () => console.log("tunnels are closed"));
      tunnel.on('error', logError('Localtunnel'));
    }catch(err){
      logError('Localtunnel')(err);
    }
  }

  icon.download().catch(logError('Icon download'));

  const intervals = [];
  await createTorrentFolder();
  intervals.push(setInterval(() => cleanTorrentFolder().catch(logError('Torrent folder clean')), 3600e3));

  vacuumCache().catch(logError('Cache vacuum'));
  intervals.push(setInterval(() => vacuumCache().catch(logError('Cache vacuum')), 86400e3*7));

  cleanCache().catch(logError('Cache clean'));
  intervals.push(setInterval(() => cleanCache().catch(logError('Cache clean')), 3600e3));

  function closeGracefully(signal) {
    console.log(`Received signal to terminate: ${signal}`);
    if(tunnel)tunnel.close();
    intervals.forEach(interval => clearInterval(interval));
    server.close(() => {
      console.log('Server closed');
      process.kill(process.pid, signal);
    });
    // Idle keep-alive connections would keep the server open
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  }
  process.once('SIGINT', closeGracefully);
  process.once('SIGTERM', closeGracefully);

});
