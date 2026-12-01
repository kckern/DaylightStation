import { useEffect, useRef, useState } from 'react';
import { Button, SegmentedControl, Select, Text, TextInput } from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';
import { DaylightAPI } from '../../../lib/api.mjs';
import { createAppLogger } from '../../../lib/ui/index.js';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';
import { TimingStrip, MIN_GAP, spanText } from './TimingStrip.jsx';
import { effectFamily } from './partVisuals.jsx';
import { plays } from './reviewScope.js';
import { PART_KINDS, WHAT_ORDER, categoriesFor, checkDraft, handlingFor, channelOf, overlapsOf, previewCue, provisionalRow, toPart, withWhat } from './handPart.js';
import { StripCaption } from './StripCaption.jsx';
import { MarkMode } from './MarkMode.jsx';
import { plainError, LOOP_LEAD_SEC, LOOP_TAIL_SEC } from './RowEditor.jsx';

/**
 * A part being added by hand, in the part card's place (ops:docs/superpowers/specs/2026-11-30-content-
 * filter-hand-added-parts-design.md): What is it, Category, Label, the timing strip (I / O, drag, wheel
 * zoom) and the handling, then Save (S) or Cancel (Esc). It plays in the preview as it will once saved
 * (previewStore drafts `$add`), and it is never saved on its own.
 * `ports.current`: markIn, markOut, openEffect, save (the page's keys reach the card through these).
 */
const logger = createAppLogger('admin').child('content-filter');
const API = 'api/v1/content-filter';
const Key = ({ k }) => <kbd className="cf-keybar__key">{k}</kbd>;
const r3 = (t) => Math.round(t * 1000) / 1000;

