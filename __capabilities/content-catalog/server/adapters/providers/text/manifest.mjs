// __capabilities/content-catalog/server/adapters/providers/text/manifest.mjs

export default {
  provider: 'text',
  capability: 'text',
  displayName: 'Read Along Library (Scripture, Talks, Hymns, Poems)',
  mediaTypes: ['audio'],

  // Built from the readalong and singalong sources; no configuration of its own.
  implicit: true,

  adapter: () => import("./TextCollectionAdapter.mjs"),
};
