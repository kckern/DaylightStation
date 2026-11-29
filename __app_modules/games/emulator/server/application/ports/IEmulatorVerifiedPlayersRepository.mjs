/**
 * Players the house fingerprint reader verified, kept across a backend restart
 * so a deploy mid-game does not refuse the next save.
 *
 * Shape: `{ [userId]: { at: <epoch ms>, kind: 'scan' | 'play' } }`.
 */
export class IEmulatorVerifiedPlayersRepository {
  read() { throw new Error('IEmulatorVerifiedPlayersRepository.read not implemented'); }
  write(_state) { throw new Error('IEmulatorVerifiedPlayersRepository.write not implemented'); }
}

export default IEmulatorVerifiedPlayersRepository;