export function PartDraft({ ratingKey, draft, onChange, onSaved = () => {}, onCancel = () => {}, ports = null, by = null, neighbours = [], status = null }) {
  const [notice, setNotice] = useState(null);
  const [saving, setSaving] = useState(false);
  const [handlingOpen, setHandlingOpen] = useState(false);
  const handlingRef = useRef(null);
  const [activeEdge, setActiveEdge] = useState(0);
  const stripApi = useRef(null);
  const latest = useRef(draft);
  latest.current = draft;
  const set = (patch) => { setNotice(null); onChange({ ...latest.current, ...patch }); };
  const pass = (span) => previewStore.playSpan(span[0] - LOOP_LEAD_SEC, span[1] + LOOP_TAIL_SEC);

  // The draft plays in the preview as it will once saved; leaving the card forgets it.
  const cueKey = JSON.stringify(previewCue(draft));
  useEffect(() => { previewStore.setDrafts({ $add: [JSON.parse(cueKey)] }); }, [cueKey]);
  useEffect(() => () => previewStore.setDrafts(null), []);

  // I / O: an edge at the playhead (as for any part in hand), then one pass over the part.
  const mark = (edge) => {
    const t = previewStore.currentTime();
    if (t == null) { setNotice('Play the film first.'); return; }
    const v = r3(t);
    const [a, b] = latest.current.span;
    const span = edge === 0 ? [v, Math.max(b, r3(v + MIN_GAP))] : [Math.min(a, r3(v - MIN_GAP)), v];
    if (span[0] < 0) { setNotice('The playhead is at the start of the film.'); return; }
    setActiveEdge(edge);
    set({ span, touched: true });
    pass(span);
  };

  const save = async () => {
    const d = latest.current;
    const why = checkDraft(d);
    if (why) { setNotice(why); logger.info('content_filter.review.part_refused', { rk: ratingKey, reason: why }); return; }
    setSaving(true); setNotice(null);
    const body = { ...toPart(d), ...(by ? { by } : {}) };
    try {
      const res = await DaylightAPI(`${API}/${encodeURIComponent(ratingKey)}/parts`, body, 'POST');
      logger.info('content_filter.review.part_saved', { rk: ratingKey, partId: res?.part?.id ?? null, kind: body.kind, category: body.category, effect: body.effect, in: body.in, out: body.out });
      onSaved(provisionalRow(res?.part), res?.part ?? null);
    } catch (err) {
      const said = plainError(err);
      logger.warn('content_filter.review.part_save_failed', { rk: ratingKey, error: said });
      setNotice(said);
    } finally { setSaving(false); }
  };

  useEffect(() => {
    if (!ports) return undefined;
    ports.current = { markIn: () => mark(0), markOut: () => mark(1),
      nudge: (by) => { if (saving) return false; const ok = stripApi.current?.nudge(activeEdge, by) ?? false; if (ok) setNotice(null); return ok; }, activeEdge: () => activeEdge, openEffect: () => { handlingRef.current?.focus(); setHandlingOpen(true); }, save };
    return () => { ports.current = {}; };
  });

  const k = PART_KINDS[draft.what];
  const filtered = neighbours.filter((r) => !plays(r) && Number.isFinite(r.in) && Number.isFinite(r.out));
  // A part marked across a saved one (I / O, Task 10) says so: the first by name, the rest counted.
  // Only the same channel counts (audio with audio, picture with picture): a word inside a blur is normal.
  const crossed = overlapsOf(draft.span, filtered, channelOf(draft));
  const overlapText = crossed.length ? `Overlaps "${crossed[0].label}"${crossed.length > 1 ? ` + ${crossed.length - 1} more` : ''}` : null;
  const near = filtered
    .map((r) => ({ id: r.id, span: [r.in, r.out], saved: [r.in, r.out], editable: false, family: effectFamily(r), channel: channelOf(r), label: r.label, row: r }));
  return (
    <div className="cf-card-part cf-part-draft" aria-label="New part" data-family={effectFamily({ effect: draft.effect }) || 'plays'}
      onMouseDown={(e) => { if (e.target.closest?.('button, [role="slider"]')) e.preventDefault(); }}>
      <div className="cf-card-part__identity">
        <IconPlus size={16} aria-hidden="true" />
        <Text className="cf-card-part__title">{draft.label.trim() ? `New part: ${draft.label.trim()}` : 'New part'}</Text>
        <span className="cf-card-part__facts">{spanText(draft.span)}</span>
        {overlapText ? <span className="cf-part-draft__overlap" title={crossed.map((r) => r.label).join(', ')}>{overlapText}</span> : null}
      </div>
      <div className="cf-part-draft__fields">
        <SegmentedControl size="xs" aria-label="What is it" value={draft.what} disabled={saving}
          data={WHAT_ORDER.map((w) => ({ value: w, label: PART_KINDS[w].label }))}
          onChange={(w) => { const next = withWhat(latest.current, w); set(next); if (!latest.current.touched) pass(next.span); }} />
        <Select size="xs" label="Category" placeholder="Choose…" searchable data={categoriesFor(draft.what)} value={draft.category || null}
          disabled={saving} comboboxProps={{ withinPortal: false }} onChange={(v) => set({ category: v || '' })} />
        <TextInput size="xs" label="Label" placeholder={draft.what === 'word' ? 'The word' : 'A few words: what it is'} maxLength={80}
          value={draft.label} disabled={saving} onChange={(e) => set({ label: e.currentTarget.value })}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent?.isComposing) { e.preventDefault(); save(); } }} />
        <Select ref={handlingRef} size="xs" label={<span>Handling <Key k="E" /></span>} data={handlingFor(draft.what)} value={draft.effect} allowDeselect={false}
          dropdownOpened={handlingOpen} onDropdownOpen={() => setHandlingOpen(true)} onDropdownClose={() => setHandlingOpen(false)}
          disabled={saving} comboboxProps={{ withinPortal: false }} onChange={(v) => { if (v) set({ effect: v, effectChosen: true }); setHandlingOpen(false); }} />
      </div>
      <StripCaption left={<MarkMode alwaysEdges ratingKey={ratingKey} />} />
      <div className="cf-card-part__timing">
        <TimingStrip span={draft.span} saved={draft.span} channel={channelOf(draft)} minGap={MIN_GAP} disabled={saving} neighbours={near} activeEdge={activeEdge} onActiveEdge={setActiveEdge} apiRef={stripApi}
          row={{ id: 'hand-draft', label: draft.label.trim() || k.label }}
          onChange={(span) => set({ span, touched: true })} onNotice={setNotice}
          onDragging={(on) => { if (!on) pass(latest.current.span); }} />
      </div>
      <div className="cf-card-part__actions">
        <div className="cf-card-part__verdicts">
          <Button size="sm" className="cf-card-part__btn is-primary" loading={saving} onClick={save}><span className="cf-card__btn"><span className="cf-card__btn-label">Save</span> <Key k="S" /></span></Button>
          <Button size="sm" variant="outline" color="gray" className="cf-card-part__btn is-secondary" disabled={saving}
            onClick={() => onCancel()}>
            <span className="cf-card__btn"><span className="cf-card__btn-label">Cancel</span> <Key k="Esc" /></span></Button>
        </div>
      </div>
      <div className="cf-card-part__status">
        {status}
        {notice ? <Text size="sm" role="status">{notice}</Text>
          : <Text size="xs" c="dimmed">I / O set the edges at the playhead, ← → seek, Enter plays it filtered.</Text>}
      </div>
    </div>
  );
}

export default PartDraft;
