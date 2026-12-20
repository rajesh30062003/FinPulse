package com.finpulse.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class FinPulseUpdaterPluginSecurityTest {

    @Test
    public void manifestUrlValidationAcceptsOnlyTrustedHttpsOrigin() {
        assertTrue(FinPulseUpdaterPlugin.isTrustedHttpsManifestUrl(
            "https://fin-pulse-bay.vercel.app/releases/app-releases.json?t=12345"
        ));
        assertFalse(FinPulseUpdaterPlugin.isTrustedHttpsManifestUrl(
            "http://fin-pulse-bay.vercel.app/releases/app-releases.json"
        ));
        assertFalse(FinPulseUpdaterPlugin.isTrustedHttpsManifestUrl(
            "https://evil.example.com/releases/app-releases.json"
        ));
        assertFalse(FinPulseUpdaterPlugin.isTrustedHttpsManifestUrl(
            "https://fin-pulse-bay.vercel.app/other/path.json"
        ));
    }

    @Test
    public void apkDownloadAndRedirectValidationBlocksUntrustedHostsAndHttp() {
        assertTrue(FinPulseUpdaterPlugin.isTrustedHttpsApkUrl(
            "https://fin-pulse-bay.vercel.app/releases/apks/FinPulse-v3.1.0.apk"
        ));
        assertTrue(FinPulseUpdaterPlugin.isTrustedHttpsApkUrl(
            "https://github.com/rajesh30062003/FinPulse/releases/download/v3.1.0/FinPulse-v3.1.0.apk"
        ));
        assertTrue(FinPulseUpdaterPlugin.isTrustedRedirectTarget(
            "https://objects.githubusercontent.com/github-production-release-asset/abc.apk"
        ));
        assertFalse(FinPulseUpdaterPlugin.isTrustedHttpsApkUrl(
            "http://fin-pulse-bay.vercel.app/releases/apks/FinPulse-v3.1.0.apk"
        ));
        assertFalse(FinPulseUpdaterPlugin.isTrustedHttpsApkUrl(
            "https://attacker.example.org/FinPulse-v3.1.0.apk"
        ));
        assertFalse(FinPulseUpdaterPlugin.isTrustedRedirectTarget(
            "https://attacker.example.org/redirect.apk"
        ));
    }

    @Test
    public void apkFilenameValidationBlocksPathTraversalAndDebugApks() {
        assertTrue(FinPulseUpdaterPlugin.isSafeApkFileName("FinPulse-v3.1.0.apk"));
        assertFalse(FinPulseUpdaterPlugin.isSafeApkFileName("../FinPulse-v3.1.0.apk"));
        assertFalse(FinPulseUpdaterPlugin.isSafeApkFileName("sub/FinPulse-v3.1.0.apk"));
        assertFalse(FinPulseUpdaterPlugin.isSafeApkFileName("FinPulse-debug.apk"));
        assertFalse(FinPulseUpdaterPlugin.isSafeApkFileName("FinPulse-v3.1.0.exe"));
    }

    @Test
    public void constantTimeShaComparisonRejectsMismatches() {
        String sha = "e02e3d2864de5b24ee15c2aa9231bef31cd52a93307beb4b3460632b2b62d357";
        assertTrue(FinPulseUpdaterPlugin.constantTimeEquals(sha, sha));
        assertFalse(FinPulseUpdaterPlugin.constantTimeEquals(
            sha,
            "f02e3d2864de5b24ee15c2aa9231bef31cd52a93307beb4b3460632b2b62d357"
        ));
        assertFalse(FinPulseUpdaterPlugin.constantTimeEquals(sha, sha.substring(0, 10)));
        assertFalse(FinPulseUpdaterPlugin.constantTimeEquals(sha, null));
    }
}
