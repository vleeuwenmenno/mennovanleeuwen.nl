package nl.mvlos.experiment;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import nl.mvlos.experiment.FileChoice.Kind;
import org.junit.Test;

/** What a page's file input opens, and which of a picker's answers reach the page. */
public class FileChoiceTest {
    private static Kind kind(boolean capture, String... accept) {
        return FileChoice.kind(capture, accept);
    }

    @Test
    public void captureOpensTheCamera() {
        assertEquals(Kind.CAMERA, kind(true, "image/*"));
        assertEquals(Kind.CAMERA, kind(true, "IMAGE/*"));
        assertEquals(Kind.CAMERA, kind(true, "image/png", "image/jpeg"));
        assertEquals(Kind.CAMERA, kind(true, " image/png, image/jpeg "));
    }

    @Test
    public void captureOfSomethingElseDoesNot() {
        assertEquals(Kind.DOCUMENTS, kind(true));
        assertEquals(Kind.DOCUMENTS, kind(true, ""));
        assertEquals(Kind.DOCUMENTS, kind(true, "video/*"));
        assertEquals(Kind.DOCUMENTS, kind(true, "audio/*"));
        assertEquals(Kind.DOCUMENTS, kind(true, "image/png"));
        assertEquals(Kind.DOCUMENTS, kind(true, "image/*", "application/pdf"));
    }

    @Test
    public void anyPictureOpensThePhotoPicker() {
        assertEquals(Kind.PHOTOS, kind(false, "image/*"));
        assertEquals(Kind.PHOTOS, kind(false, "", "image/*", null));
    }

    @Test
    public void everythingElseOpensTheDocumentPicker() {
        assertEquals(Kind.DOCUMENTS, FileChoice.kind(false, null));
        assertEquals(Kind.DOCUMENTS, kind(false));
        assertEquals(Kind.DOCUMENTS, kind(false, ""));
        assertEquals(Kind.DOCUMENTS, kind(false, "*/*"));
        assertEquals(Kind.DOCUMENTS, kind(false, "image/png", "image/jpeg", ".dng"));
        assertEquals(Kind.DOCUMENTS, kind(false, "image/*", ".heic"));
        assertEquals(Kind.DOCUMENTS, kind(false, ".zip", "application/zip"));
    }

    @Test
    public void documentPickerGetsMimeTypesOnly() {
        assertArrayEquals(new String[0], FileChoice.mimes(null));
        assertArrayEquals(new String[] {"application/zip"}, FileChoice.mimes(new String[] {".zip", "application/zip"}));
        assertArrayEquals(new String[] {"text/vcard", "text/x-vcard"}, FileChoice.mimes(new String[] {".vcf,.vcard,text/vcard,text/x-vcard"}));
        assertArrayEquals(new String[0], FileChoice.mimes(new String[] {"nonsense", "image/", "a b/c"}));
    }

    @Test
    public void onlyDocumentsOfOtherAppsReachThePage() {
        String own = "nl.mvlos.agents";
        assertTrue(FileChoice.fromAnotherApp("content", "com.android.providers.media.module", own));
        // This app's own providers, the camera's included, whoever returns them.
        assertFalse(FileChoice.fromAnotherApp("content", own, own));
        // No such provider, or not a document at all.
        assertFalse(FileChoice.fromAnotherApp("content", null, own));
        assertFalse(FileChoice.fromAnotherApp("file", null, own));
        assertFalse(FileChoice.fromAnotherApp("file", "com.example", own));
        assertFalse(FileChoice.fromAnotherApp(null, "com.example", own));
    }
}
