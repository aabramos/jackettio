import cache from '../cache.js';

// Only the values used by Jackettio are cached: a long series answer (all episodes with their
// descriptions and pictures) is several hundred KB.
const compactMeta = (data) => {
  const meta = data?.meta;
  if(!meta)return {meta: null};
  return {meta: {
    name: meta.name,
    releaseInfo: meta.releaseInfo,
    imdb_id: meta.imdb_id,
    ...(Array.isArray(meta.videos) ? {videos: meta.videos.map(({season, number, id}) => ({season, number, id}))} : {})
  }};
};

export default class Cinemeta {

  static id = 'cinemeta';
  static name = 'Cinemeta';

  async getMovieById(id){
    
    const data = await this.#request('GET', `/meta/movie/${id}.json`, {}, {key: `movie:${id}`, ttl: 3600*3, compact: compactMeta});
    const meta = data.meta;
    if(!meta){
      throw new Error(`Cinemeta: movie ${id} not found`);
    }

    return {
      name: meta.name,
      names: [meta.name],
      year: parseInt(meta.releaseInfo),
      imdb_id: meta.imdb_id,
      type: 'movie',
      stremioId: id,
      id,
    };

  }

  async getEpisodeById(id, season, episode){

    const data = await this.#request('GET', `/meta/series/${id}.json`, {}, {key: `series:${id}`, ttl: 3600*3, compact: compactMeta});
    const meta = data.meta;
    if(!meta){
      throw new Error(`Cinemeta: series ${id} not found`);
    }

    return {
      name: meta.name,
      names: [meta.name],
      year: parseInt(`${meta.releaseInfo}`.split('-').shift()),
      imdb_id: meta.imdb_id,
      type: 'series',
      stremioId: `${id}:${season}:${episode}`,
      id,
      season,
      episode,
      seasonNames: {},
      episodes: (meta.videos || []).map(video => {
        return {
          season: video.season,
          episode: video.number,
          stremioId: video.id
        }
      })
    };

  }

  async getLanguages(){
    return [];
  }

  async #request(method, path, opts, cacheOpts){

    cacheOpts = Object.assign({key: '', ttl: 0, compact: null}, cacheOpts || {});
    opts = opts || {};
    opts = Object.assign(opts, {
      method,
      headers: Object.assign(opts.headers || {}, {
        'accept': 'application/json'
      })
    });

    let data;

    if(cacheOpts.key){
      data = await cache.get(`cinemeta:2:${cacheOpts.key}`);
      if(data)return data;
    }

    const url = `https://v3-cinemeta.strem.io${path}?${new URLSearchParams(opts.query).toString()}`;
    // A request that never answers would block the addon: 30s maximum
    const res = await fetch(url, {...opts, signal: AbortSignal.timeout(30e3)});
    data = await res.json();

    if(!res.ok){
      throw new Error(`Invalid Cinemeta api result: ${JSON.stringify(data).slice(0, 200)}`);
    }

    if(cacheOpts.compact)data = cacheOpts.compact(data);

    if(data && cacheOpts.key && cacheOpts.ttl > 0){
      await cache.set(`cinemeta:2:${cacheOpts.key}`, data, {ttl: cacheOpts.ttl})
    }

    return data;

  }

}
