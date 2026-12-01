import { CONNECT_FOUR_OPPONENTS } from "../../portable/game-opponents/connect-four.mjs";
import { CHECKERS_OPPONENTS } from "../../portable/game-opponents/checkers.mjs";
import { DEFAULT_ROSTER as CHESS_OPPONENTS } from "../../../../games/chess/portable/ladder.mjs";
import { createConnectFourEngine } from "../adapters/game-platform/ConnectFourEngineAdapter.mjs";
import { createCheckersEngine } from "../adapters/game-platform/CheckersEngineAdapter.mjs";
import { createChessEngine } from "../adapters/game-platform/ChessEngineAdapter.mjs";
import { createStockfishEngine } from "../../../../games/chess/server/engine.mjs";
import { DataServicePianoGameRepository } from "../adapters/game-platform/DataServicePianoGameRepository.mjs";
import { PianoGamesContainer } from "../application/game-platform/PianoGamesContainer.mjs";
import { createPianoGamesRouter } from "../api/pianoGames.mjs";
import { OpponentDialogueService } from "../application/game-platform/OpponentDialogueService.mjs";
import { checkersCommentary, checkersNotableFacts } from "../../../../../__capabilities/gaming/portable/rulesets/checkers/commentary.mjs";
import { connectFourCommentary, connectFourNotableFacts } from "../../../../../__capabilities/gaming/portable/rulesets/connect-four/commentary.mjs";
import { chessCommentary, chessNotableFacts } from "../../../../../__capabilities/gaming/portable/rulesets/chess/dialogueAdapter.mjs";
import { GameRivalryMemoryService } from "../application/game-platform/GameRivalryMemoryService.mjs";
import { NodePromiseDeadline } from '#adapters/scheduling/NodePromiseDeadline.mjs';
import { OpponentDialogueGenerator } from "../adapters/game-platform/OpponentDialogueGenerator.mjs";
import { scopedGateway } from '#apps/common/ports/IAIGateway.mjs';
import { createPianoRungLog } from "./rungLog.mjs";

export function createPianoGamesModule({
  dataService, configService, logger, nativeRouters = {},
  boardGameDayService = null, aiGateway = null, rungLog = null,
  // Late-bound economy hook: a game saved drops the Gem Board's kept board.
  onEvidenceChanged = null,
}) {
  // One rung log for the process: pass the same instance the chess runtime
  // got. Built here when omitted so checkers/connect-four promotions are dated
  // regardless.
  const pianoRungLog = rungLog ?? createPianoRungLog({ dataService, logger, onEvidenceChanged });
  const connectFourGateway = createConnectFourEngine({ logger: logger?.child?.({ module: 'connect-four-engine' }) });
  const checkersGateway = createCheckersEngine({ logger: logger?.child?.({ module: 'checkers-engine' }) });
  const chessLogger = logger?.child?.({ module: 'chess-engine' });
  const chessGateway = createChessEngine({ engine: createStockfishEngine({ logger: chessLogger }) });
  const repository = new DataServicePianoGameRepository({ dataService, configService, onEvidenceChanged });
  const games = {
      'connect-four': {
        opponentGateway: connectFourGateway,
        opponents: CONNECT_FOUR_OPPONENTS,
        promotion: { winsRequired: 3, seriesLength: 5 },
      },
      checkers: {
        opponentGateway: checkersGateway,
        opponents: CHECKERS_OPPONENTS,
        promotion: { winsRequired: 3, seriesLength: 5 },
      },
      chess: {
        opponentGateway: chessGateway,
        opponents: CHESS_OPPONENTS,
        // Chess rules/archives remain zero-based even though common chrome and
        // OpponentLadder always present positions one-based.
        positionFromLevel: (level) => (Number.isFinite(Number(level)) ? Number(level) + 1 : 1),
        levelFromPosition: (position) => Math.max(0, Number(position) - 1),
        promotion: {
          winsRequired: 5,
          seriesLength: 7,
          helpCeilings: { max_hints: 1, max_best_moves: 0, max_takebacks: 1, unrestricted_below_level: 0 },
        },
      },
  };
  const rivalries = new GameRivalryMemoryService({
    readMemory: (gameId, userId) => repository.readRivalry(gameId, userId),
    writeMemory: (gameId, userId, memory) => repository.writeRivalry(gameId, userId, memory),
    readLegacy: (userId) => repository.readLegacyChessRivalry(userId),
    notableFacts: {
      'connect-four': connectFourNotableFacts,
      checkers: checkersNotableFacts,
      chess: chessNotableFacts,
    },
    logger,
  });
  let container;
  const dialogue = new OpponentDialogueService({
    dialogueGenerator: aiGateway ? new OpponentDialogueGenerator({
      // The only AI consumer in piano-games: opponent table talk.
      aiGateway: scopedGateway(aiGateway, { feature: 'opponent-dialogue' }),
      deadline: new NodePromiseDeadline(),
    }) : null,
    logger,
    readConfig: (gameId, userId) => repository.readConfig(gameId, userId),
    adapters: { 'connect-four': connectFourCommentary, checkers: checkersCommentary, chess: chessCommentary },
    resolveOpponent: (gameId, userId, requestedLevel) => container.resolveOpponent(gameId, userId, requestedLevel),
    recallRivalry: (gameId, userId, opponentId) => rivalries.recall(gameId, userId, opponentId),
    readLadder: (gameId, userId) => container.ladder(gameId, userId),
  });
  container = new PianoGamesContainer({
    repository,
    boardGameDayService,
    logger,
    dialogue,
    rivalries,
    rungLog: pianoRungLog,
    // Constructed once above so dialogue and move authority share a ladder.
    games,
  });
  const router = createPianoGamesRouter({ pianoGames: container, logger, nativeRouters });
  return { container, router, rungLog: pianoRungLog, repository };
}

export default createPianoGamesModule;
