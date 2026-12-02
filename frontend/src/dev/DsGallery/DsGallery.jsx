// frontend/src/dev/DsGallery/DsGallery.jsx
//
// Every DS primitive in every state on one page — the standing visual
// verification surface. Dev-only route; lazy-loaded so it never rides in
// the main bundle.
import { useRef, useState } from 'react';
import { useHotkey } from '../../lib/hooks/useHotkey.js';
import { Checkbox, Chip, Group, Menu, Radio, Stack, TextInput } from '@mantine/core';
import { IconAdjustments, IconLayoutDashboard, IconListCheck } from '@tabler/icons-react';
import {
  AppThemeProvider, AppChrome, Sheet, DismissStackProvider,
  LoadingState, ErrorState, EmptyState, StateMessage, SectionCard, StatCard,
  DateStepper, Button, Select, UiIcon, ConfirmModal, FormDialog, ActionMenu,
  Toast, ToastRegion, Skeleton, TouchButton, SubmitButton, PlaybackFrame,
  TopMoreList, TopMoreMenu, BootSurface,
} from '../../lib/ui/index.js';
import { PlayerHeldCard } from '../../../../__capabilities/playback/browser/player/components/PlayerHeldCard.jsx';
import { heldRecoveryModel } from '../../../../__capabilities/playback/browser/player/lib/heldRecoveryModel.js';

const tabs = [
  { id: 'controls', label: 'Controls', icon: <IconAdjustments aria-hidden="true" /> },
  { id: 'choices', label: 'Choices', icon: <IconListCheck aria-hidden="true" /> },
  { id: 'admin', label: 'Admin', href: '/admin', icon: <IconLayoutDashboard aria-hidden="true" /> },
];

// `primitives` names the lib/ui exports the block shows; DsGallery.test.jsx
// reads it to prove every visual primitive has a gallery entry.
// `patterns` names shared components that live outside lib/ui (a capability's
// own component built from lib/ui parts); the test checks them separately.
function Demo({ primitives, patterns, children }) {
  return <div data-ds-demo={primitives} data-ds-pattern={patterns}>{children}</div>;
}

function OverlayExamples() {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [last, setLast] = useState('');

  function save(event) {
    event.preventDefault();
    setSaving(true);
    setTimeout(() => { setSaving(false); setFormOpen(false); setLast(`Saved ${name || 'nothing'}`); }, 600);
  }

  return (
    <Demo primitives="ConfirmModal FormDialog ActionMenu SubmitButton">
      <SectionCard title="Dialogs and menus">
        <Group gap="var(--ds-space-sm)">
          <Button variant="secondary" onClick={() => setConfirmOpen(true)}>Delete item</Button>
          <Button variant="secondary" onClick={() => setFormOpen(true)}>Rename item</Button>
          <ActionMenu position="bottom-start" trigger={<Button variant="secondary">More actions</Button>}>
            <Menu.Item onClick={() => setLast('Duplicated')}>Duplicate</Menu.Item>
            <Menu.Item onClick={() => setLast('Archived')}>Archive</Menu.Item>
          </ActionMenu>
        </Group>
        {last && <p role="status">{last}</p>}
        <ConfirmModal opened={confirmOpen} onClose={() => setConfirmOpen(false)}
          onConfirm={() => { setConfirmOpen(false); setLast('Deleted'); }}
          title="Delete item" message="This cannot be undone." impact="One item will be removed." />
        <FormDialog opened={formOpen} onClose={() => !saving && setFormOpen(false)} title="Rename item" closeOnEscape={!saving}>
          <form onSubmit={save}>
            <Stack>
              <TextInput label="Name" value={name} onChange={event => setName(event.currentTarget.value)} data-autofocus />
              <SubmitButton pending={saving}>Save</SubmitButton>
            </Stack>
          </form>
        </FormDialog>
      </SectionCard>
    </Demo>
  );
}

