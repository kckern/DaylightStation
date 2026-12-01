# Remote exec (a device's OS commands over SSH)

A device whose `os_control.provider` is `ssh` in `devices.yml` (the office screen, a Linux PC
whose sound session the app sets) gets its `os_control.commands` run through the
`RemoteExecAdapter` (`__capabilities/home-control/server/adapters/remote-exec/`). Without a
`remote_exec` app config the adapter is not built and the device reports
`capabilities.osControl: false`; `GET /api/v1/device/<id>/volume` then answers
"Device does not support volume control".

## Config

`data/system/config/remote_exec.yml` (served as app config `remote_exec`, read at startup):

| Key | Meaning |
|-----|---------|
| `host` | The host as the container reaches it (the Docker network's gateway) |
| `user` | The desktop user who owns the sound session |
| `port` | SSH port |
| `privateKey` | Absolute path in the container to the key (`data/system/ssh/<name>_ed25519`) |
| `knownHostsPath` | Absolute path in the container to `data/system/ssh/known_hosts` (shared with media source healing) |

## The command it sends, and the host side

The adapter runs `ssh … <user>@<host> "echo <base64 command> | base64 -d | bash"`. On the host
the key is restricted to one forced command:

```
restrict,from="172.16.0.0/12",command="$HOME/bin/daylight-office-audio.sh" ssh-ed25519 AAAA… daylight-office-audio
```

`daylight-office-audio.sh` accepts only that shape, decodes the command and runs it only when it
is one of the device's own commands: `amixer set Master <0-100>%`, `amixer set Master mute|unmute`,
`pactl set-default-sink <name>`, with `XDG_RUNTIME_DIR` set to the user's runtime dir so amixer
reaches the PipeWire/PulseAudio session. Anything else (a shell, another command, no command) is
refused with exit 2. `restrict` also turns off forwarding and a TTY. A device command added to
`devices.yml` must be added to the script too.

## Checking it

From the container: send `amixer set Master mute` and `… unmute` the way the adapter does (base64,
the key and known_hosts above) and see the mixer change; send `cat /etc/passwd` and see
`refused:`. After a restart, `GET /api/v1/device/<id>` shows `osControl: true`.

Before 2026-11-30 there was no `remote_exec` config, so the office screen's volume could not be
set from the app (found while testing a share on that screen).
