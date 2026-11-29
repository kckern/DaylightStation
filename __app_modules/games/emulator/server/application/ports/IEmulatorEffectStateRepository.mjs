/**
 * Which household effects are entered, kept across a backend restart.
 *
 * Shape: `{ [effectId]: { applied: 'enter', enteredAt: <epoch ms>, game: string|null } }`.
 * Only entered effects are kept: an absent id means exited.
 */
export class IEmulatorEffectStateRepository {
  read() { throw new Error('IEmulatorEffectStateRepository.read not implemented'); }
  write(_state) { throw new Error('IEmulatorEffectStateRepository.write not implemented'); }
}

export function isEmulatorEffectStateRepository(candidate) {
  return candidate && typeof candidate.read === 'function' && typeof candidate.write === 'function';
}

export default IEmulatorEffectStateRepository;
