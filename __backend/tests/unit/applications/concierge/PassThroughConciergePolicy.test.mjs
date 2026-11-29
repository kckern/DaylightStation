// @vitest-environment node
import { describe, it } from 'vitest';
import assert from 'node:assert';
import { PassThroughConciergePolicy } from "../../../../../__app_modules/household/concierge/server/application/policy/PassThroughConciergePolicy.mjs";

describe('PassThroughConciergePolicy', () => {
  const p = new PassThroughConciergePolicy();
  it('evaluateRequest allows', () => {
    const d = p.evaluateRequest({}, {});
    assert.strictEqual(d.allow, true);
  });
  it('evaluateToolCall allows', () => {
    const d = p.evaluateToolCall({}, 'any', {});
    assert.strictEqual(d.allow, true);
  });
  it('shapeResponse returns input unchanged', () => {
    assert.strictEqual(p.shapeResponse({}, 'hi'), 'hi');
  });
});
