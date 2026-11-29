@file:JvmName("StartingCard")

package net.kckern.daylight.cap.notifications.shell

import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import net.kckern.daylight.shellkit.PayloadReady
import net.kckern.daylight.shellkit.WindowClass
import net.kckern.daylight.shellkit.compose.Daylight
import net.kckern.daylight.shellkit.compose.DaylightComposeTheme
import net.kckern.daylight.shellkit.compose.DaylightSpace
import net.kckern.daylight.shellkit.compose.DaylightTextButton
import net.kckern.daylight.shellkit.compose.margin

/**
 * LinkActivity's cold-start card, the first Compose screen (2026-11-28): what was tapped,
 * that it is kept, and Cancel. Drawn as the Views card was: along the bottom, the window
 * class's margins around it and 32 dp under it, no wider than a sheet (640 dp) and centred,
 * on the surface variant with the large radius and an 8 dp shadow; the words in BODY ink,
 * read out politely when they appear; Cancel a text button in the accent.
 */
fun show(activity: ComponentActivity, what: String, onCancel: Runnable) {
    activity.setContent {
        DaylightComposeTheme {
            StartingCardContent(PayloadReady.STARTING + " · " + what) { onCancel.run() }
        }
    }
}

@Composable
internal fun StartingCardContent(words: String, onCancel: () -> Unit) {
    val margin = Daylight.windowClass.margin
    val colors = Daylight.colors
    Box(
        Modifier
            .fillMaxSize()
            .padding(start = margin, top = margin, end = margin, bottom = DaylightSpace.XXL),
        contentAlignment = Alignment.BottomCenter,
    ) {
        Surface(
            modifier = Modifier.widthIn(max = WindowClass.SHEET_MAX_DP.dp).fillMaxWidth(),
            shape = MaterialTheme.shapes.extraLarge,
            color = colors.surfaceVariant,
            shadowElevation = DaylightSpace.S,
        ) {
            Row(
                Modifier
                    .heightIn(min = 64.dp)
                    .padding(start = DaylightSpace.L, top = DaylightSpace.S, end = DaylightSpace.XS, bottom = DaylightSpace.S),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    words,
                    style = Daylight.type.body,
                    color = colors.ink,
                    modifier = Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
                )
                DaylightTextButton("Cancel", onClick = onCancel, color = colors.primary)
            }
        }
    }
}
