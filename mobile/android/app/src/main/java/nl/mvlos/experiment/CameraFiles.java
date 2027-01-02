package nl.mvlos.experiment;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.provider.MediaStore;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.IOException;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.UUID;

/**
 * Where the phone's camera app puts a photo taken for the cloud desktop (CloudActivity). The app has
 * no camera permission: it asks the camera app for one photo and lends it one empty address to write
 * to. This provider serves nothing but cache/camera (res/xml/camera_paths.xml), is not exported, and
 * every address is granted for a single photo and taken back after it. In the cloud process, next to
 * the WebView that reads the file.
 */
public class CameraFiles extends FileProvider {
    private static final int GRANT = Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION;
    private static final long KEEP_MS = 60 * 60 * 1000;

    /** A photo being taken: the file, and its address for the camera app and then the page. */
    static final class Photo {
        final File file;
        final Uri uri;

        private Photo(File file, Uri uri) {
            this.file = file;
            this.uri = uri;
        }

        /** Asks the camera app for one full-size photo, written to this address only. */
        Intent intent() {
            Intent take = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uri).addFlags(GRANT);
            // The grant follows the clip data, not the extra.
            take.setClipData(ClipData.newRawUri("", uri));
            return take;
        }

        /** The camera app is done: it can no longer reach the file. */
        void revoke(Context context) {
            context.revokeUriPermission(uri, GRANT);
        }

        void discard(Context context) {
            revoke(context);
            delete(file.getParentFile());
        }
    }

    private static File dir(Context context) {
        return new File(context.getCacheDir(), "camera");
    }

    static Photo create(Context context) throws IOException {
        // The page reads a photo when it is picked; older ones are leftovers.
        File[] old = dir(context).listFiles();
        if (old != null) for (File f : old) if (System.currentTimeMillis() - f.lastModified() > KEEP_MS) delete(f);
        // A folder each, so the name the page sees can be a plain one.
        File folder = new File(dir(context), UUID.randomUUID().toString());
        if (!folder.mkdirs()) throw new IOException("No room for a photo");
        File file = new File(folder, "Photo " + new SimpleDateFormat("yyyy-MM-dd HH.mm.ss", Locale.ROOT).format(new Date()) + ".jpg");
        return new Photo(file, getUriForFile(context, context.getPackageName() + ".camera", file));
    }

    /** Deletes every photo: when the cloud desktop opens (again) or closes, and on sign-out. */
    static void clear(Context context) {
        delete(dir(context));
    }

    private static void delete(File f) {
        File[] children = f.listFiles();
        if (children != null) for (File c : children) delete(c);
        f.delete();
    }
}
