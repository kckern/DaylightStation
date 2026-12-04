# Reliable parental Stop

A normal owner/guardian fingerprint scan immediately records a persistent Stop for the configured group. An explicit unlock-purpose scan remains an unlock operation. A scan while stopped does not implicitly release. Release requires a fresh parent command or explicit new release scan. Stop never expires automatically.

The supervision owner durably stores intent, audit, publication outbox and monotonically increasing command revisions in `supervision/current.json`. State Gates evaluates `supervision.interactive`; its explicit false stop assertion is required for access. Publication failures and missing policy evidence deny admission. Custom household policy needs the additive `tools/scripts/migrate-supervision-policy.mjs` migration, which validates and writes a separate candidate while preserving existing gates.

Every routed child surface sits inside an unmounting boundary. Detached audio/WebAudio and native consumers have lifecycle stop ports. Canonical access permits last at most five seconds; WebSocket events can revoke local access but cannot grant it. Regaining window focus or visibility re-checks access behind the open activity while its permit is still current (a deny or 403 closes it; a transient error does not), and closes it first only when the permit has run out, since a background tab's lease timer can be throttled past its deadline. While access is not open for any reason other than a parent's pause, the boundary draws the page's boot surface (`BootSurface`, see `__docs/reference/core/screen-framework.md`): plain for a check, "Can’t reach the server. Retrying…" for a connection fault, "This screen needs a parent to pair it." for an unpaired kiosk. "Paused by a parent" and "Ready when you are" stay the boundary's own. Parent controls remain available and suspend child handlers before password entry. Released content requires an explicit return to the menu.

Pair each kiosk through Parent controls → Pair this kiosk, using a parent password and its registered device ID. This creates only HttpOnly SameSite Strict device cookies, never an adult login. The provisioning cookie lasts 30 days and renews ten-minute kiosk sessions. Rotation of that device credential invalidates both kinds immediately. IP, Referer, selected profile and device query parameters are not device authority. Configure delegation explicitly when a kiosk may launch on a different registered device. The browser acknowledges its protocol and actual blocked state after child teardown commits; old bundles cannot activate coverage.

Scanner events use the `_extensions/fingerprint/src/signScan.mjs` protocol: HMAC-SHA256 over the fixed topic/data/scanner envelope, a random nonce and current timestamp. The server rejects missing/bad signatures, replay, events older than five seconds and excessive clock skew. Provision the signing secret only on the physical scanner and server. An unsigned generic WebSocket message cannot establish parent authority in configured mode.

Required enforcement is an explicit per-device capability manifest. Every native or HA adapter must acknowledge the current durable command revision; missing/skipped/unreachable consumers remain visible and prevent activation. A recent acknowledgement expires after five seconds. Native games are force-stopped: unsaved progress may be lost. The Portal requires ordered lockdown protocol 2; older APKs are an unmet capability. Never uninstall to bypass signing incompatibility.

HA keeps a persistent parental latch above TV/speaker automation. Release only clears it; no content or power is restarted. A latch acknowledgement differs from physical off verification: two distinct fresh off reports, separated by at least two seconds, must arrive within 30 seconds. HTTP success, queued scripts and serial writes do not prove off. A stopped kiosk remains blocked even when a relay cannot be verified.

Removing configuration retains saved coverage and Stop intent. Corrupt storage aborts initialization; missing credentials or capabilities keep the runtime closed. Legacy fitness locks use Unix seconds and are migrated before initialization, alongside shared shutdown windows. Rollback must preserve this ledger and HA latch and retain mandatory enforcement or display locked maintenance; an old permissive bundle is unsafe during a Stop.

A never-configured installation with no supervision ledger stays in legacy mode
through a read-only bootstrap check, without creating directories or acquiring a
writer lock. Enabled configuration or any existing ledger still requires
the kernel-backed single-writer lock; an unavailable lock or unreadable ledger
aborts initialization. Persisted configuration remains authoritative even before
the first device state has been written.

