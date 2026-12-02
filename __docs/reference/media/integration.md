# Media Integrations

This document records the patterns external media services are integrated by.
An integration resolves a Daylight content ID into the normal media contracts;
it does not change the player or the remote-surface protocol. Services are
described by kind, not by name: the patterns below are what a new integration
of the same kind follows.

## Provider capability boundary

The application layer speaks in `LibraryMedia*` terms and knows no provider by
name. What it does encode is a policy: **the proxy relays only media we may
lawfully relay.** That is why `ILibraryMediaStreamGateway` assumes plaintext
byte ranges: a DRM-protected provider cannot satisfy it, and that is the
correct outcome rather than a gap to fill.

Three rules follow, and they apply to every provider:

1. **Protection is checked at fulfillment, never inferred from metadata.**
   A provider may serve some titles in the clear and others under DRM from the
   same catalogue and the same API, with nothing in the metadata to
   distinguish them. The adapter inspects the actual manifest and fails closed
   on any protection signal: a DASH `ContentProtection` element, an HLS
   `EXT-X-KEY` or `EXT-X-SESSION-KEY`, or `encryption` / `license` on a
   fulfillment spine.
2. **Refusal is the answer, not another route.** When a title is protected, the
   integration stops. It does not look for a different endpoint, a lower
   tier, or an unprotected copy of the same work.
3. **An absent lock is not a licence.** Where a provider's manifest happens to
   need no authentication, the adapter still authenticates and still records
   the view through the provider's own accounting path. Library services are
   free to the household because a library pays per circulation; consuming
   that without being counted is not a technicality.

A provider that cannot meet these is not thereby excluded from the app; it is
excluded from *the proxy*. Catalogue and deep-link integrations remain
available, and are the right home for DRM-protected services.

## Pattern: loaned audiobooks (a lending service)

A lending service lends the household's account a title for a fixed period.
Daylight plays only what the account already has on loan. Discovery, borrowing,
returns and holds stay in the service's own app: Daylight has no search,
catalogue browse, or borrow action for a lending service.

### Addressing

A loan is addressed by the card that holds it and the title, and each part of
the audiobook below it:

```text
<source>:loan/<card-id>/<title-id>
<source>:loan/<card-id>/<title-id>/part/<part-key>
```

The service's own loan link carries the same two ids, so a link maps to a
content ID without a lookup.

### Resolution and playback

The adapter verifies that the card/title pair is an active loan, obtains the
service's own open capability, and returns an ordinary Daylight
`PlayableItem`. Queue expansion returns the audiobook's parts in spine order,
with part title, duration, ordering, book title, author, narrator, loan expiry,
and a same-origin cover URL.

- The book and each part declare `metadata.libraryKind: books`, so the queue
  treats the loan as an ordered work: it keeps spine order (heard parts are not
  moved to the end) and playing the book resumes in the part you were in.
- Each part names its book (`metadata.parentId` `loan/<card-id>/<title-id>`),
  so Continue listening shows one row per book.
- Every surface (the media app, screens, speakers, the phone) plays it with the
  regular AudioPlayer or its native player. No service client, and no
  service-specific protocol, is exposed to them.

### Arriving by share

The household's way in is the service's own app: a title borrowed there is
shared to Daylight from the phone's share sheet. The share resolves the link to
the account's active loan of that title and plays it on the chosen screen or on
the phone, with nothing fetched. From then on it is an ordinary Daylight item:
it resumes, appears in Continue listening, and can be sent from the media app
to any surface it reaches.
The service's app does not need to stay open, in control, or paired with any
device. A link the service will not play here (not on loan, not an audiobook)
is saved to the Journal instead. See "Direct sources" in
`__docs/reference/core/share.md`.

### Browser fulfillment sidecar

Where a service fulfills a loan only through its web player, fulfillment runs
in the private `daylight-browser` Docker sidecar. The sidecar is a
provider-neutral Playwright service: it opens the service's own web player in a
fresh, ephemeral Chromium context and observes the short-lived audio
capabilities that the player itself requests.

