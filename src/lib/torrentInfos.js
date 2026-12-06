import path from 'path';
import { writeFile, readFile, mkdir, readdir, unlink, stat } from 'node:fs/promises';
import parseTorrent from 'parse-torrent';
import {toMagnetURI} from 'parse-torrent';
import cache from './cache.js';
import config from './config.js';
import log from './log.js';

const TORRENT_FOLDER = `${config.dataFolder}/torrents`;
// .torrent files are kept 7 days (downloaded again when needed)
const CACHE_FILE_DAYS = 7;
// Torrent infos are kept 30 days: stream links stay valid that long
const INFOS_DAYS = 30;
// A .torrent file is a few hundred KB: bigger answers are not torrent files
const MAX_TORRENT_FILE_BYTES = 10 * 1024 * 1024;

export async function createTorrentFolder(){
  return mkdir(TORRENT_FOLDER, {recursive: true}).catch(err => log.warn(`Failed to create ${TORRENT_FOLDER}: ${err.message}`));
}

export async function cleanTorrentFolder(){
  const files = await readdir(TORRENT_FOLDER).catch(() => []);
  const expireTime = new Date().getTime() - 86400*CACHE_FILE_DAYS*1000;
  for (const file of files) {
    if(!file.endsWith('.torrent'))continue;
    const filePath = path.join(TORRENT_FOLDER, file);
    const stats = await stat(filePath).catch(() => null);
    if(stats && stats.ctimeMs < expireTime){
      await unlink(filePath).catch(() => {});
    }
  }
}

export async function get({link, id, magnetUrl, infoHash, name, size, type}){

  try {
    return await getById(id);
  }catch(err){}

  let parseInfos = null;
  let torrentLocation = '';
  link = link || magnetUrl || '';

  // Public torrents with a magnet: no download needed (faster). The files are then known
  // from the debrid cache check, or when the torrent is played.
  // Private and semi-private torrents need the .torrent file (passkey in the announce URL).
  const useMagnet = (!type || type == 'public') && `${magnetUrl || ''}`.startsWith('magnet');

  // Otherwise the .torrent file is downloaded: it also lists the files, used to check series episodes
  if(!useMagnet && link.startsWith('http')){

    try {

      torrentLocation = `${TORRENT_FOLDER}/${id}.torrent`;
      const buffer = await downloadTorrentFile({link, torrentLocation});
      parseInfos = await parseTorrent(buffer);

      // Private torrents are sent to the debrid as .torrent files (passkey in the trackers), never as magnets
      magnetUrl = parseInfos.private ? '' : toMagnetURI(parseInfos);

    }catch(err){

      torrentLocation = '';
      if(err.redirection && err.redirection.startsWith('magnet')){
        link = err.redirection;
      }else if(!magnetUrl){
        throw err;
      }

    }

  }

  if(!parseInfos){

    const magnet = useMagnet ? magnetUrl : (link.startsWith('magnet') ? link : magnetUrl);
    if(magnet && magnet.startsWith('magnet')){
      parseInfos = await parseTorrent(magnet);
      // The indexer title is more reliable than the magnet "dn", which can be missing or truncated
      parseInfos.name = name || parseInfos.name;
      parseInfos.length = parseInfos.length || size;
      parseInfos.private = parseInfos.private || (!!type && type != 'public');
      magnetUrl = magnet;
    }

  }

  if(!parseInfos || !parseInfos.infoHash){
    throw new Error(`Invalid link ${link}`);
  }

  const torrentInfos = {
    id,
    link,
    magnetUrl: magnetUrl || '',
    torrentLocation,
    infoHash: (parseInfos.infoHash || infoHash || '').toLowerCase(),
    name: parseInfos.name || name || '',
    private: parseInfos.private || false,
    size: parseInfos.length || size || -1,
    files: (parseInfos.files || []).map(file => {
      return {
        name: file.name,
        path: file.path,
        size: file.length
      }
    })
  };

  await setById(id, torrentInfos);

  return torrentInfos;

}

export async function getById(id){

  const cacheKey = `torrentInfos:${id}`;
  const infos = await cache.get(cacheKey);

  if(!infos){
    throw new Error(`Torrent infos cache seem expired for id ${id}`);
  }

  return infos;

}

async function setById(id, infos){

  const cacheKey = `torrentInfos:${id}`;
  await cache.set(cacheKey, infos, {ttl: 86400*INFOS_DAYS});

  return infos;

}

export async function getTorrentFile(infos){

  if(infos.torrentLocation){
    try {
      return await readFile(infos.torrentLocation);
    }catch(err){}
  }

  return downloadTorrentFile(infos);

}

async function downloadTorrentFile({link, torrentLocation}){

  const res = await fetch(link, {redirect: 'manual', signal: AbortSignal.timeout(30e3)});
  // The body of a refused answer is not read: the connection is released
  const refuse = (error) => {
    res.body?.cancel().catch(() => {});
    throw error;
  };

  if(res.headers.has('location')){
    refuse(Object.assign(new Error(`Redirection detected ...`), {redirection: res.headers.get('location')}));
  }

  if(!(res.headers.get('content-type') || '').includes('application/x-bittorrent')){
    refuse(new Error(`Invalid content-type: ${res.headers.get('content-type')}`));
  }

  if(res.status != 200){
    refuse(new Error(`Invalid status: ${res.status}`));
  }

  if(parseInt(res.headers.get('content-length')) > MAX_TORRENT_FILE_BYTES){
    refuse(new Error(`Torrent file too big: ${res.headers.get('content-length')} bytes`));
  }

  // Read with a size limit: an answer without content-length could be endless
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body){
    size += chunk.byteLength;
    if(size > MAX_TORRENT_FILE_BYTES){
      refuse(new Error(`Torrent file too big: over ${MAX_TORRENT_FILE_BYTES} bytes`));
    }
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks);

  if(torrentLocation){
    await writeFile(torrentLocation, buffer).catch(err => log.warn(`Failed to save torrent file: ${err.message}`));
  }
  return buffer;

}
