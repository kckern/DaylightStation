// History (job 6): what the household played, on every screen, as sittings
// (GET /api/v1/media/household/history). One list grouped by day, one row per
// sitting: up to three small pictures, its name ("In the car", "Piano lesson ·
// <name>", "Family Home Evening", a show or film), and "<screen> · 8:28 to
// 9:08 · 7 songs" in the household's time. A row opens in place to its items,
// each with the usual ⋯ verbs. A row's ▶ replays what the sitting played
// (historyModel.sittingPlayTarget); an app's or a routine's sitting has none:
// that app or routine decides what plays next.
// Spec: __docs/reference/media/media-app.md, "History (job 6)".
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActionIcon, Title, UnstyledButton } from '@mantine/core';
import {
  IconBarbell, IconCalendarEvent, IconCar, IconChevronDown, IconListDetails, IconMovie, IconMusic,
  IconPiano, IconPlayerPlayFilled, IconSchool,
} from '@tabler/icons-react';
import { useApiResource } from "../../../../../frontend/src/lib/hooks/useApiResource.js";
import { getDeviceId } from "../../../../../frontend/src/lib/deviceIdentity.js";
import { useRetryDegradedResource } from "../household/useRetryDegradedResource.js";
import { DaylightMediaPath } from "../../../../../frontend/src/lib/api.mjs";
import Skeleton from '@/lib/ui/Skeleton.jsx';
import { useRetryRegion } from '@/lib/ui/useRetryRegion.js';
import { LoadErrorLine } from "../shared/LoadErrorLine.jsx";
import mediaLog from "../logging/mediaLog.js";
import { HOUSEHOLD_PATHS } from "../household/householdApi.js";
import { readableTitle, toItem } from "../household/householdModel.js";
import { useFavourites, useScreenNamer, householdResourceLogger } from "../household/useHousehold.js";
import { useItemVerbs } from "../household/useItemVerbs.jsx";
import { ItemMenu } from "../household/ItemMenu.jsx";
import {
  clockLabel, groupByDay, isPlayableSitting, sittingPlayTarget, sittingTimeLine, sittingTitle,
} from "./historyModel.js";
import "./History.scss";

const EMPTY_COPY = 'Things played on any screen will show up here.';
const PICTURES = 3;
const SKELETON_ROWS = 5;

const keyOf = (sitting) => sitting.id ?? `${sitting.deviceId}|${sitting.startedAt}`;

function kindIcon(sitting) {
  if (sitting.kind === 'app') {
    if (sitting.surface === 'piano') return IconPiano;
    if (sitting.surface === 'fitness') return IconBarbell;
    if (sitting.surface === 'school') return IconSchool;
    return IconListDetails;
  }
  if (sitting.kind === 'scheduled') return IconCalendarEvent;
  if (sitting.kind === 'occasion') return IconListDetails;
  if (sitting.kind === 'ambient') return sitting.surface === 'car' ? IconCar : IconMusic;
  return IconMovie;
}

function Pictures({ sitting }) {
  const pictures = sitting.items.filter((item) => item?.thumbnail).slice(0, PICTURES);
  if (!pictures.length) {
    const Icon = kindIcon(sitting);
    return (
      <span className="history-pictures" aria-hidden>
        <span className="history-picture history-picture--icon"><Icon size={22} /></span>
      </span>
    );
  }
  return (
    <span className="history-pictures" aria-hidden data-count={pictures.length}>
      {pictures.map((item) => (
        <img key={item.contentId} className="history-picture" src={item.thumbnail} alt="" loading="lazy" />
      ))}
    </span>
  );
}

