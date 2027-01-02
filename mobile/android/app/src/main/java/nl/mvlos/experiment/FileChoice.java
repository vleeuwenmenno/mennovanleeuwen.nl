package nl.mvlos.experiment;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * What a page's file input opens in the cloud desktop (CloudActivity), from its `accept` and
 * `capture`, and which answers are passed on. Plain Java (no Android classes) so it runs in local
 * JUnit tests.
 */
final class FileChoice {
    enum Kind {
        /** `capture` with pictures: the phone's own camera app takes one photo. */
        CAMERA,
        /** Any picture and nothing else (`image/*`): the system's photo picker. */
        PHOTOS,
        /** Everything else: the system's document picker. */
        DOCUMENTS
    }

    private FileChoice() {}

    static Kind kind(boolean capture, String[] accept) {
        List<String> types = types(accept);
        if (types.isEmpty()) return Kind.DOCUMENTS;
        boolean any = true;
        boolean jpeg = false;
        for (String t : types) {
            if (!t.startsWith("image/")) return Kind.DOCUMENTS;
            any &= t.equals("image/*");
            jpeg |= t.equals("image/*") || t.equals("image/jpeg");
        }
        // The camera writes a JPEG, so an input that doesn't take one gets a picker.
        if (capture && jpeg) return Kind.CAMERA;
        // Named formats stay with the document picker, which can show only those.
        return any ? Kind.PHOTOS : Kind.DOCUMENTS;
    }

    /** The MIME types among the accepted types; file extensions (".zip") are left out, as the pickers don't take them. */
    static String[] mimes(String[] accept) {
        List<String> ok = new ArrayList<>();
        for (String t : types(accept)) if (t.matches("[a-z]+/[a-z0-9.+*-]+")) ok.add(t);
        return ok.toArray(new String[0]);
    }

    /** One per entry, lower case: some WebViews hand over the whole `accept` attribute as one string. */
    private static List<String> types(String[] accept) {
        List<String> out = new ArrayList<>();
        if (accept == null) return out;
        for (String entry : accept) {
            if (entry == null) continue;
            for (String t : entry.split(",")) {
                String type = t.trim().toLowerCase(Locale.ROOT);
                if (!type.isEmpty()) out.add(type);
            }
        }
        return out;
    }

    /**
     * Whether an address a picker returned is a document of another app. A picker is another app and
     * its answer is untrusted: a file:// path, or a content:// address of this app's own providers
     * (the camera's files included), would let it hand the page this app's private files.
     * `providerPackage` is the app that owns the address's provider, null if there is none.
     */
    static boolean fromAnotherApp(String scheme, String providerPackage, String ownPackage) {
        return "content".equals(scheme) && providerPackage != null && !providerPackage.equals(ownPackage);
    }
}