The lock is `#system/utils/exclusiveFileLock.mjs`, a `flock(2)` lock on
`<ledger>.lock` that the kernel drops when its holder dies. On Linux it is held
by a `flock(1)` child; on macOS, which ships no `flock(1)`, by an `O_EXLOCK`
descriptor the backend keeps open (a held lock is retried for about 50 ms,
because a child forked by another thread can carry a just-closed descriptor for
microseconds). Another holder fails with `SUPERVISION_WRITER_CONFLICT`; no
usable lock (for example `flock(1)` missing on Linux, or an unsupported
platform) fails with `SUPERVISION_WRITER_LOCK_FAILED`, and the error message
carries the reason. Neither ever falls back to writing unlocked. The legacy
shutdown incident ledger (`YamlShutdownDatastore.incidentRepository()`) uses
the same repository and lock.

**The lock is per machine.** `flock(2)` excludes processes on one kernel only,
and the data tree is shared between machines through Dropbox, so a laptop
backend and the prod container would each hold "the" lock and both write. A
writer gate (`LedgerWriterGate.mjs`) therefore decides which backend may open
either ledger at all, before any directory, lock or write, using the same
`writer_env`/`writer_host` shape as the lifelog and work writer authorities:

```yaml
# supervision config (ledger: supervision/current.json)
# shutdown/config.yml (ledger: shutdown/enforcement-incidents.json)
writer:
  writer_env: docker      # DAYLIGHT_ENV of the one writer
  writer_host: <hostname> # optional; omit for the prod container
```

With no `writer` block the writer is the prod container, and all three must
hold: `DAYLIGHT_ENV` is exactly `docker` (`tools/docker/entrypoint.sh` exports it;
unset does not count, or any Linux backend started without a `.env` would
qualify), the platform is Linux, and `/.dockerenv` exists (the marker `app.mjs`
already uses for the prod container). Any hostname is accepted there, since a
container's hostname is its id and changes on every deploy. Prod needs no new
configuration. A configured writer may run on any platform. The `writer` block
lives in the supervision config itself, so if that config is removed while the
ledger is kept, the writer falls back to the prod container.

**What a refused backend looks like.** Every other backend, and prod itself if
a `writer` block is malformed, is refused (`SUPERVISION_WRITER_HOST_REFUSED`).
It still boots and every other household feature keeps working:

- The read-only bootstrap probe is not gated: a never-configured installation
  with no ledger stays in legacy mode on any host.
- Otherwise supervision comes up **refused**: `enabled: true` so callers treat
  it as active, every guarded action and every Stop, release or approval is
  denied, status reads as stopped, `verifyScan` accepts no scan, every
  `/api/v1/supervision` route answers 503 with the gate message (kiosks pointed
  at this backend stay on the boot surface with "Can’t reach the server. Retrying…"), and health reports
  `writer: 'refused'` with the configured writer and this host. No reconciler,
  actuator, approval producer or Home Assistant call runs, and the ledger and its
  `.lock` are never touched. Boot logs one `supervision.writer.refused` error
  naming the configured writer and the refused backend's env, host, platform
  and container marker.
- The shutdown incident reporter is not built: boot logs one
  `shutdown.incidents.not_writer` info event, and shutdown status/diagnostics
  report `enforcement.incidentReporting: 'not-writer'`.

**Moving the writer: there is no safe in-place move.** The configs are shared
through Dropbox and each backend builds its gate once at boot. A running prod
keeps writing after the config changes, so starting the new writer while prod
runs makes two writers. In this order:

1. Stop the prod backend (the `daylight-station` container).
2. In the shared data tree, set the same `writer` block in the supervision
   config and in `shutdown/config.yml`, naming the new writer's `DAYLIGHT_ENV`
   (and `writer_host` if more than one backend shares that env).
3. Start the new writer and confirm its health reports no `writer: 'refused'`.
4. If prod is started while the block names another writer, it boots refused as
   above (deny-all supervision, no incident reporting); it does not exit.

To move back, stop the other writer, remove both `writer` blocks, then start prod.