/** The people a sitting named, as small photos; their names are already in the row's title. */
function Faces({ audience }) {
  const people = (Array.isArray(audience) ? audience : []).filter((p) => p && typeof p.id === 'string' && p.id);
  if (!people.length) return null;
  return (
    <span className="history-faces" data-testid="history-faces">
      {people.slice(0, 4).map((person) => (
        <img key={person.id} alt={person.name ?? ''} title={person.name ?? undefined}
          src={DaylightMediaPath(`/static/img/users/${person.id}`)}
          onError={(event) => {
            const img = event.currentTarget;
            if (img.dataset.fallback) return;
            img.dataset.fallback = '1';
            img.src = DaylightMediaPath('/static/img/users/user');
          }} />
      ))}
    </span>
  );
}

function SittingItems({ sitting, testId, favourites, run, tz }) {
  return (
    <ul className="history-items" data-testid={`${testId}-items`}>
      {sitting.items.map((row, position) => {
        const title = readableTitle(row);
        const item = toItem({ ...row, title, kind: 'item' });
        if (!item) return null;
        const itemTestId = `${testId}-item-${position}`;
        const meta = [row.grandparentTitle, clockLabel(row.startedAt, tz)].filter(Boolean).join(' · ');
        return (
          <li key={`${row.contentId}-${row.startedAt}`} className="history-item" data-testid={itemTestId} data-content-id={row.contentId}>
            <UnstyledButton className="history-item-main" aria-label={`Open ${title}`}
              data-testid={`${itemTestId}-open`}
              onClick={() => run('open', item, { via: 'history' })}>
              {row.thumbnail
                ? <img className="history-item-thumb" src={row.thumbnail} alt="" loading="lazy" />
                : <span className="history-item-thumb" aria-hidden />}
              <span className="history-text">
                <span className="history-name">{title}</span>
                {meta ? <span className="history-meta">{meta}</span> : null}
              </span>
            </UnstyledButton>
            <ItemMenu item={item} favourite={favourites.has(item.id)} testId={itemTestId}
              onVerb={(kind) => run(kind, item, { entryPoint: { point: 'history', position } })} />
          </li>
        );
      })}
    </ul>
  );
}

function playSitting(target, run, position) {
  const entryPoint = { point: 'history', position };
  if (target.mode === 'continue') return run('playNow', target.item, { entryPoint });
  return run('playItems', target.items[0], { items: target.items, entryPoint });
}

function SittingRow({ sitting, position, open, onToggle, nameFor, favourites, run, tz }) {
  const testId = `history-sitting-${position}`;
  const title = sittingTitle(sitting);
  const line = sittingTimeLine(sitting, nameFor, tz);
  const target = isPlayableSitting(sitting) ? sittingPlayTarget(sitting) : null;
  const targetTitle = target?.mode === 'continue' ? target.item.title : title;
  const itemsId = `${testId}-items`;
  return (
    <li className="history-sitting" data-testid={testId} data-kind={sitting.kind ?? 'unknown'} data-open={open ? 'true' : 'false'}>
      <div className="history-sitting-row">
        <UnstyledButton className="history-sitting-main" aria-expanded={open} aria-controls={itemsId}
          data-testid={`${testId}-toggle`} onClick={onToggle}>
          <Pictures sitting={sitting} />
          <span className="history-text">
            <span className="history-name" data-testid={`${testId}-label`}>{title}</span>
            {line ? <span className="history-meta" data-testid={`${testId}-line`}>{line}</span> : null}
          </span>
          <Faces audience={sitting.audience} />
          <IconChevronDown size={18} className="history-chevron" aria-hidden />
        </UnstyledButton>
        {target && (
          <ActionIcon variant="subtle" size="lg" radius="xl" className="history-play"
            aria-label={`Play ${targetTitle}`} data-testid={`${testId}-play`} data-play-mode={target.mode}
            onClick={() => playSitting(target, run, position)}>
            <IconPlayerPlayFilled size={16} aria-hidden />
          </ActionIcon>
        )}
      </div>
      {open && (
        <div id={itemsId}>
          <SittingItems sitting={sitting} testId={testId} favourites={favourites} run={run} tz={tz} />
        </div>
      )}
    </li>
  );
}