// Options an app reaches for when it replaces a Mantine modal or a hand-built button.
function ResidualExamples() {
  const [overToasts, setOverToasts] = useState(false);
  const [noReturn, setNoReturn] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogState, setDialogState] = useState('ref not read');
  const [hotkeyLast, setHotkeyLast] = useState('none yet');
  const dialogRef = useRef(null);
  useHotkey(null, event => { setHotkeyLast(event.key); }, {
    key: event => /^[a-d]$/i.test(event.key), target: 'window', capture: true, preventDefault: false,
    ignoreModal: false, ignoreComposing: false,
  });
  return (
    <Demo primitives="Button Sheet FormDialog">
      <SectionCard title="Shared-layer options">
        <Stack gap="var(--ds-space-sm)">
          <Group gap="var(--ds-space-sm)">
            <Button bare className="ds-gallery-bare" data-testid="gallery-bare" onClick={() => setHotkeyLast('bare click')}>Bare button</Button>
            <Button density="compact" variant="secondary" onClick={() => setOverToasts(true)}>Sheet above toasts</Button>
            <Button density="compact" variant="secondary" onClick={() => setNoReturn(true)}>Sheet without focus return</Button>
            <Button density="compact" variant="secondary" onClick={() => setDialogOpen(true)}>Dialog with ref</Button>
          </Group>
          <p>Hotkey (a to d, any phase, any target, also inside dialogs and IME composition): {hotkeyLast}</p>
        </Stack>
        <Sheet open={overToasts} onClose={() => setOverToasts(false)} title="Above toasts" layer="toast-above">
          <p>This sheet stacks over the toast region.</p>
        </Sheet>
        <Sheet open={noReturn} onClose={() => setNoReturn(false)} title="No focus return" returnFocus={false}>
          <p>Closing leaves focus where the caller puts it.</p>
        </Sheet>
        <FormDialog ref={dialogRef} opened={dialogOpen} onClose={() => setDialogOpen(false)} title="Dialog with ref"
          onEnterTransitionEnd={() => setDialogState(dialogRef.current ? 'ref reached the dialog' : 'ref empty')}>
          <p data-testid="gallery-dialog-ref">{dialogState}</p>
        </FormDialog>
      </SectionCard>
    </Demo>
  );
}

function FeedbackExamples() {
  const [toasts, setToasts] = useState([]);
  const [count, setCount] = useState(0);

  function addToast(tone) {
    const id = count + 1;
    setCount(id);
    setToasts(list => [...list, { id, tone }]);
  }

  return (
    <>
      <Demo primitives="Toast ToastRegion">
        <SectionCard title="Toasts">
          <Group gap="var(--ds-space-sm)">
            <Button variant="secondary" onClick={() => addToast('info')}>Info toast</Button>
            <Button variant="secondary" onClick={() => addToast('error')}>Error toast</Button>
          </Group>
          <ToastRegion>
            {toasts.map(({ id, tone }) => (
              <Toast key={id} tone={tone} message={tone === 'error' ? 'Could not save.' : 'Saved.'}>
                <Button density="compact" variant="secondary" onClick={() => setToasts(list => list.filter(t => t.id !== id))}>Dismiss</Button>
              </Toast>
            ))}
          </ToastRegion>
        </SectionCard>
      </Demo>
      <Demo primitives="Skeleton">
        <SectionCard title="Skeleton">
          <Stack gap="var(--ds-space-sm)">
            <Skeleton height={14} width="60%" />
            <Skeleton height={14} />
            <Skeleton height={40} width={40} circle />
          </Stack>
        </SectionCard>
      </Demo>
      <Demo primitives="StateMessage">
        <SectionCard title="State message">
          <StateMessage state="unavailable" title="Camera unavailable" detail="Check the connection and try again." />
        </SectionCard>
      </Demo>
    </>
  );
}

// The Player's held card on the surfaces it adapts to. Each sits in a 16:9
// box that is a size container, as the held overlay is, so its cqh sizing
// reads as it does on a screen.
const heldExamples = [
  { title: 'Remote (D-pad), recovery stopped', model: heldRecoveryModel({
    input: 'remote', state: 'exhausted', positionLabel: '29:03', videoHeight: 1080,
    canChangeQuality: true, next: { title: 'Chest 2' } }) },
  { title: 'Remote, waiting for the source', model: heldRecoveryModel({
    input: 'remote', state: 'source-wait', sourceNotice: 'Fixing this video… · 0:05', next: { title: 'Chest 2' } }) },
  { title: 'No input: the plan', model: heldRecoveryModel({
    input: 'none', state: 'exhausted', positionLabel: '29:03', autoAttempt: 0 }) },
  { title: 'Numpad: a sentence, no buttons', model: heldRecoveryModel({
    input: 'numpad', state: 'exhausted', positionLabel: '29:03' }) },
];

