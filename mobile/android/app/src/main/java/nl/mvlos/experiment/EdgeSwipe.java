package nl.mvlos.experiment;

import android.graphics.Rect;
import android.view.View;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import java.util.Collections;

/**
 * A band of the left screen edge for the page instead of the system's back gesture, so a swipe in
 * from there reaches the WebView and the page opens its side drawer like a native app (or goes back
 * itself where it has none: src/os/useEdgeSwipe.ts). Android lets an app take at most 200dp of each
 * edge's height from gesture navigation (more is ignored), so it is one band of that height around
 * the middle of the screen; above and below it, and on the right edge, the back gesture works as
 * always. With 3-button navigation, or before Android 10, this changes nothing.
 * https://developer.android.com/develop/ui/views/touch-and-input/gestures/gesturenav#conflicting-gestures
 */
final class EdgeSwipe {
    /** Android's limit per edge (200dp), a little under so rounding never goes over it. */
    private static final int BAND_DP = 196;
    /** At least this wide, in case the gesture inset is not known yet. */
    private static final int MIN_WIDTH_DP = 32;

    private EdgeSwipe() {}

    /**
     * Keeps the band on `view` (the WebView), following its size. The gesture insets are read from
     * the window, not with an insets listener of its own: that would replace the WebView's, which
     * hands the safe areas to the page.
     */
    static void reserveLeftEdge(View view) {
        view.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> update(v));
        update(view);
    }

    private static void update(View v) {
        WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(v);
        int height = v.getHeight();
        if (height <= 0) return;
        float density = v.getResources().getDisplayMetrics().density;
        int gesture = 0;
        if (insets != null) {
            Insets g = insets.getInsets(WindowInsetsCompat.Type.systemGestures());
            gesture = g.left;
        }
        int width = Math.max(gesture, Math.round(MIN_WIDTH_DP * density));
        int band = Math.min(height, Math.round(BAND_DP * density));
        int top = (height - band) / 2;
        ViewCompat.setSystemGestureExclusionRects(v, Collections.singletonList(new Rect(0, top, width, top + band)));
    }
}
