# Production Docker Compose Configuration

## Current Production Setup ({env.prod_host})

The production container must use these mount paths:

```yaml
version: '3'
services:
  daylightstation:
    image: kckern/daylight-station:latest
    container_name: daylight-station
    environment:
      - NODE_ENV=production
    ports:
      - 3111:3111
    volumes:
      - /media/{user}/DockerDrive/Dropbox/Apps/DaylightStation/data:/usr/src/app/data
      - /media/{user}/DockerDrive/Dropbox/Apps/DaylightStation/media:/usr/src/app/media
      - /media/{user}/DockerDrive/daylight-logs:/usr/src/app/logs
    restart: unless-stopped
```

## Deploy Command

```bash
ssh {env.prod_host} 'docker stop daylight-station && docker rm daylight-station && docker run -d --name daylight-station --restart unless-stopped --network kckern-net -p 3111:3111 -v /media/{user}/DockerDrive/Dropbox/Apps/DaylightStation/data:/usr/src/app/data -v /media/{user}/DockerDrive/Dropbox/Apps/DaylightStation/media:/usr/src/app/media -v /media/{user}/DockerDrive/daylight-logs:/usr/src/app/logs -v /media/{user}/Media/Archives:/usr/src/app/archives kckern/daylight-station:latest'
```

## Critical Notes

- **Data mount**: Must point to Dropbox sync location (not Docker/DaylightStation/data)
- **Port and network**: The production container exposes its combined HTTP/WS service on 3111 and joins `kckern-net`.
- **Logs mount**: `/usr/src/app/logs` must be bound to `DockerDrive/daylight-logs`; without it the configured general file sink is intentionally disabled. Check the API status's `logging.transportStatus` after deploy for file writability and remote-sink drops.
- **Config**: System config at `/media/{user}/DockerDrive/Dropbox/Apps/DaylightStation/data/system/`
- **Secrets**: API keys and auth stored in `/media/{user}/DockerDrive/Dropbox/Apps/DaylightStation/data/system/secrets.yml`

## Verification

```bash
# Check container status
ssh {env.prod_host} 'docker ps | grep daylight'

# Test endpoint directly
curl -s http://{env.prod_host}:3111/api/v1/info | jq '.logging'

# Check mounts
ssh {env.prod_host} 'docker exec daylight-station ls -la /usr/src/app/data/system/'
```

## Build Metadata

Each deployed image contains a `/build.txt` file with build information:

```bash
# Check build info
ssh {env.prod_host} 'docker exec daylight-station cat /build.txt'
```

Example output:
```
Build Time: 2026-01-14 15:30:45 PST
Commit: abc1234
```

The Dockerfile writes this metadata from the build arguments. The [build script](../../tools/scripts/build-daylight.sh) supplies them:
- **Build Time**: Timestamp in Pacific Standard Time when the image was built
- **Commit**: Short git commit hash from the source repository

**Related code:** [Build script](../../tools/scripts/build-daylight.sh) and [Dockerfile](../../tools/docker/Dockerfile)
