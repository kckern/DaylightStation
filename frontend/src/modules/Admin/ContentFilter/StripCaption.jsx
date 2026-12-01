/**
 * The line above the timing strip: a left slot (the part's time range, Task 10) and, at the right,
 * where the timing save stands. It is the one place "Saving…" / "Timing not saved" is said
 * (the fix row used to repeat it). `saving`: 'saving' | 'refused' | null.
 */
export function StripCaption({ left = null, saving = null }) {
  return (
    <div className="cf-strip-caption">
      <span className="cf-strip-caption__left">{left}</span>
      {saving ? <span className="cf-strip-caption__saving" role="status">{saving === 'refused' ? 'Timing not saved' : 'Saving…'}</span> : null}
    </div>
  );
}

export default StripCaption;
