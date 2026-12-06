import cache from '../cache.js';
import config from '../config.js';

// Only the values used by Jackettio are cached
const compactFind = (data) => ({
  movie_results: (data?.movie_results || []).slice(0, 1).map(({title, original_title, release_date}) => ({title, original_title, release_date})),
  tv_results: (data?.tv_results || []).slice(0, 1).map(({id}) => ({id}))
});
const compactSeries = (data) => ({
  name: data?.name,
  original_name: data?.original_name,
  first_air_date: data?.first_air_date,
  seasons: (data?.seasons || []).map(({season_number, name, episode_count}) => ({season_number, name, episode_count}))
});

export default class Tmdb {

  static id = 'tmdb';
  static name = 'The Movie Database';

  async getMovieById(id, language){
    
    const searchId = await this.#request('GET', `/3/find/${id}`, {query: {external_source: 'imdb_id', language: language || 'en-US'}}, {key: `searchId:${id}:${language || '-'}`, ttl: 3600*3, compact: compactFind});
    const meta = searchId.movie_results?.[0];
    if(!meta){
      throw new Error(`TMDB: movie ${id} not found`);
    }

    return {
      name: meta.title || meta.original_title,
      names: [meta.title, meta.original_title].filter(Boolean),
      year: parseInt(`${meta.release_date}`.split('-').shift()),
      imdb_id: id,
      type: 'movie',
      stremioId: id,
      id,
    };

  }

  async getEpisodeById(id, season, episode, language){

    const searchId = await this.#request('GET', `/3/find/${id}`, {query: {external_source: 'imdb_id'}}, {key: `searchId:${id}`, ttl: 3600*3, compact: compactFind});
    const tmdbId = searchId.tv_results?.[0]?.id;
    if(!tmdbId){
      throw new Error(`TMDB: series ${id} not found`);
    }
    const meta = await this.#request('GET', `/3/tv/${tmdbId}`, {query: {language: language || 'en-US'}}, {key: `${id}:${language || '-'}`, ttl: 3600*3, compact: compactSeries});

    const episodes = [];
    // Named seasons ("Silver is Unbending") help to match anime releases named after a part
    const seasonNames = {};
    (meta.seasons || []).forEach(s => {
      if(s.season_number > 0 && s.name && !/^(season|saison|temporada|staffel|stagione|series|specials?)\b/i.test(s.name.trim())){
        seasonNames[s.season_number] = s.name;
      }
    });
    (meta.seasons || []).forEach(s => {
      for(let e = 1; e <= s.episode_count; e++){
        episodes.push({
          season: s.season_number,
          episode: e,
          stremioId: `${id}:${s.season_number}:${e}`
        });
      }
    });

    return {
      name: meta.name || meta.original_name,
      names: [meta.name, meta.original_name].filter(Boolean),
      year: parseInt(`${meta.first_air_date}`.split('-').shift()),
      imdb_id: id,
      type: 'series',
      stremioId: `${id}:${season}:${episode}`,
      id,
      season,
      episode,
      episodes,
      seasonNames
    };

  }

  async getLanguages(){
    return [{value: '', label: '🌎Original (Recommended)'}].concat(...config.languages.map(language => ({value: language.iso639, label: language.label})).filter(language => language.value));
  }

  async #request(method, path, opts, cacheOpts){

    if(!config.tmdbAccessToken){
      throw new Error(`config.tmdbAccessToken is not configured`);
    }

    cacheOpts = Object.assign({key: '', ttl: 0, compact: null}, cacheOpts || {});
    opts = opts || {};
    opts = Object.assign(opts, {
      method,
      headers: Object.assign(opts.headers || {}, {
        'accept': 'application/json',
        'authorization': `Bearer ${config.tmdbAccessToken}`
      })
    });

    let data;

    if(cacheOpts.key){
      data = await cache.get(`tmdb:2:${cacheOpts.key}`);
      if(data)return data;
    }

    const url = `https://api.themoviedb.org${path}?${new URLSearchParams(opts.query).toString()}`;
    // A request that never answers would block the addon: 30s maximum
    const res = await fetch(url, {...opts, signal: AbortSignal.timeout(30e3)});
    data = await res.json();

    if(!res.ok){
      throw new Error(`Invalid TMDB api result: ${JSON.stringify(data).slice(0, 200)}`);
    }

    if(cacheOpts.compact)data = cacheOpts.compact(data);

    if(data && cacheOpts.key && cacheOpts.ttl > 0){
      await cache.set(`tmdb:2:${cacheOpts.key}`, data, {ttl: cacheOpts.ttl})
    }

    return data;

  }

}
