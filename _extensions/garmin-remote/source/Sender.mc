import Toybox.Communications;
import Toybox.Lang;
import Toybox.System;
import Toybox.Time;
import Toybox.WatchUi;

// One press = one POST /api/v1/device/<id>/input. 200 = the screen acked delivery.
module Sender {
    var status as String = "ready";
    var counter as Number = 0;
    var inFlight as Boolean = false;

    function send(action as String, direction as String or Null) as Void {
        if (inFlight) { return; }
        inFlight = true;
        counter += 1;
        status = "sending";
        var params = {
            "action" => action,
            "commandId" => "watch-" + Time.now().value() + "-" + counter,
            "origin" => { "kind" => "device", "id" => "garmin-fr245m", "name" => "Watch" }
        };
        if (direction != null) { params["direction"] = direction; }
        var opts = {
            :method => Communications.HTTP_REQUEST_METHOD_POST,
            :headers => { "Content-Type" => Communications.REQUEST_CONTENT_TYPE_JSON },
            :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
        };
        Communications.makeWebRequest(Config.HOST + "/api/v1/device/" + Config.DEVICE_ID + "/input", params, opts, new Lang.Method(Sender, :onReply));
    }

    function onReply(code as Number, data as Dictionary or String or Null) as Void {
        inFlight = false;
        if (code == 200) { status = "ok"; }
        else if (code == 409) { status = "screen off"; }
        else if (code == 502) { status = "no ack"; }
        else { status = "err " + code; }   // negative = Connect IQ error (e.g. -1001 means HTTPS required)
        WatchUi.requestUpdate();
    }
}
