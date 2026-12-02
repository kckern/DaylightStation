// One item's row of play controls: the info view's row 1, shared with the
// Browse header so a container page and an info page offer the same controls
// with the same labels. Since 2026-12-01 (owner: "play(dst) UX consolidated")
// it is ONE Play control and More ⋯: the Play control is a split button whose
// main part plays where it says ("Play on Office Screen", "Play here",
// "Resume on … · 42:10") and whose ▾ opens the destination list
// (search/DestinationList.jsx) for this one play; the header's destination
// stays. "Play here" and "Play on…" are rows of that list, not buttons.
import React, { useState } from 'react';
import { Text, Button, Group, Menu, Switch } from '@mantine/core';
import { IconChevronDown, IconPlayerSkipBack, IconPlayerPlayFilled, IconPlayerTrackNext, IconRowInsertTop, IconPlaylistAdd, IconCast, IconRotate, IconDots, IconArrowsShuffle, IconPlaylist, IconPhoto, IconAdjustments, IconHeart, IconHeartFilled, IconEye, IconEyeOff } from '@tabler/icons-react';
import { ActionMenu } from '@/lib/ui/ActionMenu.jsx';
import { useContentDispatch } from "../search/useContentDispatch.js";
import { ItemDestinationPicker } from "../actions/ItemDestinationPicker.jsx";
import { useItemVerbs } from "../household/useItemVerbs.jsx";
import { useFavourites } from "../household/useHousehold.js";
import { itemMenuEntries, menuItemKind, MENU_LABELS, resumeLabel } from "../actions/itemMenuTable.js";
import { resumePlan } from "../household/householdModel.js";
import { useCollectionContinue } from "../household/collectionContinue.js";
import { usePlaybackQuality } from "../quality/PlaybackQualityProvider.jsx";
import { supportsQualityOverrides } from "../quality/PlaybackQualityButtons.jsx";
import { useStartingOn } from "../cast/useStartingOn.js";
import { usePressHoldOffer } from "../../../../../frontend/src/lib/ui/usePressHoldOffer.js";
import mediaLog from "../logging/mediaLog.js";
import { usePlayDestination } from "../habits/usePlayDestination.js";
import { usePlayingOn } from "../fleet/usePlayingOn.js";
import { usePhoneKeeps } from "../cast/usePhoneKeeps.jsx";
import { containerLaunch } from "../lib/mediaPlayContext.js";
import { DestinationMenu, currentRowId } from "../search/DestinationList.jsx";
import { useContainerShuffle } from "./containerShuffle.js";

// More ⋯ entries keep the test ids their buttons had before the owner's
// 2026-11-26 ruling moved them here.
const MORE_TEST_ID = {
  fromStart: 'detail-from-start', shuffle: 'detail-shuffle', playNext: 'detail-play-next', playFirst: 'detail-up-next', add: 'detail-add',
  addOn: 'detail-add-on', showBrieflyOn: 'detail-show-briefly', quality: 'detail-quality',
  favourite: 'detail-favourite', unfavourite: 'detail-favourite', watched: 'detail-watched', unwatched: 'detail-unwatched',
};
const MORE_ICON = {
  fromStart: IconPlayerSkipBack, shuffle: IconArrowsShuffle, playNext: IconPlayerTrackNext, playFirst: IconRowInsertTop, add: IconPlaylistAdd,
  addOn: IconPlaylist, showBrieflyOn: IconPhoto, quality: IconAdjustments,
  favourite: IconHeart, unfavourite: IconHeartFilled, watched: IconEye, unwatched: IconEyeOff,
};

// "720p" / "Custom" beside Quality… when this item has an override.
function qualitySummary(quality, item) {
  if (!quality || !supportsQualityOverrides(item)) return null;
  const overrides = quality.getOverrides(item.contentId ?? item.id);
  if (overrides.maxResolution) return `${overrides.maxResolution}p`;
  return Object.keys(overrides).length ? 'Custom' : null;
}

