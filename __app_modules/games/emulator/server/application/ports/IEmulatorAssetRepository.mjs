/** Immutable/runtime assets needed by an emulator session. */
export class IEmulatorAssetRepository {
  getResourceDigest(_resource) { throw new Error('IEmulatorAssetRepository.getResourceDigest not implemented'); }
  getEngineResource(_assetId) {
    throw new Error('IEmulatorAssetRepository.getEngineResource not implemented');
  }

  getRomResource(_gameRef) {
    throw new Error('IEmulatorAssetRepository.getRomResource not implemented');
  }

  /** System-scoped: the console's wordmark, which exists with or without games. */
  getSystemLogoResource(_systemRef) {
    throw new Error('IEmulatorAssetRepository.getSystemLogoResource not implemented');
  }

  getArtResource(_artRef) {
    throw new Error('IEmulatorAssetRepository.getArtResource not implemented');
  }

  /** Optional: a runner's install file for handhelds ({ runner, file }), ENOENT when absent. */
  getHandheldFileResource(_fileRef) {
    throw new Error('IEmulatorAssetRepository.getHandheldFileResource not implemented');
  }

  /** Optional: a small handheld text file ({ runner, file, nested }) as UTF-8, or null when absent. */
  readHandheldText(_fileRef) {
    return null;
  }

  /** Optional: a handheld image ({ runner, file, nested }) as RGBA { width, height, data }, or null. */
  async readHandheldImage(_fileRef) {
    return null;
  }

  /** Optional: { bytes, sha256 } of a handheld install file, or null when absent. */
  async describeHandheldFile(_fileRef) {
    throw new Error('IEmulatorAssetRepository.describeHandheldFile not implemented');
  }
}

export function isEmulatorAssetRepository(candidate) {
  return candidate
    && typeof candidate.getEngineResource === 'function'
    && typeof candidate.getRomResource === 'function'
    && typeof candidate.getArtResource === 'function'
    && typeof candidate.getSystemLogoResource === 'function';
}

export default IEmulatorAssetRepository;