function HeldCardExamples() {
  const [last, setLast] = useState('');
  return (
    <Demo patterns="PlayerHeldCard">
      <SectionCard title="Player held card">
        <div style={{ display: 'grid', gap: 'var(--ds-space-md)' }}>
          {heldExamples.map(({ title, model }) => (
            <figure key={title} style={{ margin: 0 }}>
              <figcaption>{title}</figcaption>
              <div style={{
                containerType: 'size', aspectRatio: '16 / 9', width: '100%', maxWidth: 720,
                background: 'var(--ds-screen-background)', display: 'flex',
                alignItems: 'center', justifyContent: 'center',
              }}>
                <PlayerHeldCard model={{ ...model, focusable: false }} onAction={(action) => setLast(action.label)} />
              </div>
            </figure>
          ))}
          {last ? <p role="status">Pressed: {last}</p> : null}
        </div>
      </SectionCard>
    </Demo>
  );
}

function KioskExamples() {
  const [presses, setPresses] = useState(0);
  return (
    <>
      <Demo primitives="TouchButton">
        <SectionCard title="Touch button">
          <TouchButton onClick={() => setPresses(n => n + 1)}>Pressed {presses} times</TouchButton>
        </SectionCard>
      </Demo>
      <Demo primitives="BootSurface">
        <SectionCard title="Boot surface">
          <div style={{ position: 'relative', height: 160 }}>
            <BootSurface tone="app" fill="parent" status="Starting…" />
          </div>
        </SectionCard>
      </Demo>
      <HeldCardExamples />
      <Demo primitives="PlaybackFrame">
        <SectionCard title="Playback frame">
          <PlaybackFrame header={<strong>Now playing</strong>} controls={<Button density="compact" variant="secondary">Pause</Button>}>
            <p>Content area</p>
          </PlaybackFrame>
        </SectionCard>
      </Demo>
    </>
  );
}

const longListRooms = [
  { id: 'living', label: 'Living room', uses: 40 },
  { id: 'office', label: 'Office', uses: 25 },
  { id: 'garage', label: 'Garage', uses: 12 },
  { id: 'kitchen', label: 'Kitchen', uses: 6 },
  { id: 'porch', label: 'Porch', uses: 2 },
  { id: 'attic', label: 'Attic', uses: 1 },
];
const byUses = (a, b) => b.uses - a.uses;

function LongListExamples() {
  const [picked, setPicked] = useState('attic');
  return (
    <Demo primitives="TopMoreList TopMoreMenu">
      <SectionCard title="Long lists" actions={
        <ActionMenu position="bottom-end" trigger={<Button density="compact" variant="secondary">Send to</Button>}>
          <TopMoreMenu items={longListRooms} n={3} rank={byUses} testId="gallery-menu"
            renderItem={room => <Menu.Item key={room.id} onClick={() => setPicked(room.id)}>{room.label}</Menu.Item>} />
        </ActionMenu>
      }>
        <ul data-testid="gallery-long-list">
          <TopMoreList items={longListRooms} n={3} rank={byUses} keepIds={[picked]} moreAs="li" testId="gallery-list"
            renderItem={room => <li key={room.id}>{room.label}{room.id === picked ? ' (selected)' : ''}</li>} />
        </ul>
      </SectionCard>
    </Demo>
  );
}

