import {createHash} from 'crypto';
import {ERROR} from './const.js';

export default class AllDebrid {

  static id = 'alldebrid';
  static name = 'AllDebrid';
  static shortName = 'AD';
  static cacheCheckAvailable = false;
  static configFields = [
    {
      type: 'text', 
      name: 'debridApiKey', 
      label: `AllDebrid API Key`, 
      required: true, 
      href: {value: 'https://alldebrid.com/apikeys', label:'Get API Key Here'}
    }
  ];

  #apiKey;
  #ip;

  constructor(userConfig) {
    Object.assign(this, this.constructor);
    this.#apiKey = userConfig.debridApiKey;
    this.#ip = userConfig.ip || '';
  }

  async getTorrentsCached(torrents){
    return [];
  }

  async getProgressTorrents(torrents){
    const res = await this.#request('POST', '/magnet/status', {version: 'v4.1'});
    const magnets = Array.isArray(res.data?.magnets) ? res.data.magnets : Object.values(res.data?.magnets || {});
    return magnets.reduce((progress, magnet) => {
      const percent = magnet.processingPerc ?? (magnet.size ? Math.round((magnet.downloaded || 0) / magnet.size * 100) : 0);
      progress[`${magnet.hash || ''}`.toLowerCase()] = {
        percent: percent || 0,
        speed: magnet.downloadSpeed || 0
      }
      return progress;
    }, {});
  }

  async getFilesFromHash(infoHash){
    return this.getFilesFromMagnet(infoHash, infoHash);
  }

  async getFilesFromMagnet(url, infoHash){
    const body = new FormData();
    body.append('magnets[]', url);
    const res = await this.#request('POST', `/magnet/upload`, {body});
    const magnet = res.data.magnets[0] || res.data.magnets;
    return this.#getFilesFromTorrent(magnet.id);
  }

  async getFilesFromBuffer(buffer, infoHash){
    const body = new FormData();
    body.append('files[0]', new Blob([buffer]), 'file.torrent');
    const res = await this.#request('POST', `/magnet/upload/file`, {body});
    const file = res.data.files[0] || res.data.files;
    return this.#getFilesFromTorrent(file.id);
  }

  async getDownload(file){
    const query = {link: file.url};
    const res = await this.#request('GET', '/link/unlock', {query});
    return res.data.link;
  }

  async getUserHash(){
    return createHash('md5').update(this.#apiKey).digest('hex');
  }

  async #getFilesFromTorrent(id){

    // v4/magnet/status is deprecated: v4.1/magnet/status gives the status, v4/magnet/files the files
    const statusBody = new FormData();
    statusBody.append('id', id);
    const status = (await this.#request('POST', '/magnet/status', {version: 'v4.1', body: statusBody})).data?.magnets;
    const magnet = Array.isArray(status) ? status[0] : status;

    if(!magnet || (magnet.status != 'Ready' && magnet.statusCode != 4)){
      throw new Error(ERROR.NOT_READY);
    }

    let files;
    if(Array.isArray(magnet.links) && magnet.links.length){
      // Former format, links listed in the status
      files = magnet.links.map(link => ({name: link.filename, path: link.filename, size: link.size, url: link.link}));
    }else{
      const filesBody = new FormData();
      filesBody.append('id[]', id);
      const res = await this.#request('POST', '/magnet/files', {body: filesBody});
      const item = (res.data?.magnets || []).find(m => `${m.id}` == `${id}`) || res.data?.magnets?.[0];
      if(!item || item.error){
        throw new Error(item?.error?.message || ERROR.NOT_READY);
      }
      files = flattenFiles(item.files || []);
    }

    return files.map((file, index) => ({
      name: file.name,
      path: file.path,
      size: file.size,
      id: `${magnet.id || id}:${index}`,
      url: file.url,
      ready: true
    }));

  }

  async #request(method, path, opts){

    opts = opts || {};
    const version = opts.version || 'v4';
    opts = Object.assign(opts, {
      method,
      headers: Object.assign({
        'user-agent': 'jackettio',
        'accept': 'application/json',
        'authorization': `Bearer ${this.#apiKey}`
      }, opts.headers || {}),
      query: Object.assign({
        'agent': 'jackettio',
        'ip': this.#ip
      }, opts.query || {})
    });

    const url = `https://api.alldebrid.com/${version}${path}?${new URLSearchParams(opts.query).toString()}`;
    const res = await fetch(url, {method: opts.method, headers: opts.headers, body: opts.body, signal: AbortSignal.timeout(30e3)});
    const data = await res.json().catch(() => ({status: 'error', error: {code: `HTTP_${res.status}`}}));

    if(data.status != 'success'){
      switch(data.error?.code || ''){
        case 'AUTH_BAD_APIKEY':
        case 'AUTH_MISSING_APIKEY':
          throw new Error(ERROR.EXPIRED_API_KEY);
        case 'AUTH_BLOCKED':
          throw new Error(ERROR.TWO_FACTOR_AUTH);
        case 'MAGNET_MUST_BE_PREMIUM':
        case 'FREE_TRIAL_LIMIT_REACHED':
        case 'MUST_BE_PREMIUM':
          throw new Error(ERROR.NOT_PREMIUM);
        default:
          throw new Error(`Invalid AD api result: ${JSON.stringify(data)}`);
      }
    }

    return data;

  }

}

// Files tree of /magnet/files: folders {n, e: [children]}, files {n: name, s: size, l: link}
function flattenFiles(nodes, prefix = ''){
  return nodes.flatMap(node => Array.isArray(node.e)
    ? flattenFiles(node.e, `${prefix}${node.n}/`)
    : [{name: node.n, path: `${prefix}${node.n}`, size: node.s, url: node.l}]);
}
