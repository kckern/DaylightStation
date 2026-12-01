/**
 * ITextAnchorStore - Port for the household's text anchors (spec 4.4, plan P6).
 *
 * An anchor says "the reading of block N starts at positionMs in this recording",
 * pressed by someone in the house ("The reading is here"). Anchors are kept per
 * item and recording; `rev` is the text-only hash (textRev) they were made against.
 *
 * Synchronous: one small file per item and recording.
 */
export class ITextAnchorStore {
  /**
   * The saved anchors, or [] when none were saved. Throws for a damaged or
   * unreadable store entry (the caller logs it and treats it as []), and a
   * TypeError for an id or recording that is not a safe address.
   * @param {string} textId canonical text id (`readalong:scripture/...`, `talk:...`)
   * @param {string} recording recording slug (`rex`, `default`, ...)
   * @returns {{block:number, positionMs:number, rev:string}[]}
   */
  load(textId, recording) {
    throw new Error('ITextAnchorStore.load must be implemented');
  }

  /**
   * Replaces the anchors of one item and recording. Throws when it could not be written.
   * @param {string} textId
   * @param {string} recording
   * @param {{block:number, positionMs:number, rev:string}[]} anchors
   */
  save(textId, recording, anchors) {
    throw new Error('ITextAnchorStore.save must be implemented');
  }
}

export function isTextAnchorStore(obj) {
  return !!obj && typeof obj.load === 'function' && typeof obj.save === 'function';
}
