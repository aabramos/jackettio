# Jackettio

Selfhosted Stremio addon that resolve streams using Jackett and Debrid. It seamlessly integrates with private trackers.

## Features

- Resolve streams using Jackett and Debrid: Real-Debrid, AllDebrid, Debrid-Link, Premiumize and TorBox (native API, with cache check)
- Optional [StremThru](https://github.com/MunifTanjim/stremthru) instance: cache check for any service, plus EasyDebrid, Offcloud and PikPak
- Public / Private trackers
- Series: every release is checked before being shown (series title, season, episode, season packs, anime absolute numbering), and the episode file is checked inside packs when the file list is known
- TV packs priority
- Sorting
- Qualities filter
- Excludes keywords
- Good performances (caching of requests / search, prepare next episode ...)

## How series results are checked

Indexers often return releases of other seasons or episodes. Jackettio parses each release name and only keeps:

- releases of the requested episode (`S02E02`, `2x02`, `S02E01-E03` ...),
- season packs of the requested season (`S02`, `Season 2`, `S01-S03` ...) and complete series packs,
- anime releases numbered without season (`Show - 92`, `001-190`) when the number matches the absolute episode number.

When the files of a release are known (from the `.torrent` file or from the debrid cache check), the episode file must be inside, otherwise the release is removed. The selected file name is shown in the stream description.

Anime packs are often named after a part, without season number (`Kiko's Curious Journey Silver is Unbending`), with files numbered per part (`Kiko - 18.mkv`). These releases are not hidden:

- with TMDB metadata (`TMDB_ACCESS_TOKEN`), the part name is matched to the season name, so the season is verified;
- the number of files is compared to the number of episodes of each season: a pack with more episodes than the requested season is removed, a pack with exactly the episodes of only this season is verified;
- otherwise the release is shown after the verified ones, with `❔ Season not verified`.

## Performance

- Public torrents with a magnet link are used directly, without downloading the `.torrent` file.
- Jackettio does not wait for the slowest indexers: once half of them have answered, the others get `INDEXER_GRACE_SEC` more seconds (default 5). Late results are cached and shown on the next request. Set `INDEXER_GRACE_SEC=0` to always wait for all indexers.
- Search results stay fresh for 36 hours. Older results are still shown immediately while they are refreshed in the background.
- An indexer that fails or is slow several times in a row (`INDEXER_FAILURE_LIMIT`, default 3) is skipped for `INDEXER_COOLDOWN_SEC` (default 900 seconds), then tried again. A search slower than `SLOW_INDEXER_DURATION` (default 20 seconds) counts as slow.

## Cache size and logs

- The SQLite cache is limited to `CACHE_MAX_MB` (default 1024, `0` = no limit). Every hour, expired entries are removed and, when the cache is over the limit, the entries closest to expiring go first. The freed space is given back to the disk. Only the values Jackettio uses are cached (search results, series episodes), so a few hundred MB hold a lot. With Redis, set its `maxmemory` instead.
- `LOG_LEVEL`: `error`, `warn` (problems only: indexers, debrid, Jackett), `info` (default, also requests and played streams) or `debug` (details of each search).
- Docker keeps logs without limit by default. Add a rotation to each service of your compose file:

```yaml
    logging:
      driver: json-file
      options:
        max-size: 10m
        max-file: "3"
```

## TorBox

- Cache check with the list of files, so the episode file is verified inside cached packs.
- Torrents already in your TorBox account are marked `📥 Already in your debrid account`. Downloaded ones play instantly and are shown with the cached torrents (⚡), the others come first among the uncached torrents.

## Watching a series

- After you play an episode from a pack, the same pack is shown first for the next episodes (`▶️ Same release as your last episode`), even when the search does not return it. Same quality, audio and subtitles, and it starts instantly.
- Packs use their own autoplay group (`bingeGroup`), so the player's autoplay continues with the same pack.

## Languages

Release names are checked for audio languages (flags in the stream description, and "Prioritize audio languages" in /configure). Portuguese from Portugal (`PT-PT`, `Português`) and Brazil (`PT-BR`, `Dublado`) are told apart, and `Dual` / `Dual Audio` count as multiple languages.

## Filters

- Camera recordings and screeners (CAM, TS, TC, SCR ...) are hidden by default (`DEFAULT_EXCLUDE_LOW_QUALITY`).
- Maximum size of the played file, the episode inside a pack (`DEFAULT_MAX_FILE_SIZE_GB`, 0 = no limit).
- Dolby Vision, HDR10+, HDR10, HDR and 10-bit are shown in the stream description.

## Healthcheck and status page

- The Docker image has a healthcheck on `/health`: `docker ps` shows the container as `healthy` or `unhealthy`.
- `/status` shows the state of the addon: Jackett connection, each indexer (OK, failing, skipped and until when, last error) and the cache (entries, size on disk, use of the limit). `/status.json` gives the same as JSON. It shows no secret; set `STATUS_PAGE=false` to disable it.

## Choosing indexers

Fewer good indexers are faster than many: about 6 to 8 is enough. Use `/status` to spot the ones that keep failing. Indexers that work well with Jackettio:

- answer through an API rather than web pages, and give the info hash of each release (no extra download, instant debrid cache check);
- are not protected by Cloudflare, or you run a working FlareSolverr;
- have categories and real release names: DHT indexes without categories and clones of other sites return many wrong or fake results;
- cover what you watch: general indexers for movies and series, specialized ones for series and anime.

## StremThru

StremThru is **optional** and disabled by default. When enabled in the /configure page, debrid requests go through your StremThru instance. Your debrid API key is sent to this instance: run your own (https://github.com/MunifTanjim/stremthru).

## Automatic installation using cli script (recommended)

The cli script will install, configure, secure and update your addon. **Docker must be installed on your machine for the automatic installation.**

Three automatic installation options are available using cli script:

- 1) **Traefik** (recommended) - 
 You must have a domain configured for this machine, ports 80 and 443 must be opened.
 Your Addon will be available on the address: `https://your_domain`
 You can use [noip](https://www.noip.com) to create a free domain.

- 2) **Localtunnel** - 
 This installation use "[localtunnel](https://localtunnel.me/)" to expose the app on Internet.
 There's no need to configure a domain; you can run it directly on your local machine.
 However, you may encounter limitations imposed by LocalTunnel.
 All requests from the addons will go through LocalTunnel.
 Your Addon will be available on the address like `https://random-id.localtunnel.me`

- 3) **Local** - 
 Install locally without domain. Stremio App must run in same machine to work.
 Your Addon will be available on the address: `http://localhost`


