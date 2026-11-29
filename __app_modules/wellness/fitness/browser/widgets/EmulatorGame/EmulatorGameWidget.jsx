import React, { useCallback } from 'react';
import { DaylightMediaPath } from "../../../../../../frontend/src/lib/api.mjs";
import { ArcadeShell } from "../../../../../games/emulator/browser/ui/ArcadeShell.jsx";
import GamePlayer from "../../../../../games/emulator/browser/player/GamePlayer.jsx";
import { useBluetoothScreenBluetooth } from "../../lib/remoteButtons/remoteButtonsContext.js";
import { useFitnessGameHost } from "./fitnessGameHost.js";

/**
 * EmulatorGameWidget — the "Video Games" arcade inside Fitness.
 *
 * The arcade grid (ArcadeShell) on top of the generic GamePlayer, which runs
 * the launch flow, saves, metering and the console. What Fitness adds (the
 * household fingerprint, roster names, the admin gate, the coin economy,
 * Bluetooth and remote buttons, household effects) is the host from
 * fitnessGameHost.js.
 */
// The Bluetooth screen's state + actions live in FitnessBluetoothContext (not
// fitnessContext). Only the components that render the screen read it, so a
// running search re-renders them and not this whole widget.
function ArcadeShellWithBluetooth(props) {
  const bluetooth = useBluetoothScreenBluetooth();
  return <ArcadeShell {...props} bluetooth={bluetooth} />;
}

const resolveMediaUrl = (p) => DaylightMediaPath(p);

export default function EmulatorGameWidget({ fitnessContext, deviceId = null, onClose, config, onMount, registerCloseGuard }) {
  const host = useFitnessGameHost({ fitnessContext, deviceId, config, onClose });

  const renderShell = useCallback(({ library, onSelectGame, inputEnabled, onExit }) => (
    <ArcadeShellWithBluetooth
      consoles={library.consoles}
      games={library.games}
      systems={library.systems}
      onSelectGame={onSelectGame}
      onExit={onExit}
      resolveMediaUrl={resolveMediaUrl}
      inputEnabled={inputEnabled}
      controllers={library.input?.controllers || []}
      keyboardMap={library.input?.keyboard || null}
    />
  ), []);

  return (
    <GamePlayer
      host={host}
      directLaunch={config?.directLaunch || null}
      onMount={onMount}
      registerCloseGuard={registerCloseGuard}
      renderShell={renderShell}
    />
  );
}
