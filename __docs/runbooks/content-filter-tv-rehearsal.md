# Content filter: TV rehearsal before family viewing

Check that a certified film's filter really lands on the screen the family will watch it on, and that a grown-up
can flag a part's timing from a phone. Rules and payloads: `__docs/reference/core/content-filter.md` ("TV rehearsal
flags"), `__docs/reference/media/media-app.md` ("Filter rehearsal"). The readiness CLI never flags, seeks or sends a device
command; reading the review may start the film's check, as the Admin page does.

## 1. Before family viewing: readiness check

1. Play the film on the screen (`<screen>` is its device id from the device list). Paused on the film is fine; the screen must have the film loaded, not a menu.
2. Run, from a machine that can reach the app:

   ```bash
   node tools/cli/content-filter-rehearsal-check.cli.mjs --screen <screen> [--app <url>]
   ```

   Without `--app` it uses the app port from the system config. Exit 0 = no FAIL, 1 = a FAIL, 2 = usage.
3. Read the lines. Each is `PASS`, `FAIL` or `MANUAL`, then the check name, then a detail. A FAIL stops the run, so
   fix it and run again.

| Check | Passes when |
|-------|-------------|
| `session` | the screen has a live session with a current item |
| `filter-reported` | the screen reports filter state for the title it is playing |
| `filter-on` | the filter is on for this film |
| `review` | the film has a review with at least one acting part, a fresh parts list, and no refine queued or running |
| `copy` | the screen's copy matches the copy the review was made on (or says it cannot tell: transcode, or the copy was never recorded) |
| `flag-roundtrip` | always `MANUAL`: do section 2 |

## 2. The flag round-trip (manual)

1. On the phone, sign in as a grown-up (Admin sign-in).
2. Open `/media?view=peek&deviceId=<screen>`. The Filter rehearsal panel shows the filtered parts.
3. Jump to a part (the screen seeks 4 s before it), then press **Flag timing**.
4. Open Admin, then the film. The part reads "Flagged on TV (<screen name>)" and sorts first. The legend line says
   "Flagged on TV: a grown-up flagged its timing during a TV rehearsal". **Approve** shows "1 part flagged on TV".
   If the film had a parent approval, it is now withdrawn.
5. Back on the phone press **Undo**. Admin shows the part's prior verdict again, and the parent approval is back
   if the film was approved before the flag, no other TV flag is open and the machine certification is unchanged.
   Otherwise the approval stays withdrawn: approve the film again.
6. Leave no flag behind: the review's `tvFlags` should read 0.

If the flag's second write fails, the approval is withdrawn with no mark: re-approve the film.

## 3. What each FAIL means

| FAIL sentence | Fix |
|---------------|-----|
| `app unreachable at <base>` | the app is down or `--app` is wrong; check the URL and that the app is up |
| `<screen> is offline` | the screen is not connected; power it on or reload it, then rerun |
| `<screen> has no live session (nothing playing?)` | start the film on the screen; check the device id |
| `screen does not report filter state — is it on the new bundle? reload it` | reload the screen (never while someone is using it), then rerun |
| `screen reports filter for <a> but is playing <b>` | the screen's report is stale; wait a few seconds or reload the screen, then rerun |
| `filter is off for this film (level <n>)` | turn the filter on for this screen/profile, or the film is not filtered at that level |
| `no filtered parts act on this film` | refine the film in Admin so parts exist and act, then approve |
| `no review for <ratingKey> (status <n>)` | the film has no review: run Make filter, refine, then approve |
| `screen plays copy <a> but the review was made on <b>` | the screen has another copy of the film; play the copy the review was made on, or refine against this copy |
| `the parts list is being rebuilt — wait and run again` | the film's check is running (reading the review starts it); wait a minute and rerun |
| `a refine is <status> on this film — flags are blocked until it finishes` | wait for the refine in Admin to finish, then rerun |
