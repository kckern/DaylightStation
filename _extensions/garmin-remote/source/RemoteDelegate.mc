import Toybox.Attention;
import Toybox.Lang;
import Toybox.WatchUi;

class RemoteDelegate extends WatchUi.BehaviorDelegate {
    function initialize() { BehaviorDelegate.initialize(); }

    function buzz() as Void {
        if (Attention has :vibrate) { Attention.vibrate([new Attention.VibeProfile(50, 60)]); }
    }

    function onPreviousPage() as Boolean { buzz(); Sender.send("navigate", MODES[modeIndex][0]); WatchUi.requestUpdate(); return true; }
    function onNextPage() as Boolean { buzz(); Sender.send("navigate", MODES[modeIndex][1]); WatchUi.requestUpdate(); return true; }
    function onSelect() as Boolean { buzz(); Sender.send("select", null); WatchUi.requestUpdate(); return true; }
    function onMenu() as Boolean { modeIndex = (modeIndex + 1) % MODES.size(); WatchUi.requestUpdate(); return true; }
    // Back exits the app (system behaviour).
}