function ChoiceExamples() {
  const [order, setOrder] = useState('recent');
  const [sources, setSources] = useState([]);
  const [savedOnly, setSavedOnly] = useState(false);

  function resetChoices() {
    setOrder('recent');
    setSources([]);
    setSavedOnly(false);
  }

  return (
    <SectionCard title="Collection filters" actions={
      <Menu position="bottom-end">
        <Menu.Target><Button density="compact" variant="secondary">Filter actions</Button></Menu.Target>
        <Menu.Dropdown><Menu.Item onClick={resetChoices}>Reset filters</Menu.Item></Menu.Dropdown>
      </Menu>
    }>
      <Stack>
        <Radio.Group label="Sort order" value={order} onChange={setOrder}>
          <Group><Radio value="recent" label="Recently added" /><Radio value="title" label="Title" /></Group>
        </Radio.Group>
        <fieldset>
          <legend>Sources</legend>
          <Chip.Group multiple value={sources} onChange={setSources}>
            <Group><Chip value="library">Library</Chip><Chip value="feed">Feed</Chip></Group>
          </Chip.Group>
        </fieldset>
        <Checkbox label="Saved items only" checked={savedOnly} onChange={event => setSavedOnly(event.currentTarget.checked)} />
      </Stack>
    </SectionCard>
  );
}

export default function DsGallery() {
  const [tab, setTab] = useState('controls');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [filterTouched, setFilterTouched] = useState(false);
  const [density, setDensity] = useState('compact');
  const [recovered, setRecovered] = useState(false);
  const [date, setDate] = useState('2026-09-01');

  return (
    <AppThemeProvider pack="health">
      <DismissStackProvider>
        <Demo primitives="AppThemeProvider AppChrome AppFrame DismissStackProvider">
        <AppChrome
          title="DS Gallery"
          tabs={tabs}
          activeTab={tab}
          onTabChange={setTab}
        >
          {tab === 'choices' ? <ChoiceExamples /> : (
            <div style={{ display: 'grid', gap: 'var(--ds-space-md)' }} data-testid="gallery-grid">
              <Demo primitives="SectionCard Button Select UiIcon Sheet"><SectionCard title="Controls">
                <Stack gap="var(--ds-space-sm)">
                  <TextInput label="Search term" description="Use at least two characters."
                    leftSection={<UiIcon name="search" />} value={filter}
                    onChange={event => setFilter(event.currentTarget.value)}
                    onBlur={() => setFilterTouched(true)}
                    error={filterTouched && filter.trim().length === 1 ? 'Enter another character.' : undefined} />
                  <label>Density <Select density="compact" value={density} onChange={event => setDensity(event.target.value)}>
                    <option value="compact">Compact</option>
                    <option value="touch">Comfortable</option>
                  </Select></label>
                  <Group gap="var(--ds-space-sm)">
                    <Button density={density} onClick={() => setSheetOpen(true)}>Open sheet</Button>
                    <Button density={density} busy>Saving</Button>
                  </Group>
                </Stack>
              </SectionCard></Demo>
              <Demo primitives="LoadingState ErrorState EmptyState"><SectionCard title="States">
                <LoadingState label="demo" />
                {recovered
                  ? <p role="status">Section loaded</p>
                  : <ErrorState error={new Error('Example failure')} onRetry={() => setRecovered(true)} />}
                <EmptyState title="Nothing logged" hint="Add your first item"
                  action={{ label: 'Add', onClick: () => setSheetOpen(true) }} />
              </SectionCard></Demo>
              <Demo primitives="StatCard"><SectionCard title="Stats">
                <div style={{ display: 'flex', gap: 'var(--ds-space-md)', flexWrap: 'wrap' }}>
                  <StatCard label="Remaining" value={1140} unit="kcal" emphasis />
                  <StatCard label="Protein" value={82} unit="g" trend="▲ on pace" />
                </div>
              </SectionCard></Demo>
              <Demo primitives="DateStepper"><SectionCard title="Date">
                <DateStepper date={date} onChange={setDate} max="2026-09-02" />
              </SectionCard></Demo>
              <OverlayExamples />
              <ResidualExamples />
              <FeedbackExamples />
              <KioskExamples />
              <LongListExamples />
            </div>
          )}
          <Sheet open={sheetOpen} onClose={() => setSheetOpen(false)} title="Example sheet">
            <p>Sheet body content.</p>
          </Sheet>
        </AppChrome>
        </Demo>
      </DismissStackProvider>
    </AppThemeProvider>
  );
}