// The info view's More ⋯: every verb that is not row 1, grouped by the table's
// dividers. Esc closes it and leaves focus on More (ActionMenu), never the page.
function DetailMoreMenu({ contentId, entries, qualitySummary: summary, playNextHold, onPick, testIds }) {
  const menuIds = testIds.menu;
  const pick = (kind) => () => {
    mediaLog.detailMorePicked({ contentId, verb: kind });
    onPick(kind);
  };
  return (
    <ActionMenu
      withinPortal
      position="bottom-end"
      shadow="sm"
      onOpen={() => mediaLog.detailMoreOpened({ contentId, entries: entries.filter((e) => !e.divider).length })}
      dropdownProps={{ 'data-testid': testIds.moreMenu }}
      trigger={(
        <Button variant="default" data-testid={testIds.more} rightSection={<IconDots size={16} />}>
          {MENU_LABELS.more}
        </Button>
      )}
    >
      {entries.map((entry, index) => {
        if (entry.divider) return <Menu.Divider key={`divider-${index}`} />;
        const Icon = MORE_ICON[entry.kind];
        const leftSection = Icon ? <Icon size={16} /> : null;
        if (entry.kind === 'playNext') {
          return (
            <React.Fragment key="playNext">
              <Menu.Item data-testid={menuIds.playNext} leftSection={leftSection}
                closeMenuOnClick={!playNextHold.offered} {...playNextHold.bind}
                onClick={playNextHold.guardClick(pick('playNext'))}>
                {entry.label}
              </Menu.Item>
              {playNextHold.offered && (
                <Menu.Item data-testid="detail-play-next-front" leftSection={<IconRowInsertTop size={16} />}
                  onClick={() => { playNextHold.dismiss(); pick('playNextFront')(); }}>
                  {MENU_LABELS.playNextFront}
                </Menu.Item>
              )}
            </React.Fragment>
          );
        }
        return (
          <Menu.Item key={entry.kind}
            data-testid={menuIds[entry.kind] ?? (/^keepOn:/.test(entry.kind) ? 'detail-keep-on' : /^unkeepOn:/.test(entry.kind) ? 'detail-unkeep-on' : /^cancelKeepOn:/.test(entry.kind) ? 'detail-cancel-keep' : undefined)}
            leftSection={leftSection}
            rightSection={entry.kind === 'quality' && summary ? <Text size="xs" c="dimmed">{summary}</Text> : null}
            onClick={pick(entry.kind)}>
            {entry.label}
          </Menu.Item>
        );
      })}
    </ActionMenu>
  );
}


const DEFAULT_TEST_IDS = Object.freeze({
  row: 'detail-row-one', play: 'detail-play-now', choose: 'detail-play-choose', shuffleSwitch: 'detail-shuffle-switch',
  more: 'detail-more', moreMenu: 'detail-more-menu', menu: MORE_TEST_ID,
});

/**
 * Row 1 of the info view, shared with the Browse header: the amber Play
 * control ("▶ Play on <dest>", Start over on <screen> when the item is
 * already there) with its ▾ destination list, and More ⋯ from the one menu
 * table.
 *
 * `testIds` renames the controls for another page (Browse keeps its
 * `browse-dispatch-*` ids); `stopPreview` runs before any verb that sends the
 * item anywhere; `entry`/`pendingResume` are the household entry for a leaf.
 */