function HistorySkeleton() {
  return (
    <ul className="history-list" data-testid="history-loading" aria-busy="true" aria-label="Loading history">
      {Array.from({ length: SKELETON_ROWS }, (_, i) => (
        <li key={i} className="history-sitting history-sitting--skeleton">
          <Skeleton height={48} width={48} radius="sm" />
          <span className="history-text">
            <Skeleton height={14} width="40%" radius="sm" />
            <Skeleton height={12} width="65%" radius="sm" />
          </span>
        </li>
      ))}
    </ul>
  );
}

export function HistoryView() {
  const history = useApiResource(HOUSEHOLD_PATHS.history, {
    swr: true, label: 'media-history', logger: householdResourceLogger,
  });
  const { data, hasResult, loading, error, reload, revalidating } = history;
  // Cold catalog lookups can leave the first read without pictures: one more read.
  useRetryDegradedResource(history, getDeviceId());
  const busy = loading || revalidating;
  const { regionProps, retry } = useRetryRegion(reload, busy);
  const nameFor = useScreenNamer();
  const favourites = useFavourites();
  const { run, overlays } = useItemVerbs();
  const [openId, setOpenId] = useState(null);

  const sittings = useMemo(
    () => (Array.isArray(data?.sittings) ? data.sittings.filter((s) => s && typeof s === 'object' && Array.isArray(s.items)) : []),
    [data],
  );
  const invalid = hasResult && !Array.isArray(data?.sittings);
  const readError = error ?? (invalid && !busy ? new Error('The history response did not include a sittings list.') : null);
  // The household's zone: day headings and clock times are the household's, not this browser's.
  const tz = typeof data?.tz === 'string' && data.tz ? data.tz : undefined;
  const days = useMemo(() => groupByDay(sittings, { tz }), [sittings, tz]);

  useEffect(() => {
    if (!hasResult || invalid) return;
    mediaLog.historyShown({
      sittings: sittings.length,
      days: days.length,
      kinds: sittings.reduce((acc, s) => ({ ...acc, [s.kind ?? 'unknown']: (acc[s.kind ?? 'unknown'] ?? 0) + 1 }), {}),
      degraded: data?.degraded === true,
      tz: tz ?? null,
    });
  }, [data, hasResult, invalid]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = useCallback((sitting, position) => {
    setOpenId((current) => {
      const opening = current !== keyOf(sitting);
      if (opening) {
        mediaLog.historySittingOpened({ kind: sitting.kind ?? null, surface: sitting.surface ?? null, count: sitting.count ?? null, position });
      }
      return opening ? keyOf(sitting) : null;
    });
  }, []);

  let body;
  if (busy && !hasResult) body = <HistorySkeleton />;
  else if (readError && sittings.length === 0) {
    body = <LoadErrorLine kind="history" testId="history-error" onRetry={retry} />;
  } else if (hasResult && sittings.length === 0) {
    body = <p className="history-empty" data-testid="history-empty">{EMPTY_COPY}</p>;
  } else {
    let position = 0;
    body = (
      <>
        {readError ? <LoadErrorLine kind="history" testId="history-error" onRetry={retry} /> : null}
        {days.map((day) => (
          <section key={day.key} className="history-day" aria-labelledby={`history-day-${day.key}`} data-testid={`history-day-${day.key}`}>
            <Title order={2} className="history-day-title" id={`history-day-${day.key}`}>{day.label}</Title>
            <ul className="history-list">
              {day.sittings.map((sitting) => {
                const at = position++;
                return (
                  <SittingRow key={keyOf(sitting)} sitting={sitting} position={at} open={openId === keyOf(sitting)}
                    onToggle={() => toggle(sitting, at)} nameFor={nameFor} favourites={favourites} run={run} tz={tz} />
                );
              })}
            </ul>
          </section>
        ))}
      </>
    );
  }

  return (
    <div className="history-view" data-testid="history-view" {...regionProps}>
      <Title order={1} className="history-title">History</Title>
      {body}
      {overlays}
    </div>
  );
}

export default HistoryView;
