/**
 * The anchor store used when there is no household tree to keep anchors in (a
 * composition with no configService.getHouseholdPath). It has no anchors, so text
 * reads answer estimated timing with no warning, and it refuses every save, which
 * TextService logs once per post (`text.anchor.failed`) and answers as `failed`.
 *
 * Layer: ADAPTER (content-catalog adapters/persistence).
 */
import { ITextAnchorStore } from '../../application/ports/ITextAnchorStore.mjs';

export class NullTextAnchorStore extends ITextAnchorStore {
  load() {
    return [];
  }

  save() {
    throw new Error('text anchors cannot be saved: no household path is configured');
  }
}

export default NullTextAnchorStore;