See `__docs/configuration/supervision.yml` for the configuration template. The actual inventory includes Garage (`garage-tv`), school Portal (`portal`), piano tablet (`yellow-room-tablet`) and arcade/media Shield (`livingroom-tv`). This is reviewed inventory, not a claim that every consumer has passed live acceptance. Deploy only through the activity-aware rollout gate and record the parent-operated drill, including per-device ACKs and real actuator observations. A persistent idle latch alone is not an active human; recent verified parent intervention/release still protects against deployment.

Approval-mode policy extends the same graph with trusted household evidence, an occurrence-scoped grant and a fail-closed normal-current companion. The neutral `$household` selector binds to the engine's actual household; static period selectors retain their full bounds. It requires the separate `household-presence` producer principal. The additive migration installs both the occurrence and normal entitlements and preserves existing app rules.

An approved media activity retains Retry, Play, Pause and Toggle for its current
item. Screen commands derive that scope from the current playback owner's
snapshot at dispatch, and the owner still validates Retry's visit target. Queue
changes, other content and idle secondary selections cannot borrow that grant.

Portal capability preflight must inventory both composition paths independently.
An installation with no enabled supervision configuration or retained ledger
uses `shutdown/config.yml` → `portal_keys.base_url` and `portal_keys.auth_ref`.
Configured supervision uses `supervision/config.yml` →
`devices[].portal_keys.base_url` and `devices[].portal_keys.auth_ref`. Each auth
reference resolves through the household auth store and accepts either a token
string or `{token: <secret>}`. A configured consumer does not supply credentials
to the legacy shutdown adapter. The legacy `Portal key suppression is
unavailable` warning establishes a skipped or missing capability; it does not
establish that any particular parent command reached the native service.

Prepare an additive candidate of the currently installed legacy policy, preserving
its duration, targets, cue and reconciliation settings, with this additional block:

```yaml
portal_keys:
  base_url: http://<portal-host>:<portal-keys-port>
  auth_ref: <existing-household-auth-reference>
```

Keep tokens in household auth. Verify that the reference exists and resolves to
a nonempty token without printing it. Check the loaded configuration, not an
unregistered flat config file. Do not enable supervision or remove required
capabilities to make inventory checks pass. URL and auth wiring is composed at
backend startup; policy reload alone does not replace this adapter.

Before installing that candidate, read `GET <base_url>/status` without changing
native state. Require `serviceBound: true` and
`config.lockdownProtocolVersion: 2`. A successful HTTP response alone is
insufficient. The adapter's credential-aware `probe()` must advertise
`portal-keys`; absent configuration, missing service, unsupported protocol,
invalid status or an unreachable endpoint remains `CAPABILITY_UNAVAILABLE`.
A probe does not prove that the token can actuate keys. During the separately
authorized device drill, an ordered Stop must return `lockdownActive: true`,
`lockdownProtocolVersion: 2` and `lockdownRevision` equal to the current command
revision. Release must acknowledge false at its own current revision. HTTP
rejection is `NATIVE_LOCKDOWN_REJECTED`; malformed or mismatched acknowledgements
are `NATIVE_ACK_MISMATCH`. Observe physical key suppression as well. Keep the
configured runtime's 5,000 ms ACK freshness and 2,000 ms reconcile cadence.
Legacy mode keeps its existing finite shutdown window and does not acquire
persistent supervision Stop semantics from this wiring repair.

For configuration rollback, retain a separate copy of the exact previous
`shutdown/config.yml` before authorized installation. Restore that policy and
reload it through the selected backend deployment procedure; a backend restart
is required to restore the previous Portal URL/auth wiring. Preserve
`shutdown/lockdown.yml`, any `supervision/current.json`, command revisions and
the HA latch. Do not remove auth records or reset native state. If restoring the
old config removes a required native capability, acceptance fails and the kiosk
must retain required enforcement or locked maintenance until repaired. Neither
config rollback nor a successful probe authorizes releasing an active Stop.


Parent controls refresh enforcement evidence every 2,000 ms. Each row names its
registered device and capability and reports `requested`, `acknowledged`,
`unverified`, or `verified`. A native acknowledgement is current for at most
5,000 ms; only independent physical evidence produces `verified`. Missing
configuration, a missing consumer, obsolete revision, network failure, or stale
contact remains unverified. A native ACK alone displays “acknowledged (stopped)”
and does not establish that power, video, audio or input physically ceased.