The sidecar returns normalized metadata and the ordered capabilities only. It
does not return browser cookies, authorization headers, storage values, or
captured media bodies. The context is closed after fulfillment, and provider
URLs remain process-local leases in the backend. The sidecar has no public host
port and is reachable only over the private Docker network.

The backend proxies the authorized audio bytes through the normal media stream
endpoint, including HTTP range requests for seeking. It does not permanently
download, catalog, or retain the audiobook.

### Stream leases

A provider URL is never handed to a client. The backend issues an opaque,
process-local lease per part and serves the bytes behind it.

- A lease has an idle limit and an absolute limit, capped at the loan's own
  expiry; the store is bounded and evicts its oldest lease when full.
- Listing a book reuses a part's lease while it is the same borrow and has
  enough life left for a full listen; otherwise a new one is issued. Looking a
  lease up to reuse it does not keep it alive.
- A stream refreshes its part's provider capability before its first request
  and on a refusal, so a reused lease never serves a stale capability.
- Opening a loan is single-flight: concurrent callers share one open.

### Authentication and expiry

The account credential is a device identity token with a short life (about a
week), read from the configured account credential file.

- The backend keeps it current through the service's own renewal call (the
  same one its official client makes), which returns a fresh token for the
  **same device identity**. Renewal runs on a timer keyed off the token's own
  expiry, so it is independent of playback: an account unused for a week stays
  authenticated.
- Only the instance that owns scheduled work renews, because the credential
  file is shared and must have exactly one writer.
- Renewal requires a live credential and is guarded: a response carrying a
  different device identity, or an expiry that does not advance, is rejected
  and the stored token is left untouched.
- Nothing manufactures or reverse-engineers a login exchange; none is needed.

There are two independent expiry windows:

1. **Device identity.** Renewal keeps this current. If it does lapse (the host
   was off longer than the token's remaining life), recovery is the service's
   own device-pairing ceremony: a short code generated in the service's app,
   supplied once. New fulfillments fail until then.
2. **Signed media capability.** When the provider URL expires, the adapter may
   resolve the active loan again and refresh the lease. If the device identity
   has also expired, that recovery stops at authentication.

The adapter fails closed for a missing, malformed, expired, or unauthorized
credential. Tokens, cookies, signed URLs, and lease handles are never written
to logs or returned as API metadata.

### Boundary and compliance

A lending integration is limited to the account's active loans and the
service's official playback path. It honors the service's signed URLs and their
expiry, keeps buffering ephemeral, and exposes only what the official player
requests. It is not a general downloader, archive, DRM circumvention layer, or
account automation surface.

## Pattern: catalogue video with mixed protection

**Designed, not implemented.** The design is in the ops docs (`_wip/plans`,
2026-09-22 video adapter design).

A catalogue video service is addressed as:

```text
<source>:video/<video-id>
```

This is the case the capability boundary above was written for. Verified
against a live account of one such service: one title is served as plaintext
HLS with no `EXT-X-KEY` in any variant and MPEG-TS segments carrying no
encryption boxes, while another is DASH under two DRM systems. Nothing in the
title's metadata distinguishes them, so protection is knowable only by fetching
the manifest.

Consequences for the adapter:

- Fulfillment fetches the HLS manifest and refuses anything carrying a
  protection signal, or anything offered only as DASH.
- A view is recorded through the service's own play endpoint before
  fulfillment. Where the manifest endpoint requires no credential at all, the
  adapter authenticates and records the play regardless, per rule 3 above.
- Delivery is a playlist over many segments rather than discrete parts, so the
  proxy serves a rewritten playlist whose segment URLs point back at itself.
  Provider URLs stay process-local, as for loaned audiobooks.
- Where the account credential is a long-lived bearer token, none of the
  identity renewal above applies.

For the wire-level content-resolution contract, see
[`media-app-technical.md`](./media-app-technical.md#21-content-resolution).
For sidecar networking, configuration, and deployment, see the
[DaylightBrowser runbook](../../runbooks/daylight-browser.md).
