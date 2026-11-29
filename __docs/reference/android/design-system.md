# Android design system

The native screens of the DaylightStation Android app (the phone, the game tablet) share one
set of tokens and components in `shell-kit`, aligned with Material 3 token for token. A
screen asks for its window class, takes margins, gutters and column counts from it, and
builds from the components below, so the same code lays out a phone in portrait and a
tablet in landscape.

## Why plain Views, and what Compose would change

The build is AGP 7.4.2, Gradle 7.5.1, compileSdk 33, minSdk 26, Java 11, and it is shared by
every device (piano, Portal, Shield, phone, game tablet). Compose Material 3 and Material
Components 1.13+ need AGP 8 and a newer compileSdk: a fleet-wide build upgrade, a separate
project. So the system is plain Views with no new dependencies (no Material Components, no
androidx UI libraries).

Each token and component is named after its M3 counterpart, so a later Compose migration is
one screen at a time: `WindowClass` becomes `WindowSizeClass`, `AdaptiveNav` becomes
`NavigationSuiteScaffold`, `AdaptiveGrid` becomes `LazyVerticalGrid(GridCells.Adaptive)`,
`Shelf` becomes `HorizontalMultiBrowseCarousel`, `ListItem` becomes `ListItem`,
`AdaptiveSheet` becomes `ModalBottomSheet` or `Dialog`, and the `Motion` curves become
spring specs.

## Window classes (`WindowClass`)

From `Configuration.screenWidthDp`:

| Class | Width (dp) | Example | Margin | Gutter | Navigation | Sheets |
|---|---|---|---|---|---|---|
| COMPACT | under 600 | a phone in portrait | 16 | 12 | bottom bar | bottom sheet, full width |
| MEDIUM | 600 to 839 | the game tablet in portrait (800) | 24 | 16 | rail | bottom sheet, at most 640 dp, centred |
| EXPANDED | 840 to 1199 | a tablet in portrait | 24 | 16 | rail | centred dialog, 560 dp |
| LARGE | 1200 to 1599 | the game tablet in landscape (1280) | 24 | 24 | rail | centred dialog |
| XLARGE | 1600 and up | a desktop-sized window | 24 | 24 | rail | centred dialog |

Other values:

- `contentDp(windowDp)`: the window less the rail (80 dp) and both margins, capped at
  `PAGE_MAX_DP` (1440). Past that the page is centred.
- `READABLE_MAX_DP` (720): the widest a paragraph, a banner or a list of downloads grows.
- `columnsFor(availableDp, minItemDp, max)`: how many equal columns of at least
  `minItemDp` fit, with the class's gutter, between 1 and `max`.

The class is read each time a screen is drawn. Rotating the device or resizing the window
redraws with the new class.

## Tokens

- **Space** (`Space`): the 4 dp grid. `XS` 4, `S` 8, `M` 12, `L` 16, `XL` 24, `XXL` 32.
  Every padding and gap is one of these.
- **Type** (`DaylightTheme.Type`): unchanged. NUMERAL 44, DISPLAY 28, HEADLINE 22, TITLE 18,
  BODY 16, LABEL 14, CAPTION 12 (sp). Roboto Condensed.
- **Shape** (`DaylightTheme.Radius`): unchanged. SMALL 10 dp (rows, boxes), MEDIUM 16 dp
  (cards, tiles), LARGE 28 dp (sheets, dialogs).
- **Color** (`DaylightTheme`, `ThemeColors`): the seven seeds and everything derived from
  them are unchanged. Two M3 roles were added: `surfaceContainer` (the navigation bar and
  rail, one step from the page toward the ink) and `surfaceContainerHigh` (two steps, for a
  raised surface).
- **Motion** (`Motion`): M3 easing. Arriving: emphasized decelerate over 400 ms (`enter()`).
  Leaving: emphasized accelerate over 200 ms (`exit()`). Moving within the screen (a tab's
  page sliding, a shelf settling): standard over 250 ms (`standard()`). State changes:
  150 ms. M3 Expressive's springs need androidx DynamicAnimation, which the build does not
  carry, so these curves stand in for them.

## Components

### `AdaptiveNav`: the top-level destinations

One list of destinations (icon, name, key), drawn as a bottom bar at COMPACT and a
navigation rail down the start edge from MEDIUM up. The selected destination is ink with a
soft indicator behind its icon; the others are muted. TalkBack reads "Play, tab 1 of 5,
selected". Each destination is tagged for UiTelemetry as `<prefix><name>` (the home uses
`home.nav.`, so `home.nav.play`). Use it for an app's top level only (3 to 5 places).