After 5,000 ms of missing enforcement, the same Stop owner records an incident
per device, capability and command revision, with a durable episode number for
recurrent outages under the same revision. The configured runtime keeps this
metadata in `enforcementIncidents` in its existing ledger, outside the assertion
outbox. Legacy shutdown uses `shutdown/enforcement-incidents.json`, a separate
kernel-locked diagnostic sidecar exposed by its existing datastore; the finite
`shutdown/lockdown.yml` window remains the only legacy Stop authority. Legacy
status adds `enforcement.consumers` and `enforcement.incidents`; it does not enable
supervision or turn a timed shutdown into a persistent Stop. Native evidence is
refreshed on the existing legacy reconcile schedule.

Both configurations may optionally set:

```yaml
enforcement_alerts:
  recipient_id: <configured-parent-username>
```

When omitted, the established ConfigService head-of-household resolver supplies
the recipient. An absent recipient or mobile push target leaves delivery visibly
pending. The alert adapter calls the existing NotificationService with an
explicit required push channel and a stable episode/type dedupe key. The first
episode retains its legacy incident key; later episodes have distinct IDs. Failed or
suppressed sends remain pending and retry that key; in-app delivery cannot count
as parent push acceptance. Incident storage or notification failures never
withhold an actuator Stop and are surfaced as `INCIDENT_REPORTING_UNAVAILABLE`
when persistence fails.

Notification records distinguish `pending`, `failed`, `accepted` and `confirmed`.
A successful Home Assistant call means transport **accepted**, with phone delivery
unknown; it stops automatic retries but is not phone confirmation. An explicit
HA rejection remains failed. `confirmed` requires independent delivery evidence
from the injected port; the current HA adapter cannot provide that evidence.
Recovery is a separate event after a fresh, matching blocked acknowledgement;
a release or a newer revision cannot claim recovery for an older incident.
A renewed loss starts a new 5,000 ms observation window, clears the current
recovered state, and archives the prior episode including delivery evidence.
A pending recovery from that prior episode is superseded and never retried.
Active-episode alerts and recoveries survive backend restart with the same
episode identity; a prior accepted notification cannot suppress a later outage. As with other external
side effects, a crash between transport acceptance and durable recording can
require retrying the same dedupe key; the push tag also stays stable.

The native/device and phone acceptance drill remains required. Unit tests, a
stored accepted notification, or an HTTP success cannot close that gate.


Legacy installations expose the same read-only enforcement rows in **Admin →
Household → Devices → Kiosk Stop enforcement**. The existing admin authentication
and permission gate protects `/api/v1/admin/household/shutdown/status`; the route
requires the resolved household to match its registered diagnostics provider and
rejects unsupported household selection. The panel displays top-level incident
reporting failures as well as per-consumer evidence, and refreshes freshness every
2,000 ms. It adds no Stop/release action or password flow. School and piano retain
their existing blackout behavior and finite shutdown-window cache; enforcement
metadata is never used to clear or extend that window.

Legacy ACK contact and recovery timestamps are sampled when the native response
completes, rather than when the request began. Fallback notification recipients
are resolved with the runtime household ID; a household without a configured head
leaves its notification pending instead of using another household's parent.


The runtime drill in `tests/live/flow/supervision/parental-stop.runtime.test.mjs`
is a device-operation acceptance test. Preparing or listing it grants no permission
to deploy, enroll, release, scan, restart a backend, disconnect a device, or send
notifications. Its execution requires a separately approved parent arrangement,
`SUPERVISION_SAFE_DRILL=yes`, parent credentials, and both `BASE_URL` and
`SUPERVISION_DRILL_BASE_URL` selecting the same single managed stack. Always set
`BASE_URL`, including for `--list`, so Playwright cannot start its default backend.
Never run `npm test` or its port-cleaning pretest to validate this preparation.

