package net.kckern.daylight.cap.widgets.shell;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.os.Bundle;
import android.util.Log;
import android.graphics.Bitmap;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.text.TextWatcher;
import android.text.Editable;
import android.widget.BaseAdapter;
import android.widget.EditText;
import android.widget.ListView;
import android.widget.TextView;

import net.kckern.daylight.shellkit.AdaptiveSheet;
import net.kckern.daylight.shellkit.Buttons;
import net.kckern.daylight.shellkit.DaylightTheme;
import net.kckern.daylight.shellkit.DrivingRadioSettings;
import net.kckern.daylight.shellkit.Space;
import net.kckern.daylight.shellkit.WindowClass;

/** The launcher supplies the widget ID. The playlist selection comes from private setup state. */
public class ButtonWidgetConfigActivity extends Activity {
    private static final String TAG = "Daylight-Widget";
    private int widgetId;

    @Override protected void attachBaseContext(android.content.Context base) {
        super.attachBaseContext(net.kckern.daylight.shellkit.DaylightTheme.wrap(base));
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);
        net.kckern.daylight.shellkit.UiTelemetry.install(this);
        setResult(RESULT_CANCELED);
        widgetId = state == null
                ? getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
                : state.getInt("widgetId");
        AppWidgetManager manager = AppWidgetManager.getInstance(this);
        if (!ButtonWidgetProvider.owns(this, manager, widgetId)) {
            Log.w(TAG, "the chooser was opened for a widget that is not a Daylight button");
            finish();
            return;
        }

        PlacementStore store = new PlacementStore(this);
        setTitle("Choose a playlist");
        // A widget that already has a playlist is reconfigured: the same chooser, and the pick replaces it.
        boolean reconfiguring = !ButtonWidgetProvider.chosen(this, widgetId).isEmpty();
        DaylightTheme t = DaylightTheme.of(this);
        int side = Space.px(this, WindowClass.of(this).marginDp());
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setFocusableInTouchMode(true);
        // The sheet's own heading (the dialog's title bar is off: it would sit outside the sheet's corners).
        TextView heading = t.text(this, "Choose a playlist", DaylightTheme.Type.HEADLINE, t.ink, true);
        if (android.os.Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true);
        heading.setPadding(side, Space.px(this, Space.XL), side, Space.px(this, Space.M));
        layout.addView(heading);
        // Every playlist, searchable. The ones already in use come first.
        layout.addView(PlaylistPicker.view(this, entry -> {
            DrivingRadioSettings settings = new DrivingRadioSettings(this);
            settings.remember(entry.id, entry.title, entry.art);
            PlaylistPicker.cacheCover(this, entry.id, entry.art);
            assign(store, manager, entry.id, reconfiguring);
        }), new LinearLayout.LayoutParams(-1, 0, 1));
        // A visible way out: Cancel leaves the widget as it was (no pick, nothing changed).
        TextView cancel = Buttons.text(this, "Cancel");
        cancel.setOnClickListener(v -> finish());
        LinearLayout actions = new LinearLayout(this);
        actions.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        actions.setPadding(side, Space.px(this, Space.XS), side - Space.px(this, Space.M), Space.px(this, Space.S));
        actions.addView(cancel);
        layout.addView(actions, new LinearLayout.LayoutParams(-1, -2));
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN
                | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        setContentView(layout);
        present();
        layout.requestFocus();
    }

    /**
     * The chooser in its window class's form (shell-kit AdaptiveSheet): a tall bottom sheet on a
     * phone, a centred dialog on a wide screen, on the page color.
     */
    private void present() {
        AdaptiveSheet.presentActivity(this, DaylightTheme.of(this).background, true);
    }

    private void assign(PlacementStore store, AppWidgetManager manager, String contentId, boolean replace) {
        if (!ButtonWidgetProvider.owns(this, manager, widgetId) || !store.assignStaged(contentId, widgetId, replace)) {
            showMessage("This playlist is no longer available. Add the widget again to refresh the list.");
            return;
        }
        try {
            manager.updateAppWidget(widgetId, ButtonWidgetProvider.render(this, widgetId));
        } catch (RuntimeException e) {
            Log.w(TAG, "could not draw the button: " + e.getClass().getSimpleName());
        }
        setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId));
        finish();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putInt("widgetId", widgetId);
    }

    private void showMessage(String text) {
        DaylightTheme t = DaylightTheme.of(this);
        TextView message = t.style(new TextView(this), DaylightTheme.Type.BODY, t.ink, false);
        int side = Space.px(this, WindowClass.of(this).marginDp());
        message.setPadding(side, Space.px(this, Space.XL), side, Space.px(this, Space.XL));
        message.setText(text);
        setContentView(message);
        present();
    }
}
