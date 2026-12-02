/**
 * Application-owned persistence port for the content-filter cascade.
 * Implementations own storage roots, paths, and serialization formats.
 */
export class IContentFilterRepository {
  async getEdl(_ratingKey) {
    throw new Error('IContentFilterRepository.getEdl not implemented');
  }

  /**
   * An EDL `contentfilter map` set aside (edl/_rekeyed/<rk>.edl.yml) because its key is another
   * film in Plex, or null. Read only to keep a film that is not matched to Plex listed: the player
   * never sees it.
   */
  async getParkedEdl(_ratingKey) {
    return null;
  }

  /**
   * The shareable refined EDL of a film (its cues on its source's clock), or null.
   * @param {object} _edl the film's rough EDL (getEdl); null when its source has no refined EDL (refinedEdlNameOf)
   */
  async getRefinedEdl(_edl) {
    throw new Error('IContentFilterRepository.getRefinedEdl not implemented');
  }

  /** Write a refined EDL back (scenes, card drafts). */
  async saveRefinedEdl(_edl, _refined) {
    throw new Error('IContentFilterRepository.saveRefinedEdl not implemented');
  }

  /** The refine transcript for one media part: { segments: [{ s, e, text }] }, or null. */
  async getTranscript(_ratingKey, _part) {
    throw new Error('IContentFilterRepository.getTranscript not implemented');
  }

  async getProfile(_profileName) {
    throw new Error('IContentFilterRepository.getProfile not implemented');
  }

  /** The household word list (`bad-words.yml` document), or null. Fail-soft. */
  async getWordList() { return null; }

  /** The household's subtitle-pass knobs (`subtitle-pass.yml` document), or null. Fail-soft. */
  async getSubtitlePassConfig() { return null; }

  /** Write a household profile back (settings rewrites). */
  async saveProfile(_profileName, _profile) {
    throw new Error('IContentFilterRepository.saveProfile not implemented');
  }

  /** Write a film's base (VidAngel) EDL (a pipeline export). */
  async saveEdl(_ratingKey, _edl) { throw new Error('IContentFilterRepository.saveEdl not implemented'); }
  /** The refine review list (`review/<rk>.refine.yml`), or null. */
  async getRefineReview(_ratingKey) { throw new Error('IContentFilterRepository.getRefineReview not implemented'); }
  async saveRefineReview(_ratingKey, _review) { throw new Error('IContentFilterRepository.saveRefineReview not implemented'); }
  /** Every refine transcript file for a film, raw: { [part]: object }. */
  async listTranscriptFiles(_ratingKey) { throw new Error('IContentFilterRepository.listTranscriptFiles not implemented'); }
  async saveTranscriptFile(_ratingKey, _part, _words) { throw new Error('IContentFilterRepository.saveTranscriptFile not implemented'); }

  /** The Plex -> VidAngel match index: { map: { 'plex:<rk>': { title, vidangel: { id, slug, tagCount }, confidence } } }, or null. */
  async getMatchIndex() {
    throw new Error('IContentFilterRepository.getMatchIndex not implemented');
  }

  /** When the match index file was last written (ISO string), or null. */
  async getMatchIndexWrittenAt() { return null; }

  async getOverride(_ratingKey) {
    throw new Error('IContentFilterRepository.getOverride not implemented');
  }

  /** Rating keys of every rough EDL file (any source). Optional: a library without it lists indexed films only. */
  async listEdls() { return []; }

  /** Rating keys of every title with an override. */
  async listOverrides() {
    throw new Error('IContentFilterRepository.listOverrides not implemented');
  }

  /** Write a title's override (the household's rulings). */
  async saveOverride(_ratingKey, _override) {
    throw new Error('IContentFilterRepository.saveOverride not implemented');
  }

  /** Append one review verdict/undo to a film's append-only history. */
  async appendReviewHistory(_ratingKey, _entry) {
    throw new Error('IContentFilterRepository.appendReviewHistory not implemented');
  }

  /** The newest `limit` history entries for a film, oldest first. */
  async readReviewHistory(_ratingKey, _opts) {
    throw new Error('IContentFilterRepository.readReviewHistory not implemented');
  }
}

export default IContentFilterRepository;