```sh
# Create the directory where you want to store the installation configs
mkdir /home/jackettio && cd /home/jackettio

# Download the cli script
curl -fsSL https://raw.githubusercontent.com/aabramos/jackettio/master/cli.sh -o cli.sh

# Run the install
chmod +x ./cli.sh && ./cli.sh install
```


### cli scripts commands details
```sh
# Install all containers and configure them
./cli.sh install

# Update all containers to the last version
./cli.sh update

# Stop all containers
./cli.sh stop

# Start all containers
./cli.sh start

# Stop and remove all containers.
./cli.sh down

# Reset jackett dashboard password
./cli.sh jackett-password
```

## Manual installation

**You must have a Jackett instance installed for manual installation. Node.js 24.15 or newer is required (the built-in SQLite module is stable from this version).**

```sh
# Clone the repo
git clone https://github.com/aabramos/jackettio.git

# Go inside the folder
cd jackettio

# Install dependencies
npm ci

# Run
JACKETT_API_KEY=API_KEY JACKETT_URL=http://localhost:9117 npm start
```

## Manual installation with Docker image

```sh
# Create env file
touch .env

# Add settings to env file, change these settings with yours
# See configuration below
echo "JACKETT_URL=http://localhost:9117" >> .env
echo "JACKETT_API_KEY=key" >> .env

# Create data volume
docker volume create jackettio_data

# Run the container
docker run --env-file .env \
    -v jackettio_data:/data \
    -e DATA_FOLDER=/data \
    --name jackettio \
    -p 4000:4000 \
    -d ghcr.io/aabramos/jackettio:latest
```

`DATA_FOLDER=/data` is needed to keep the cache between restarts. If you mount a folder of the host instead of a volume (`-v /path/on/host:/data`), the addon runs as user 1000 in the container, so give it the folder first:

```sh
sudo chown -R 1000:1000 /path/on/host
```

## Configuration

Jackettio is designed for selfhosted, whether for personal or public use. As a server owner, effortlessly configure many settings with environment variables.

- **Addon ID** `ADDON_ID` Change the `id` field in stremio manifest
- **Default user settings:** `DEFAULT_*` All default settings available for user configuration on the /configure page are fully customizable
- **Immulatable user settings:** `IMMULATABLE_USER_CONFIG_KEYS` List of user settings that will no longer be accessible for modification or viewing on the /configure page. Example: `maxTorrents,priotizePackTorrents`
- **StremThru:** `DEFAULT_USE_STREMTHRU=true` and `STREMTHRU_URL=http://your-stremthru:8080` to enable StremThru by default
- **Cloudflare:** `TRUST_CF_IP_HEADER=true` only when the addon is behind Cloudflare (the client IP is read from `CF-Connecting-IP`)
- And more ..., see all configurations in [config.js file](src/lib/config.js).

## Security

- The addon URL contains your configuration, including your debrid API key: don't share your manifest or stream links.
- Pages are served with `Referrer-Policy: no-referrer`, so the URL with your configuration is never sent to other sites.
- If you host a public instance, users can enter a StremThru or MediaFlow URL that the server will call. Lock these settings with `IMMULATABLE_USER_CONFIG_KEYS=useStremThru,stremthruUrl,enableMediaFlow,mediaflowProxyUrl`, and adjust `RATE_LIMIT_WINDOW` / `RATE_LIMIT_REQUEST`.
- `/status` shows the indexers and their errors, nothing secret. Set `STATUS_PAGE=false` to hide it.
- Only enable `TRUST_CF_IP_HEADER` behind Cloudflare.

## Disclaimer

Jackettio does not host, store or distribute any content. It searches the indexers configured in your own Jackett instance and sends the results to your own debrid service. You are responsible for what you configure and watch: only use it with content you have the right to access, in compliance with the law of your country.

## Development

```sh
npm ci
npm test
```

`shims/cross-fetch-ponyfill` replaces a dependency of `parse-torrent` with the `fetch` built into Node.js (see `overrides` in `package.json`): it removes `node-fetch` and its deprecated dependencies.

GitHub Actions runs the tests (Node 24.15 and the latest 24) and `npm audit` on each push to `master` and on pull requests. Publishing a release runs them again before the Docker image is built: no image is published when a test fails. Dependabot opens a pull request each week for dependency, GitHub Actions and Node image updates.