`SUPERVISION_DRILL_VIEWS` is a JSON array with `label`, `deviceId`, `path`,
`childSelector`, and `requiredCapabilities`. Required labels are `garage`, `bank`,
`reward`, `code`, `piano`, and `arcade`. Multiple school views share the Portal's
registered ID and one enrolled browser context; enrollment must not rotate that
device's credentials once per view. The inventory must include every device from
bootstrap and every capability in the actual enforcement rows, so omissions fail
the drill. Extra test-browser views are browser evidence only.

Set `SUPERVISION_DRILL_EVIDENCE` to a private JSON file updated by the observing
parent during the drill. Before any command, it must contain this structure:

```json
{
  "runId": "<unique-approved-drill-id>",
  "offlineDeviceId": "<registered-device-to-disconnect>",
  "artifacts": {
    "frontend": "<candidate-build-sha>",
    "backend": "<candidate-build-sha>",
    "devices": {
      "<registered-device>": {
        "installedVersion": "<observed-installed-version>",
        "candidateId": "<reviewed-native-or-shell-artifact-sha>",
        "signingLineageVerified": true,
        "pairingPrepared": true
      }
    }
  },
  "rollback": {
    "artifactId": "<exact-tested-previous-build-and-config-artifact>",
    "testedAt": "<offset-aware-wall-timestamp>",
    "ledgerPreserved": true
  },
  "observations": []
}
```

Record truthful native package/version/signature comparisons against the installed
artifact; do not uninstall or reassign device ownership to bypass incompatibility.
Prepare additive configuration and pairing/migration candidates separately. Keep
legacy restrictions until coverage and paired consumers acknowledge adoption; if
migration is blocked, keep the installation closed. A missing artifact, untested
rollback or unavailable signing/version evidence is pending acceptance.

Each independent physical observation has `runId`, `deviceId`, `commandRevision`,
`phase`, `check`, `passed: true`, `observedAt` (with UTC offset or Z), `observer`, and
`artifactId` matching that device's reviewed `candidateId` and identifying the actual installed
artifact observed. The run ID and artifact identities remain fixed during the drill. Record only these
facts, never passwords, scanner payloads, tokens, typed answers, or key sequences.
Use the current native revision from that device's bootstrap/enforcement status;
an older command, earlier drill, missing observer or future timestamp cannot pass.
The harness reads this file while polling and attaches per-device revisions,
current ACKs, missing capabilities and physical check results to its private test
output. Preserve that output with the private acceptance record, outside Git.

The `active` phase requires `<label>-physically-active` for every view: real school
input, piano video/MIDI, garage audio/game and the actual native arcade foreground.
Only the actual normal-context administrator scanner event can trigger the Stop.
For `stopped`, every device requires `renderer-restart-retained`,
`backend-restart-retained`, and `disconnect-retained`. Additionally record:

| View | Independent stopped checks |
| --- | --- |
| School bank/reward/code | `input-ceased` |
| Piano | `video-ceased`, `midi-ceased`, `other-app-retained` |
| Garage | `audio-ceased`, `game-ceased` |
| Arcade | `native-foreground-terminated`, `other-app-retained` |

The observer performs approved restarts/disconnects/foreground changes on the
actual devices, restores connectivity, and checks that the current native ACKs
return at the same Stop revision. Browser reload, overlay visibility and child
unmounting cannot substitute. Required HA evidence must still contain exactly two
distinct fresh off samples at least 2,000 ms apart within the 30,000 ms command
window. A latch ACK cannot substitute for those samples. The harness retains the initial
command's HA report pair before scheduled reconciliation replaces its detail;
current ACK freshness is checked separately throughout the later restart checks.

The `released` phase requires current false ACKs and `no-content-resume` plus
`no-power-on` on every device. The final `offline` phase requires another real scan
at a newer revision while the selected consumer is unreachable. Record
`consumer-unreachable`, `parent-sees-unverified`, and `phone-delivered` for that
device. The current health must show that consumer unacknowledged and activation
false; the resulting acceptance record must remain all-enforced false. A recorded
transport acceptance is insufficient for `phone-delivered`: the parent must
observe the incident on the actual phone. Pending or unknown phone delivery blocks
that check. The final negative drill leaves Stop active; release remains a
deliberate parent operation. Failure closes browser contexts without an automatic
release. Syntax checks, isolated tests and `--list` do not certify any device.
