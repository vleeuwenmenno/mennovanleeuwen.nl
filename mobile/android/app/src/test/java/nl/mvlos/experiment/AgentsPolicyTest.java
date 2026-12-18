package nl.mvlos.experiment;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import nl.mvlos.experiment.CloudPolicy.Action;
import org.junit.Test;

/** MvL Agents: only the server's /agents stays in the app; the microphone only for that server. */
public class AgentsPolicyTest {
    private static final String O = "https://mvl.example";
    private static final String HOME = "/agents";

    private static Action c(String url) {
        return CloudPolicy.classify(O, url, HOME);
    }

    @Test
    public void agentsPagesStay() {
        assertEquals(Action.STAY, c("https://mvl.example/agents"));
        assertEquals(Action.STAY, c("https://mvl.example/agents?auth=ok"));
        assertEquals(Action.STAY, c("https://mvl.example/agents/"));
        assertEquals(Action.STAY, c("https://mvl.example/agents/0d6f1c1e-1111-4a4a-9b9b-123456789abc"));
        assertEquals(Action.STAY, c("https://mvl.example/agents/settings/plugins"));
        assertEquals(Action.STAY, c("https://MVL.example:443/agents/tasks#x"));
    }

    @Test
    public void restOfTheServerGoesToTheBrowser() {
        assertEquals(Action.EXTERNAL, c("https://mvl.example/"));
        assertEquals(Action.EXTERNAL, c("https://mvl.example/?open=notes"));
        assertEquals(Action.EXTERNAL, c("https://mvl.example/agentsx"));
        assertEquals(Action.EXTERNAL, c("https://mvl.example/agents-old/"));
        assertEquals(Action.EXTERNAL, c("https://mvl.example/play/empires"));
        assertEquals(Action.EXTERNAL, c("https://mvl.example/api/files/1"));
        assertEquals(Action.EXTERNAL, c("https://mvl.example/privacy.html"));
    }

    @Test
    public void pathTricksDoNotCountAsAgents() {
        assertEquals(Action.EXTERNAL, c("https://mvl.example/agents/../"));
        assertEquals(Action.EXTERNAL, c("https://mvl.example/agents/./x"));
        assertEquals(Action.EXTERNAL, c("https://mvl.example/agents/%2e%2e/"));
        assertEquals(Action.EXTERNAL, c("https://mvl.example/agents/%2E%2E/play"));
        assertEquals(Action.EXTERNAL, c("https://mvl.example/agents%2fsettings"));
        assertEquals(Action.EXTERNAL, c("https://mvl.example/agents/%5c..%5cplay"));
    }

    @Test
    public void signInStillWorks() {
        assertEquals(Action.LOGIN_GITHUB, c("https://mvl.example/api/auth/github/login?back=%2Fagents"));
        assertEquals(Action.LOGIN_GOOGLE, c("https://mvl.example/api/auth/google/login?back=%2Fagents"));
        assertEquals(Action.BLOCK, c("https://mvl.example/api/auth/app/start?provider=github&app=agents"));
        assertEquals(Action.PROVIDER_PAGE, c("https://accounts.google.com/o/oauth2/v2/auth"));
        assertEquals(Action.PROVIDER_PAGE, c("https://github.com/login/oauth/authorize"));
    }

    @Test
    public void otherOriginsAndSchemesAsInTheCloudDesktop() {
        assertEquals(Action.EXTERNAL, c("https://evil.example/agents"));
        assertEquals(Action.EXTERNAL, c("https://mvl.example:8443/agents"));
        assertEquals(Action.BLOCK, c("http://mvl.example/agents"));
        assertEquals(Action.BLOCK, c("https://user@mvl.example/agents"));
        assertEquals(Action.BLOCK, c("javascript:alert(1)"));
        assertEquals(Action.BLOCK, c("intent://x#Intent;end"));
        assertEquals(Action.EXTERNAL, c("mailto:a@b.example"));
    }

    @Test
    public void noModeChooserInAgents() {
        assertEquals(Action.BLOCK, c("mvlosapp://chooser"));
        assertEquals(Action.CHOOSER, CloudPolicy.classify(O, "mvlosapp://chooser"));
    }

    @Test
    public void cloudDesktopScopeIsUnchanged() {
        assertEquals(Action.STAY, CloudPolicy.classify(O, "https://mvl.example/", "/"));
        assertEquals(Action.STAY, CloudPolicy.classify(O, "https://mvl.example/agents", "/"));
        assertEquals(Action.STAY, CloudPolicy.classify(O, "https://mvl.example/play/empires", "/"));
    }

    private static final String[] MIC = {CloudPolicy.AUDIO_CAPTURE};

    @Test
    public void microphoneOnlyForTheServerAndOnlyAudio() {
        assertTrue(CloudPolicy.allowMicrophone(O, "https://mvl.example/", MIC));
        assertTrue(CloudPolicy.allowMicrophone(O, "https://mvl.example", MIC));
        assertTrue(CloudPolicy.allowMicrophone(O, "https://MVL.example:443/", MIC));
        assertFalse(CloudPolicy.allowMicrophone(O, "https://evil.example/", MIC));
        assertFalse(CloudPolicy.allowMicrophone(O, "https://mvl.example:8443/", MIC));
        assertFalse(CloudPolicy.allowMicrophone(O, "http://mvl.example/", MIC));
        assertFalse(CloudPolicy.allowMicrophone(O, "https://user@mvl.example/", MIC));
        assertFalse(CloudPolicy.allowMicrophone(O, "https://mvl.example.evil.example/", MIC));
        assertFalse(CloudPolicy.allowMicrophone(O, null, MIC));
        assertFalse(CloudPolicy.allowMicrophone(O, "https://mvl.example/", new String[0]));
        assertFalse(CloudPolicy.allowMicrophone(O, "https://mvl.example/", null));
        assertFalse(CloudPolicy.allowMicrophone(O, "https://mvl.example/", new String[] {"android.webkit.resource.VIDEO_CAPTURE"}));
        assertFalse(CloudPolicy.allowMicrophone(O, "https://mvl.example/", new String[] {CloudPolicy.AUDIO_CAPTURE, "android.webkit.resource.VIDEO_CAPTURE"}));
        assertFalse(CloudPolicy.allowMicrophone(O, "https://mvl.example/", new String[] {"android.webkit.resource.PROTECTED_MEDIA_ID"}));
    }
}
