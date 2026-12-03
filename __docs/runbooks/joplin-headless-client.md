# Headless Joplin client for Notes

The Notes app (`/notes`) reads and writes through a Joplin **client's** Data
API, not Joplin Server. On the prod host a headless Joplin terminal client
runs as systemd **user** services of the service account (no container, no
sudo). Background: `__docs/reference/integrations/joplin.md`.

## What runs where

| Piece | Location |
|-------|----------|
| Joplin terminal client (npm `joplin`) | `~/.local/share/joplin-cli/` (installed with `npm install --prefix ~/.local/share/joplin-cli joplin`; its native modules build on the host's Node 24) |
| Profile (SQLite DB, settings, logs) | `~/.config/joplin-headless/` (mode 700; `log.txt`, `log-clipper.txt`) |
| Data API (clipper) | `127.0.0.1:{joplin_api_port}`: the clipper binds loopback only |
| Forwarder | `~/.local/share/joplin-cli/bin/joplin-forward.mjs`: plain TCP from `{docker_gateway}:{joplin_forward_port}` to the loopback clipper |
| Backend config | `data/household/auth/joplin.yml`: `data_api_url` = `http://{docker_gateway}:{joplin_forward_port}`, `data_api_token` = the profile's `api.token` |

`{docker_gateway}` is the host's address on a docker network the
`daylight-station` container is attached to (`sudo docker inspect
daylight-station`, `.NetworkSettings.Networks.*.Gateway`). The forwarder binds
only that address. It refuses `0.0.0.0`, so the Data API is never exposed on
the LAN.

## Services (`~/.config/systemd/user/`)

| Unit | Does |
|------|------|
| `daylight-joplin.service` | `joplin --profile ~/.config/joplin-headless server start` (Data API), `Restart=always` |
| `daylight-joplin-forward.service` | the forwarder (`LISTEN_HOST`, `LISTEN_PORT`, `TARGET_PORT` env), `Restart=always` |
| `daylight-joplin-sync.timer` → `daylight-joplin-sync.service` | `joplin --profile … sync` every 5 minutes (oneshot) |

`server start` does not sync on its own: in command mode the CLI never
starts Joplin's recurrent sync, so the timer handles syncing. A sync and the
running clipper share the profile safely. The timer never overlaps
two syncs.

The units survive a reboot only when lingering is enabled for the service
account (`loginctl show-user <user> -p Linger`; enabling it needs the
owner's sudo: `sudo loginctl enable-linger <user>`). Without lingering, they
start at the account's first login.

## Everyday commands

```bash
systemctl --user status daylight-joplin daylight-joplin-forward daylight-joplin-sync.timer
systemctl --user restart daylight-joplin daylight-joplin-forward
systemctl --user start daylight-joplin-sync.service      # sync now
journalctl --user -u daylight-joplin-sync --since -1h

# From inside the backend container: should print "JoplinClipperServer"
sudo docker exec daylight-station sh -c \
  'node -e "fetch(\"http://{docker_gateway}:{joplin_forward_port}/ping\").then(r=>r.text()).then(console.log)"'
```

## Setting up from scratch

1. Install: `nice npm install --prefix ~/.local/share/joplin-cli joplin`.
2. Point the profile at Joplin Server with the `sync:` values from the auth
   file. Pass the password through a shell variable and never echo it:
   `joplin --profile ~/.config/joplin-headless config sync.target 9`, then
   `sync.9.path`, `sync.9.username`, `sync.9.password`. Then run
   `joplin --profile … sync`. Without a keychain the password is stored in
   the profile, so keep the directory at mode 700.
3. `joplin --profile … config api.port {joplin_api_port}`.
4. Write the units above, then `systemctl --user daemon-reload && systemctl --user
   enable --now daylight-joplin daylight-joplin-forward daylight-joplin-sync.timer`.
5. Write `data_api_url` and `data_api_token` into the auth file (see below)
   and restart or redeploy the backend. It reads the file at startup and logs
   `notes.config.loaded`.

## Rotating the Data API token

The token is `api.token` in `~/.config/joplin-headless/settings.json`.

1. `systemctl --user stop daylight-joplin`
2. Set a new random value (any long hex string):
   `joplin --profile ~/.config/joplin-headless config api.token "$(openssl rand -hex 64)"`
3. `systemctl --user start daylight-joplin`
4. Write the new value into `data_api_token` in
   `data/household/auth/joplin.yml`. The file is root-owned on the data volume,
   so write it through the container with a small Node read-modify-write.
   Replace only that line, check the result with `js-yaml`, then write a
   temporary file and rename it over the original. Never use `sed -i`, and
   keep the comments.
5. Restart or redeploy the backend.

## Rotating the Joplin Server password

Change the password on Joplin Server, update `sync.password` in the auth file
the same way, then set `sync.9.password` in the profile and run a sync.