export function ItemActionRow({
  item, contentId, collection = false, entry = null, pendingResume = false,
  playRef = null, stopPreview = () => {}, testIds = DEFAULT_TEST_IDS, surface = 'detail',
}) {
  const [oneShot, setOneShot] = useState(null);
  const [chooseOpen, setChooseOpen] = useState(false);
  const { dispatchLeafVerb, playContainerAsQueue, addContainerToQueue } = useContentDispatch();
  // A collection plays as a whole, replacing the queue (Browse's ▶ before
  // 2026-11-27 did the same); a leaf plays through the household verbs.
  // Where the tap was, for the play's context (media tech doc, "The item channel").
  const from = { entry: { point: surface === 'browse' ? 'browse' : 'details' } };
  const playWhole = (shuffle = false) => {
    if (!playContainerAsQueue) return dispatchLeafVerb(shuffle ? 'shuffle' : 'playNow', contentId, item, from);
    return shuffle ? playContainerAsQueue(contentId, item, { ...from, shuffle: true }) : playContainerAsQueue(contentId, item, from);
  };
  const { run, overlays } = useItemVerbs();
  const phoneKeeps = usePhoneKeeps();
  const { destinationFor, labelsFor } = usePlayDestination();
  const favourites = useFavourites();
  const quality = usePlaybackQuality();
  const { isStarting } = useStartingOn();
  const starting = isStarting(contentId);
  const { playingOnFor, startOver: startOverOn } = usePlayingOn();
  const on = playingOnFor(contentId);
  const playNextHold = usePressHoldOffer({ onOffered: () => mediaLog.playNextHoldOffered({ surface }) });
  const ids = { ...DEFAULT_TEST_IDS, ...testIds, menu: { ...MORE_TEST_ID, ...(testIds.menu ?? {}) } };
  const where = destinationFor(item);
  const elsewhere = where.targetIds.length > 0;
  const whereName = elsewhere ? labelsFor(item).short : null;
  const keep = phoneKeeps.forItem(item);
  const favourite = favourites.has(contentId);
  // PLAY names the resume point (owner-approved 2026-11-27): a leaf with a
  // saved spot reads "Resume on X · 42:10"; a show under way reads
  // "Continue S3E7 on X". From the start moves to More.
  const { continueFor } = useCollectionContinue();
  const cont = collection && !on ? continueFor(item) : null;
  const plan = !collection && !on ? resumePlan(entry) : { kind: 'start' };
  const resumeAt = plan.kind === 'continue' ? plan.spot.playhead : null;
  const resumable = !!cont || plan.kind !== 'start';
  const sentence = labelsFor(item).sentence;
  // A container page's Shuffle switch (remembered per container): when on,
  // the Play control's main part and its ▾ both play shuffled.
  const [shuffleOn, setShuffleOn] = useContainerShuffle(collection ? contentId : null);
  const shuffled = collection && shuffleOn && !on;
  const plainLabel = cont ? `${cont.label}${elsewhere ? ` on ${whereName}` : where.source === 'ask' ? ' on…' : ' here'}`
    : resumable ? resumeLabel(sentence, resumeAt) : sentence;
  const shuffleLabel = collection ? labelsFor(item, { verb: 'Shuffle' }).sentence : null;
  const playLabel = on ? `Start over on ${on.name}` : shuffled ? shuffleLabel : plainLabel;
  // The Shuffle switch flips the label; the other one is laid in the same
  // cell, unseen, so the control keeps the wider width and nothing beside it
  // moves (owner, 2026-12-01).
  const spareLabel = collection && !on ? (shuffled ? plainLabel : shuffleLabel) : null;
  // Play the next part; `targetIds` when one was picked from the list.
  const playContinue = (targetIds = null) => {
    const episode = { id: cont.contentId, title: cont.title, type: 'episode', itemType: 'leaf' };
    mediaLog.collectionContinued({ collectionId: contentId, contentId: cont.contentId, label: cont.label });
    // The next episode is started from inside its show's page.
    const inside = { ...from, launchedFrom: containerLaunch(contentId, item), ...(targetIds ? { targetIds } : {}) };
    if (dispatchLeafVerb('playNow', cont.contentId, episode, inside) === 'ask') setOneShot({ kind: 'playOn', item: episode, ...inside });
  };
  // ▶ asks where (nothing chosen, a film): the main part opens the list too.
  const asks = !on && where.source === 'ask';
  // One play on the screens picked from the ▾ list ([] = here).
  const playOn = (targetIds) => {
    stopPreview();
    if (shuffled) {
      if (playContainerAsQueue) playContainerAsQueue(contentId, item, { ...from, targetIds, shuffle: true });
      else dispatchLeafVerb('shuffle', contentId, item, { ...from, targetIds });
      return;
    }
    if (cont) { playContinue(targetIds); return; }
    if (collection) { playContainerAsQueue(contentId, item, { ...from, targetIds }); return; }
    run('playNow', item, { entry, entryPoint: from.entry, targetIds });
  };
  const title = item?.title ? String(item.title) : null;
  return (
    <>
      <Group className="detail-actions detail-row-one" gap="sm" data-testid={ids.row}>
        <Button.Group className="detail-play-split">
          <Button
            data-testid={ids.play}
            className="detail-play-primary"
            ref={playRef}
            onKeyDown={(e) => { if (e.key === 'Enter' && e.repeat) e.preventDefault(); }}
            leftSection={on ? <IconRotate size={18} /> : elsewhere ? <IconCast size={18} /> : <IconPlayerPlayFilled size={18} />}
            loading={(!collection && pendingResume) || starting}
            data-busy={starting || undefined}
            onClick={() => {
              stopPreview();
              if (asks) { setChooseOpen(true); return; }
              if (on) { startOverOn(on, contentId); return; }
              if (shuffled) { if (playWhole(true) === 'ask') setChooseOpen(true); return; }
              if (cont) { playContinue(); return; }
              const route = collection ? playWhole() : run('playNow', item, { entry, entryPoint: from.entry });
              if (route === 'ask') setChooseOpen(true);
            }}
          >
            <span className="detail-play-label">
              <span>{playLabel}</span>
              {spareLabel && spareLabel !== playLabel && (
                <span className="detail-play-label-spare" aria-hidden="true" data-testid={`${ids.play}-spare`}>{spareLabel}</span>
              )}
            </span>
          </Button>
          <DestinationMenu
            opened={chooseOpen}
            onOpenChange={setChooseOpen}
            item={item}
            checkedId={on ? null : currentRowId(where)}
            onPick={(targetIds) => playOn(targetIds)}
            onChooseSeveral={() => { stopPreview(); setOneShot({ kind: 'playOn', item, ...from }); }}
            heading={title ? `Play ${title} on` : 'Play on'}
            via="play-control"
            testId={`${ids.choose}-list`}
            target={(
              <Button
                data-testid={ids.choose}
                className="detail-play-primary detail-play-choose"
                aria-label={title ? `Choose where to play ${title}` : 'Choose where to play'}
                title="Choose where to play"
                aria-haspopup="menu"
                aria-expanded={chooseOpen}
                px={10}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowDown' || chooseOpen) return;
                  e.preventDefault();
                  setChooseOpen(true);
                }}
              >
                <IconChevronDown size={18} aria-hidden />
              </Button>
            )}
          />
        </Button.Group>
        {collection && (
          <Switch
            className="detail-shuffle-switch"
            data-testid={ids.shuffleSwitch}
            label="Shuffle"
            size="md"
            checked={shuffleOn}
            onChange={(event) => setShuffleOn(event.currentTarget.checked)}
          />
        )}
        <DetailMoreMenu
          contentId={contentId}
          testIds={ids}
          entries={itemMenuEntries({
            surface: 'detail',
            kind: menuItemKind({ collection }),
            where: { elsewhere, short: whereName },
            favourite,
            quality: !!quality && supportsQualityOverrides(item),
            keep: keep.entries,
            resumable,
          })}
          qualitySummary={qualitySummary(quality, item)}
          playNextHold={playNextHold}
          onPick={(kind) => {
            if (kind === 'quality') { quality.openForItem(item); return; }
            if (phoneKeeps.run(kind, item)) return;
            if (kind === 'favourite' || kind === 'unfavourite' || kind === 'watched' || kind === 'unwatched') { run(kind, item); return; }
            stopPreview();
            if (kind === 'addOn' || kind === 'showBrieflyOn') { setOneShot({ kind, item, ...from }); return; }
            if (kind === 'fromStart') {
              mediaLog.playFromStart({ contentId, surface });
              const route = collection ? playWhole() : dispatchLeafVerb('playNow', contentId, item, { ...from, startAt: 0 });
              if (route === 'ask') setOneShot({ kind: 'playOn', item, ...from });
              return;
            }
            if (kind === 'playNextFront') { mediaLog.playNextFrontChosen({ surface }); dispatchLeafVerb('playFirst', contentId, item, from); return; }
            if (collection && kind === 'shuffle') { if (playWhole(true) === 'ask') setOneShot({ kind: 'playOn', item, ...from }); return; }
            if (collection && kind === 'add' && addContainerToQueue) { addContainerToQueue(contentId, item, from); return; }
            if (dispatchLeafVerb(kind, contentId, item, from) === 'ask') setOneShot({ kind: 'playOn', item, ...from });
          }}
        />
      </Group>
      <ItemDestinationPicker action={oneShot} onClose={() => setOneShot(null)} />
      {overlays}
    </>
  );
}

export default ItemActionRow;
