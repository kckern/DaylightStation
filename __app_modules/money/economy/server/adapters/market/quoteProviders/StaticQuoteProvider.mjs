/** A fixed `value:` from config: tests and household-defined pegs. */
import { IQuoteProvider } from '../../../application/ports/IQuoteProvider.mjs';

export class StaticQuoteProvider extends IQuoteProvider {
  get name() { return 'static'; }
  async quote(source) { return { value: source.value, open: true }; }
}

export default StaticQuoteProvider;
