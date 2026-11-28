package com.sundarambroadband.remote

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SecurityAndNetworkTest {

    @Test
    fun endpointVaultDecodesLockedDomain() {
        assertEquals("https://${EndpointVault.serverHost()}", EndpointVault.httpsBaseUrl())
        assertEquals("wss://${EndpointVault.serverHost()}", EndpointVault.wssBaseUrl())
        assertTrue(EndpointVault.serverHost().endsWith(".co.in"))
    }

    @Test
    fun privateLanIpAllowsOnlyRfc1918AndBlocksMetadataOrLoopback() {
        assertTrue(NetworkUtils.isPrivateLanIp("192.168.0.1"))
        assertTrue(NetworkUtils.isPrivateLanIp("192.168.1.100"))
        assertTrue(NetworkUtils.isPrivateLanIp("10.0.0.1"))
        assertTrue(NetworkUtils.isPrivateLanIp("172.16.0.1"))
        assertTrue(NetworkUtils.isPrivateLanIp("172.31.255.254"))

        assertFalse(NetworkUtils.isPrivateLanIp("127.0.0.1"))
        assertFalse(NetworkUtils.isPrivateLanIp("169.254.169.254"))
        assertFalse(NetworkUtils.isPrivateLanIp("8.8.8.8"))
        assertFalse(NetworkUtils.isPrivateLanIp("172.15.255.255"))
        assertFalse(NetworkUtils.isPrivateLanIp("172.32.0.1"))
        assertFalse(NetworkUtils.isPrivateLanIp("103.170.176.6"))
        assertFalse(NetworkUtils.isPrivateLanIp("not-an-ip"))
        assertFalse(NetworkUtils.isPrivateLanIp("192.168.1.999"))
    }

    @Test
    fun byteFormatterProducesReadableUnits() {
        assertEquals("512 B", NetworkUtils.formatBytes(512))
        assertEquals("2 KB", NetworkUtils.formatBytes(2048))
        assertEquals("1.5 MB", NetworkUtils.formatBytes(1572864))
    }

    @Test
    fun multiLanguageBundlesAndSignalClassificationWork() {
        val en = AppStrings.forLang("en")
        val bn = AppStrings.forLang("bn")
        val hi = AppStrings.forLang("hi")
        assertEquals("EN", en.toggleLabel)
        assertEquals("বাং", bn.toggleLabel)
        assertEquals("हिं", hi.toggleLabel)
        assertEquals(AppStrings.LANG_BN, AppStrings.nextLang("en"))
        assertEquals(AppStrings.LANG_HI, AppStrings.nextLang("bn"))
        assertEquals(AppStrings.LANG_EN, AppStrings.nextLang("hi"))

        assertEquals("Excellent", NetworkUtils.classifySignalDbm(-48))
        assertEquals("Good", NetworkUtils.classifySignalDbm(-62))
        assertEquals("Fair", NetworkUtils.classifySignalDbm(-74))
        assertEquals("Weak", NetworkUtils.classifySignalDbm(-85))
        assertEquals("Connected to Server", en.serverOnlineTitle)
        assertEquals("Not Connected to Server", en.serverOfflineTitle)
        assertEquals("ONLINE", en.serverOnlineBadge)
    }

    @Test
    fun httpsPortalUrlAllowsOnlyValidHttpsAndBlocksScriptsOrLocalFiles() {
        assertTrue(NetworkUtils.isSafeHttpsUrl("https://sundaram.speedtestcustom.com/"))
        assertTrue(NetworkUtils.isSafeHttpsUrl("https://selfcare.sundarambroadband.co.in"))

        assertFalse(NetworkUtils.isSafeHttpsUrl("http://insecure.example.com"))
        assertFalse(NetworkUtils.isSafeHttpsUrl("https://trusted.co.in@evil.example"))
        assertFalse(NetworkUtils.isSafeHttpsUrl("javascript:alert(1)"))
        assertFalse(NetworkUtils.isSafeHttpsUrl("file:///etc/passwd"))
        assertFalse(NetworkUtils.isSafeHttpsUrl("content://com.android.contacts/data"))
        assertFalse(NetworkUtils.isSafeHttpsUrl("intent://scan/#Intent;end"))
        assertFalse(NetworkUtils.isSafeHttpsUrl("https://"))
        assertFalse(NetworkUtils.isSafeHttpsUrl(""))
        assertFalse(NetworkUtils.isSafeHttpsUrl(null))
    }

    @Test
    fun troubleshootReportIncludesLanAndSignalDiagnostics() {
        val snap = DiagnosticsSnapshot(
            wifiConnected = true,
            wifiName = "HomeFiber_5G",
            routerIp = "192.168.1.1",
            routerLatencyMs = 4L,
            wifiHasInternet = false,
            cellularInterfaceUp = true,
            mobileDataConnected = true,
            mobileDataEnabledSetting = true,
            serverReachable = true,
            serverLatencyMs = 28L,
            serverPathLabel = "Mobile Data",
            signalDbm = -79,
            signalQuality = "Weak",
            bandLabel = "5 GHz",
            packetLossPct = 25,
            secondaryRouters = listOf("192.168.1.254")
        )
        val report = NetworkUtils.buildTroubleshootReport(snap)
        assertTrue(report.contains("HomeFiber_5G"))
        assertTrue(report.contains("-79 dBm"))
        assertTrue(report.contains("192.168.1.254"))
        assertTrue(report.contains("25% loss"))
        assertTrue(report.contains("Mobile Data Backup: Ready"))
    }

    @Test
    fun wifiFrequencyAndNearbyScanSanitizationWork() {
        assertEquals(1, NetworkUtils.frequencyToChannel(2412))
        assertEquals(6, NetworkUtils.frequencyToChannel(2437))
        assertEquals(14, NetworkUtils.frequencyToChannel(2484))
        assertEquals(36, NetworkUtils.frequencyToChannel(5180))
        assertEquals(149, NetworkUtils.frequencyToChannel(5745))
        assertEquals(33, NetworkUtils.frequencyToChannel(6115))
        assertEquals(null, NetworkUtils.frequencyToChannel(900))

        assertEquals("2.4 GHz", NetworkUtils.classifyBandFromFreq(2437))
        assertEquals("5 GHz", NetworkUtils.classifyBandFromFreq(5745))
        assertEquals("6 GHz", NetworkUtils.classifyBandFromFreq(6115))
        assertEquals("", NetworkUtils.classifyBandFromFreq(900))

        val normalized = NetworkUtils.normalizeNearbyScanEntries(
            listOf(
                NearbyWifiAp("NeighborNet", "2.4 GHz", 1, -78, 2412),
                NearbyWifiAp("NeighborNet", "2.4 GHz", 1, -61, 2412),
                NearbyWifiAp(" ", "5 GHz", 36, -65, 5180),
                NearbyWifiAp("NeighborNet", "5 GHz", 149, -52, 5745)
            ),
            maxEntries = 3
        )
        assertEquals(3, normalized.size)
        assertEquals(-52, normalized[0].rssiDbm)
        assertEquals("NeighborNet", normalized[0].ssid)
        assertEquals("5 GHz", normalized[0].band)
        assertEquals(-61, normalized[1].rssiDbm)
        assertEquals("(Hidden SSID)", normalized[2].ssid)
    }
}
