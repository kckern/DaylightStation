/**
 * Whether an EDL is a refined one: every cue on its source's clock, the household's sync mapping it
 * onto their copy. A refined EDL always carries `timebase.clock` (the source: vidangel, videoskip); a
 * rough EDL never does. ops:docs/superpowers/specs/2026-11-30-content-filter-source-neutral-refined-edl.md
 */
export function isRefinedEdl(edl) {
  return typeof edl?.timebase?.clock === 'string';
}

export default isRefinedEdl;