### `AdaptiveGrid`: items in equal columns

A ViewGroup that puts its items in as many equal columns as fit at a minimum item width,
with gutters, and stretches every item in a row to that row's height so boxes and tiles line
up. A child added with `addFullSpan` (a heading, a note) takes a whole row. Columns run right
to left under an RTL locale. The column count follows the grid's own measured width.

Use it for any set of peers: boxed choices, cover tiles, list items on a wide screen. The
home uses four kinds:

| Kind | Min width | Max columns | Phone | Game tablet (landscape) |
|---|---|---|---|---|
| Boxed choices (Services, Capture) | 180 dp | 4 | 2 | 4 |
| Flat list items (Browse library, Player rows, screens) | 320 dp | 3 | 1 | 3 |
| Game tiles | 180 dp | 6 | 2 | 5 |
| Playlist covers | 104 dp | 8 | 3 | 8 |

### `Shelf`: a row that swipes sideways

A title, an optional action at its end ("Show all 8"), and a horizontal row of same-width
items that settles with an item at the page margin after a swipe (the nearest when let go,
the next on a fling). `expand(true)` lays the same items out as an `AdaptiveGrid` under the
title, for a Show all that opens in place. Placed edge to edge (`edgeToEdge(margin)`), the
row scrolls to the screen's edge while its first item lines up with the page. Use it for a
handful of recent or suggested items that should not take the whole page (Continue
listening). A sideways flick that starts on a shelf scrolls the shelf, never the tabs.

### `ListItem`: one row of a list

M3's list item: an optional leading icon (24 dp) or cover, a headline, an optional supporting
line (two-line item) or two (three-line), an optional trailing glyph or view. Heights 56, 72
and 88 dp. Two looks:

- **Flat** (default): no fill, a ripple, 16 dp padding. A list of them is drawn 16 dp into
  the page margin so their words line up with the section headings while their ripple
  reaches the edge on a phone. For places to go.
- **Boxed** (`boxed()`): a filled rounded box. For short choices in a grid of boxes.

The whole item is one button to TalkBack; `describe()` sets what is read (default
"headline, supporting"). `below(view, …)` puts a view under the words (a download's progress
bar).

### `AdaptiveSheet`: a modal sheet or dialog

A bottom sheet with a grab bar at COMPACT (full width) and MEDIUM (at most 640 dp, centred),
closing on a swipe down, a tap outside or Back; a centred 560 dp dialog from EXPANDED up,
where a sheet pinned to the bottom of a wide screen puts its choices far from the eye.
`anchorAbove(control)` makes a compact card over a control instead. `dismiss()` is safe to
call at any time, also while it is already closing or closed. The home's `Sheet` (game sheet,
playlist sheet, placement help) is built on it, and so is shell-kit's `BottomSheet` (the item
sheet, Play on, speed): `BottomSheet` keeps its API (`show`, `dismiss`, `onDismiss`,
`anchorAbove`, `theme`, `body`) and adds only the register of a screen's open sheets
(`anyOpen`, `dismissAll`). `ItemSheet` draws its rows as flat `ListItem`s and, as a dialog,
sets its content 24 dp in.

