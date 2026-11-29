import Toybox.Graphics;
import Toybox.Lang;
import Toybox.WatchUi;

// Menu button cycles the mode; Up/Down send that mode's pair; Enter = select.
var modeIndex as Number = 0;
const MODES = [["up", "down", "UP / DOWN"], ["left", "right", "LEFT / RIGHT"]];

class RemoteView extends WatchUi.View {
    function initialize() { View.initialize(); }
    function onUpdate(dc as Dc) as Void {
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_BLACK);
        dc.clear();
        var w = dc.getWidth();
        dc.drawText(w / 2, 40, Graphics.FONT_SMALL, "Living Room", Graphics.TEXT_JUSTIFY_CENTER);
        dc.drawText(w / 2, 85, Graphics.FONT_MEDIUM, MODES[modeIndex][2], Graphics.TEXT_JUSTIFY_CENTER);
        dc.drawText(w / 2, 125, Graphics.FONT_TINY, "Enter = OK   Menu = mode", Graphics.TEXT_JUSTIFY_CENTER);
        dc.drawText(w / 2, 165, Graphics.FONT_SMALL, Sender.status, Graphics.TEXT_JUSTIFY_CENTER);
    }
}
