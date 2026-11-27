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
}