A `passive()` item only shows something (a capture's state, a vehicle reading): it is not a
button and has no ripple, and its words are still read as one. An action on such a row is a
`trailingAction(view)`, which stays its own button to TalkBack (Capture status's Try again).

### `MaxWidthFrame`

A frame that never grows past a maximum width. For a page past `PAGE_MAX_DP` and for text
or banners past `READABLE_MAX_DP`.

`MaxWidthFrame.centred(context, column, maxDp)` makes a single-column page: the window
class's side margins become the column's own padding (so flat `ListItem`s can reach into
them), the column is no wider than `maxDp` between them, and it is centred. It fills a
ScrollView with `fillViewport`, so a weighted spacer still pushes a bottom button down.
Capture status and Freematics use it at 720 dp.

### `Buttons`

M3's buttons in the theme's roles: `filled(…)` for a screen's one primary action (accent
fill, Radius.SMALL, 52 dp), `text(…)` for a secondary action (ink words, 48 dp), `quiet(…)`
for what is not the point of the screen (muted words, 48 dp). Each reads as a button to
TalkBack. `Buttons.enable(view, on)` disables and draws the control at 38 %. The capture
screens' `CaptureUi.primary/textButton/link` are these.

### Activities shown as a sheet (`AdaptiveSheet.presentActivity`)

A screen that is its own floating activity (Theme.Daylight.Dialog: the recorder, the text
input, the photo review, the widget's playlist chooser) calls
`AdaptiveSheet.presentActivity(activity, fill, fullHeight)` after `setContentView`. Its
window takes the same three forms as `AdaptiveSheet`: a full-width bottom sheet at COMPACT,
a bottom sheet at most 640 dp wide at MEDIUM, a centred 560 dp dialog from EXPANDED up. The
content is filled and clipped to the form's corners, so an overlay the screen adds later
(the capture's "Saved" line) is clipped too. There is no grab bar and no drag: closing such
a screen means something (keep a draft, discard it), so its own close control and Back
decide. `fullHeight` is for a list to scroll (the playlist chooser): the window's height
less 32 dp. A screen that handles its own configuration changes calls it again from
`onConfigurationChanged`.

### Dialogs (`DaylightTheme.alert()`)

A confirmation that needs an answer (remove a download, discard a draft) is an
`AlertDialog` built with `new AlertDialog.Builder(context, DaylightTheme.alert())`.
The theme (`Theme.Daylight.Alert` in shell-kit `res/values*/daylight_theme_styles.xml`)
gives it the Material 3 dialog: a 28 dp rounded container on the surface colour, inset
24 dp from the window, and text buttons in sentence case (`Cancel`, `Remove`) in the
primary colour. A choice among actions, rather than a yes or no, is a sheet
(`AdaptiveSheet` / `BottomSheet`), which becomes a centred dialog on wide windows
anyway. A dialog built without `DaylightTheme.alert()` falls back to the platform look
with capitalised buttons: always pass the theme.

## The phone home on the system

`PhoneHomeActivity` (widgets shell) is built from these:

- **Navigation**: `AdaptiveNav`. A bottom bar on a phone; a rail on the game tablet in either
  orientation. With a rail the top bar shows the section's name alone (the rail shows its
  icon beside it).
- **Page**: side margins by class, the content capped at 1440 dp and centred.
- **Continue listening**: a `Shelf` of cover cards (148 dp on a phone, 176 dp wider), each
  with its progress bar, title and by-line. "Show all N" appears only when the cards do not
  all fit across, and lays every card out in place; "Show fewer" puts the row back. The
  one-time "Review older items" row sits under the title.
- **Your playlists**: an `AdaptiveGrid` of covers.
- **Browse library, Player, Drive playlists, Driving Radio, Capture status, the screens to
  remote-control, Freematics**: flat `ListItem`s in a list grid (one column on a phone, up to
  three on the tablet), so a row never stretches across a wide screen.
- **Services and Capture shortcuts**: boxed `ListItem`s in a grid.
- **Games**: per system, an `AdaptiveGrid` of tiles. Each tile's box art sits whole in a
  square frame (fitted, never cropped or stretched) with the ✓, › or + in its corner, the
  title and a short state under it; TalkBack reads the full state.
- **On this phone** (downloads), placement banners and paragraphs: no wider than 720 dp.
- **Sheets**: the home's `Sheet` on `AdaptiveSheet`.

## Which screens are on the system

On the system:

- **Phone home** (`PhoneHomeActivity`, widgets shell), as above.
- **Recorder** (`RecordActivity`, quick-input): `presentActivity` on the surface color,
  window-class margins, Space steps, a 48 dp close button.
- **Text input** (`TextInputActivity`): `presentActivity` on the page color; the sheet is as
  tall as its content, so Send sits under the field (over the keyboard on a phone).
- **Photo review** (`PhotoCaptureActivity`): `presentActivity`; one filled action for the
  step the photo is at, Retake as a text button and Discard as a quiet one under it; the
  preview on a rounded surface. Re-presented on rotation (it handles its own).
- **Meal camera** (`MealCameraActivity`): the viewfinder stays full-bleed; the close button,
  the title chip and the counter keep the window class's margins, the chrome is in the
  theme's type roles, and the camera-off message is no wider than 720 dp.
- **Capture status** (`CaptureStatusActivity`): `MaxWidthFrame.centred` at 720 dp; each
  capture is a passive `ListItem` (destination, then when and what became of it, the
  problem in the attention color) with its Try again, Replace or View as a trailing action.
- **The held-draft screen** (`CaptureScopeWait.hold`) and the waiting line
  (`CaptureUi.checking`): window-class margins on the screen's own fill.
- **Freematics** (`FreematicsActivity`): `MaxWidthFrame.centred` at 720 dp; the readings are
  passive `ListItem`s updated in place; Pair or Retry is a filled button, Forget a text button.
- **Widget playlist chooser** (`ButtonWidgetConfigActivity` with `PlaylistPicker.view`):
  `presentActivity` at full height with its own heading (the dialog's title bar is off); the
  cover grid takes its columns and gutter from the room it has (playlist covers: 104 dp, up
  to 8). The Drive tab's full-screen picker (`PlaylistPicker.show`) shares the grid and the
  margins.
- **Link starting card** (`LinkActivity`, notifications shell): window-class margins, no
  wider than 640 dp, centred; Cancel is a text button in the accent.
- **Sheets** (shell-kit `BottomSheet`, `ItemSheet`; the item sheet, Play on, the speed card,
  the Continue long-press): on `AdaptiveSheet`, so a bottom sheet on a phone, at most 640 dp
  wide at MEDIUM, a centred dialog from EXPANDED up. Callers did not change.
- **Browse** (`BrowseActivity`, media-service shell: search, the library, a level, a detail
  page): window-class margins; a list page grows to 1440 dp, a detail page reads as one
  720 dp column. Covered rows are two-line `ListItem`s (56 dp cover, 72 dp tall) in an
  `AdaptiveGrid` of list items (320 dp, up to three: one column on a phone, two on the
  tablet in portrait, three in landscape); search headings, Try again and the offline links
  span the grid. A page of numbered parts (an album's tracks, a book's parts) stays one
  column of 48 dp one-line items. Recent searches are `ListItem`s with the search icon. No
  `Shelf`: Browse is lookup, and a sideways row would hide results. The header, the play
  paths and the neighbours' prefetch are unchanged.
- **On this phone** (`DownloadsActivity`): `MaxWidthFrame.centred` at 720 dp; a kept item is a
  `ListItem` (56 dp cover, its state as the supporting line, the progress bar under the
  words) with its state icon and ⋮ as their own buttons; a kept group is a passive
  `ListItem` with its ⋮; "Not on this phone" entries are passive `ListItem`s with Keep (again)
  as a text button; Allow background use is a text button. The ⋮ choices are the item sheet.

- **Now playing** (`NowPlayingActivity`, media-service shell; `NowPlayingPanes`): prepared on
  the branch `feature/design-system-nowplaying`, and lands after the phone video, share and
  queue-preload work it was built on has merged (then rebased onto main). Up to MEDIUM one
  column, no wider than 720 dp and centred between the window class's margins; from EXPANDED
  up Material 3's supporting pane: the stage (cover, lyrics, queue) in the main pane and the
  deck beside it, a column wide (40 % of the content, 360 to 480 dp) with the class's gutter
  between, so the cover is as large as the window's height allows. With two panes the deck
  stays beside the open queue and the queue's strip is not shown (`QueueChrome.of(open,
  twoPane)`). Fullscreen video, the small window and the controls over a picture are
  `VideoLayout`'s and never two panes. The queue's rows, the chapter list (48 dp one-line
  items, the number leading) and the idle panel's rows (56 dp covers) are flat `ListItem`s
  laid into the page margin by their own padding; section headings are TalkBack headings.
  Clear and the video's Try again are text buttons, the crossfade choice is an `ItemSheet`
  (the sleep timer keeps its themed dialog: it drives the session). Paddings and gaps are
  `Space` steps; the "10" on the skip buttons is CAPTION. Every playback, session, share,
  detail-fetch and speed-sheet method is byte-identical to the branch it was built on.

Pending:

- `PlayActivity` draws nothing (it hands the item to Now playing).
- The share sheet's screen (`ShareActivity`): pending the same branch's share work.
- `GameLaunchActivity` (one-tap-actions) draws nothing of its own; `MainActivity` (shell) and
  `KioskActivity` (webview-host) are not native pages.

## Verifying a layout

On the game tablet (`gametab`) the real window classes are LARGE in landscape and MEDIUM in
portrait. COMPACT can be checked on the same tablet with an override, reset afterwards:

```bash
adb -s <serial> shell wm size 1080x1920
adb -s <serial> shell wm density 320      # 540 dp wide: COMPACT
# ... screenshots: adb -s <serial> exec-out screencap -p > shot.png
adb -s <serial> shell wm size reset
adb -s <serial> shell wm density reset
```

The tokens and layout maths are JVM-tested in `shell-kit` (`DesignSystemTest`): window
class breakpoints, margins and gutters, column counts, grid flow, shelf settling, sheet
forms, list item heights, surface containers.
