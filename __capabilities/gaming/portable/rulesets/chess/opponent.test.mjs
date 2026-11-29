// @vitest-environment node
import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { INITIAL_FEN, applyMove, describePosition, legalMoves } from "./engine.mjs";
import { DIFFICULTIES, chooseMove, evaluatePosition, playOpponentMove } from "./opponent.mjs";

// These run the real search: a `steady` reply from the opening is ~3s of CPU on
// an idle machine, and the nightly gate runs this file beside a full sweep where
// a starved worker takes several times that. The ceiling is for the gate's
// load, not for the search getting slower.
const SEARCH_TIMEOUT_MS = 60_000;

describe('chess opponent', { timeout: SEARCH_TIMEOUT_MS }, () => {
  it('answers with a legal move', () => {
    const reply = chooseMove(INITIAL_FEN);
    const legal = legalMoves(INITIAL_FEN).map((move) => move.san);
    assert.ok(legal.includes(reply.san), `${reply.san} is not legal`);
  });

  it.each(Object.keys(DIFFICULTIES))('is deterministic for a position and seed (%s)', (difficulty) => {
    const first = chooseMove(INITIAL_FEN, { difficulty });
    const second = chooseMove(INITIAL_FEN, { difficulty });
    assert.equal(first.san, second.san, `${difficulty} must not drift`);
  });

  it('counts material from the asked side', () => {
    assert.equal(evaluatePosition(INITIAL_FEN, 'w'), 0, 'the opening is level');
    // White is a queen up.
    const fen = 'rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    assert.equal(evaluatePosition(fen, 'w'), 900);
    assert.equal(evaluatePosition(fen, 'b'), -900);
  });

  it('takes free material', () => {
    // Black queen on d4 is hanging to the pawn on e3.
    const fen = '4k3/8/8/8/3q4/4P3/8/4K3 w - - 0 1';
    assert.equal(chooseMove(fen, { difficulty: 'steady' }).san, 'exd4');
  });

  it('finds mate in one', () => {
    const fen = '6k1/5ppp/8/8/8/8/8/R3K2R w KQ - 0 1';
    const reply = chooseMove(fen, { difficulty: 'steady' });
    assert.equal(describePosition(applyMove(fen, reply.san).fen).outcome, 'checkmate');
  });

  it('returns null when the side to move has no reply', () => {
    const checkmated = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
    assert.equal(chooseMove(checkmated), null);
    assert.equal(playOpponentMove(checkmated).move, null);
  });

  it('advances the position through the convenience wrapper', () => {
    const result = playOpponentMove(INITIAL_FEN);
    assert.equal(result.error, null);
    assert.notEqual(result.fen, INITIAL_FEN);
    assert.equal(describePosition(result.fen).turn, 'b');
  });

  it('takes an explicit depth and blunder rate, for rungs between the presets', () => {
    // A ladder of weak rungs has to sit BETWEEN beginner/learner/steady, so the
    // settings cannot only come from the frozen preset table.
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/3PP3/5N2/PPP2PPP/RNBQKB1R b KQkq - 0 3';
    const greedy = chooseMove(fen, { depth: 1, blunder_rate: 0, seed: 1 });
    const always = chooseMove(fen, { depth: 1, blunder_rate: 1, seed: 1 });
    assert.ok(greedy && always);
    // Blundering every time must not mean playing the best move anyway.
    assert.notEqual(greedy.san, always.san);
  });

  it('honours blunder_rate 0 rather than falling back to the preset rate', () => {
    // `beginner` blunders 35% of the time; asking for 0 must silence it, which
    // a `||` default would not do.
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/3PP3/5N2/PPP2PPP/RNBQKB1R b KQkq - 0 3';
    const never = chooseMove(fen, { difficulty: 'beginner', blunder_rate: 0, seed: 1 });
    const best = chooseMove(fen, { difficulty: 'steady', depth: 1, blunder_rate: 0, seed: 1 });
    assert.equal(never.san, best.san);
  });

  it('still honours the named presets when no override is given', () => {
    const reply = chooseMove(INITIAL_FEN, { difficulty: 'steady' });
    assert.ok(legalMoves(INITIAL_FEN).map((move) => move.san).includes(reply.san));
  });
});
