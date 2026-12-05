/**
 * Resolves media-policy evidence through the configured content registry:
 * whether an item exists and what it is (`lookupItem`), its ancestors' labels,
 * and playlist membership. The only place the media policy touches a source.
 */
export class RegistryMediaPolicyCatalog {
  constructor({ contentRegistry, primaryVoiceSource = null } = {}) {
    this.contentRegistry = contentRegistry;
    this.primaryVoiceSource = primaryVoiceSource;
    this.playlistItemIds = primaryVoiceSource
      ? async (playlistId) => {
          const source = this.contentRegistry?.get?.(this.primaryVoiceSource);
          return typeof source?.getPlaylistItemIds === 'function'
            ? source.getPlaylistItemIds(playlistId)
            : new Set();
        }
      : null;
  }

  ancestorLabels = async (item) => {
    const source = this.contentRegistry?.get?.(item?.source);
    return typeof source?.getAncestorLabels === 'function'
      ? source.getAncestorLabels(item)
      : [];
  };

  /**
   * The item a content ID names, in the shape the gate reads, or:
   *   null       the source answered and the item does not exist
   *   undefined  the source cannot be asked (unknown source, no metadata reader)
   * A source that throws propagates, so the caller can fail closed.
   *
   * @param {string} contentId  `<source>:<id>`, e.g. `plex:618177`
   */
  lookupItem = async (contentId) => {
    const m = /^([a-z0-9_-]+):(.+)$/i.exec(String(contentId ?? ''));
    if (!m) return undefined;
    const [, sourceId, localId] = m;
    const source = this.contentRegistry?.get?.(sourceId);
    if (typeof source?.getMetadata !== 'function') return undefined;
    const raw = await source.getMetadata(localId);
    const md = raw?.MediaContainer?.Metadata?.[0] ?? (raw?.ratingKey ? raw : null);
    if (!md) return null;
    return {
      source: sourceId,
      id: `${sourceId}:${md.ratingKey ?? localId}`,
      ratingKey: String(md.ratingKey ?? localId),
      parentRatingKey: md.parentRatingKey != null ? String(md.parentRatingKey) : null,
      grandparentRatingKey: md.grandparentRatingKey != null ? String(md.grandparentRatingKey) : null,
      librarySectionID: md.librarySectionID != null ? String(md.librarySectionID) : null,
      type: md.type ?? null,
      title: md.title ?? null,
      labels: (md.Label ?? []).map(l => l?.tag).filter(Boolean),
    };
  };
}
