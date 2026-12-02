/**
 * The shape version of the Admin review rows an audit stores (cli/contentfilter/reviewRows.mjs).
 * Bumped when a row gains a field the page needs; an audit stored with another version counts as
 * out of date, so opening the film rebuilds its list. 2: every EDL part is a row (`acts`) and each
 * row carries its `timing` (owner, 2026-11-21).
 */
export const REVIEW_ROWS_VERSION = 8; // 3: identical duplicate parts are one row; 4: rows carry `tracked`; 5: rows carry `core` (edges inside the pads); 6: rows carry `hand` (hand-added parts); 7: rows carry subtitle evidence and subtitles-* reasons; 8: a word Jev regroups keeps the list's group, its row carries `jevGroup` and the subtitles-differs reason
