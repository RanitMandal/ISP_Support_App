package com.sundarambroadband.remote

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.Build
import android.provider.Settings
import android.telephony.CellSignalStrengthCdma
import android.telephony.CellSignalStrengthGsm
import android.telephony.CellSignalStrengthLte
import android.telephony.CellSignalStrengthNr
import android.telephony.CellSignalStrengthTdscdma
import android.telephony.CellSignalStrengthWcdma
import android.telephony.TelephonyManager
import android.text.format.Formatter
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.util.Collections
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

data class WifiRadioMetrics(
    val rssiDbm: Int?,
    val quality: String,
    val bandLabel: String,
    val linkSpeedMbps: Int?
)

data class NearbyWifiAp(
    val ssid: String,
    val band: String,
    val channel: Int?,
    val rssiDbm: Int,
    val frequencyMhz: Int
)

data class MobileRadioInfo(
    val networkType: String,
    val signalDbm: Int?,
    val signalLevel: Int?,
    val downstreamKbps: Int?
)

data class SpeedProbeResult(
    val pingMs: Long?,
    val downloadMbps: Double?,
    val uploadMbps: Double?
)

data class DiagnosticsSnapshot(
    val wifiConnected: Boolean,
    val wifiName: String,
    val routerIp: String,
    val routerLatencyMs: Long?,
    val wifiHasInternet: Boolean,
    val cellularInterfaceUp: Boolean,
    val mobileDataConnected: Boolean,
    val mobileDataEnabledSetting: Boolean,
    val serverReachable: Boolean,
    val serverLatencyMs: Long? = null,
    val serverPathLabel: String = "Offline",
    val signalDbm: Int? = null,
    val signalQuality: String = "",
    val bandLabel: String = "",
    val linkSpeedMbps: Int? = null,
    val packetLossPct: Int? = null,
    val secondaryRouters: List<String> = emptyList()
) {
    val routerReady: Boolean
        get() = wifiConnected && NetworkUtils.isPrivateLanIp(routerIp)

    val canStartSupport: Boolean
        get() = routerReady && serverReachable
}

object NetworkUtils {

    fun isSafeHttpsUrl(rawUrl: String?): Boolean {
        if (rawUrl.isNullOrBlank()) return false
        val trimmed = rawUrl.trim()
        if (trimmed.length > 512) return false
        return try {
            val uri = java.net.URI(trimmed)
            uri.scheme.equals("https", ignoreCase = true) &&
                !uri.host.isNullOrBlank() &&
                uri.userInfo == null
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Restricts tunnel forwarding strictly to RFC1918 private LAN IPv4 addresses
     * (e.g., 192.168.x.x, 10.x.x.x, 172.16-31.x.x) matching the Wi-Fi gateway.
     */
    fun isPrivateLanIp(ip: String): Boolean {
        val parts = ip.split(".")
        if (parts.size != 4) return false
        val octets = parts.map { it.toIntOrNull() ?: return false }
        if (octets.any { it < 0 || it > 255 }) return false
        val (a, b) = octets
        return a == 10 || (a == 192 && b == 168) || (a == 172 && b in 16..31)
    }

    fun findActiveWifiNetwork(cm: ConnectivityManager): Network? {
        @Suppress("DEPRECATION")
        for (network in cm.allNetworks) {
            val caps = cm.getNetworkCapabilities(network) ?: continue
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
                !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            ) {
                return network
            }
        }
        return null
    }

    fun findActiveCellularNetwork(cm: ConnectivityManager): Network? {
        var fallback: Network? = null
        @Suppress("DEPRECATION")
        for (network in cm.allNetworks) {
            val caps = cm.getNetworkCapabilities(network) ?: continue
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            ) {
                if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) {
                    return network
                }
                if (fallback == null) fallback = network
            }
        }
        return fallback
    }

    fun isMobileDataEnabledSetting(context: Context): Boolean {
        return try {
            Settings.Global.getInt(context.contentResolver, "mobile_data", 1) == 1
        } catch (_: Exception) {
            true
        }
    }

    fun extractGatewayIp(context: Context, cm: ConnectivityManager, wifiNetwork: Network?): String {
        if (wifiNetwork != null) {
            val caps = cm.getNetworkCapabilities(wifiNetwork)
            if (caps != null && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                val linkProps = cm.getLinkProperties(wifiNetwork)
                if (linkProps != null) {
                    for (route in linkProps.routes) {
                        val gw = route.gateway
                        if (route.isDefaultRoute && gw is Inet4Address) {
                            val addr = gw.hostAddress
                            if (!addr.isNullOrBlank() && addr != "0.0.0.0") {
                                return addr
                            }
                        }
                    }
                }
            }
        }

        @Suppress("DEPRECATION")
        val wifiMgr = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        @Suppress("DEPRECATION")
        val ipInt = wifiMgr.dhcpInfo?.gateway ?: 0
        if (ipInt != 0) {
            @Suppress("DEPRECATION")
            val formatted = Formatter.formatIpAddress(ipInt)
            if (!formatted.isNullOrBlank() && formatted != "0.0.0.0") {
                return formatted
            }
        }
        return ""
    }

    fun hasLocationPermission(context: Context): Boolean {
        return androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            android.Manifest.permission.ACCESS_FINE_LOCATION
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
    }

    fun isSystemLocationEnabled(context: Context): Boolean {
        val lm = context.applicationContext.getSystemService(Context.LOCATION_SERVICE)
            as? android.location.LocationManager ?: return false
        return androidx.core.location.LocationManagerCompat.isLocationEnabled(lm)
    }

    fun getWifiDisplayName(context: Context): String {
        val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        if (findActiveWifiNetwork(cm) == null) {
            return "Not Connected"
        }
        if (!hasLocationPermission(context)) {
            return "Tap to show Wi-Fi Name"
        }
        if (!isSystemLocationEnabled(context)) {
            return "Turn On GPS for Wi-Fi Name"
        }

        var detectedSsid: String? = null
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
            val latch = java.util.concurrent.CountDownLatch(1)
            val req = android.net.NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                .build()
            val cb = object : ConnectivityManager.NetworkCallback(FLAG_INCLUDE_LOCATION_INFO) {
                override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                    if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                        val info = caps.transportInfo as? android.net.wifi.WifiInfo
                        val candidate = info?.ssid?.removeSurrounding("\"")
                        if (!candidate.isNullOrBlank() && candidate != "<unknown ssid>") {
                            detectedSsid = candidate
                            latch.countDown()
                        }
                    }
                }
            }
            try {
                cm.registerNetworkCallback(req, cb)
                latch.await(500L, java.util.concurrent.TimeUnit.MILLISECONDS)
            } catch (_: Exception) {
                // Fall back to WifiManager below
            } finally {
                try {
                    cm.unregisterNetworkCallback(cb)
                } catch (_: Exception) {
                }
            }
        }

        if (!detectedSsid.isNullOrBlank()) {
            return detectedSsid!!
        }

        @Suppress("DEPRECATION")
        val wifiMgr = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        @Suppress("DEPRECATION")
        val rawSsid = wifiMgr.connectionInfo?.ssid ?: ""
        val clean = rawSsid.removeSurrounding("\"")
        return if (clean.isBlank() || clean == "<unknown ssid>") {
            "Wi-Fi Connected"
        } else {
            clean
        }
    }

    fun classifySignalDbm(rssiDbm: Int): String {
        return when {
            rssiDbm >= -55 -> "Excellent"
            rssiDbm >= -67 -> "Good"
            rssiDbm >= -77 -> "Fair"
            else -> "Weak"
        }
    }

    fun classifyBandFromFreq(freqMhz: Int): String {
        return when {
            freqMhz in 2400..2500 -> "2.4 GHz"
            freqMhz in 4900..5900 -> "5 GHz"
            freqMhz in 5925..7125 -> "6 GHz"
            else -> ""
        }
    }

    fun frequencyToChannel(freqMhz: Int): Int? {
        return when {
            freqMhz == 2484 -> 14
            freqMhz in 2412..2472 -> ((freqMhz - 2407) / 5).takeIf { it in 1..13 }
            freqMhz in 5160..5885 -> ((freqMhz - 5000) / 5).takeIf { it in 32..177 }
            freqMhz in 5955..7115 -> ((freqMhz - 5950) / 5).takeIf { it in 1..233 }
            else -> null
        }
    }

    fun collectWifiRadioMetrics(context: Context): WifiRadioMetrics {
        return try {
            @Suppress("DEPRECATION")
            val wifiMgr = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            @Suppress("DEPRECATION")
            val info = wifiMgr.connectionInfo
            val rawRssi = info?.rssi ?: -127
            val rssi = if (rawRssi in -119..-15) rawRssi else null
            val quality = if (rssi != null) classifySignalDbm(rssi) else ""
            val freq = info?.frequency ?: 0
            val band = classifyBandFromFreq(freq)
            val rawSpeed = info?.linkSpeed ?: -1
            val linkSpeedMbps = if (rawSpeed > 0) rawSpeed else null
            WifiRadioMetrics(
                rssiDbm = rssi,
                quality = quality,
                bandLabel = band,
                linkSpeedMbps = linkSpeedMbps
            )
        } catch (_: Exception) {
            WifiRadioMetrics(null, "", "", null)
        }
    }

    fun measureGatewayLatencyAndLoss(wifiNetwork: Network, gatewayIp: String): Pair<Long?, Int?> {
        if (!isPrivateLanIp(gatewayIp)) return Pair(null, null)
        var workingPort: Int? = null
        var firstRtt: Long? = null
        for (port in listOf(80, 443, 8080)) {
            val start = System.currentTimeMillis()
            var connected = false
            try {
                val socket = wifiNetwork.socketFactory.createSocket()
                socket.use {
                    it.connect(InetSocketAddress(gatewayIp, port), 1000)
                }
                connected = true
            } catch (_: Exception) {
            }
            if (connected) {
                workingPort = port
                firstRtt = System.currentTimeMillis() - start
                break
            }
        }
        if (workingPort == null) return Pair(null, null)

        var totalRtt = firstRtt ?: 0L
        var okCount = 1
        val totalProbes = 4
        for (probe in 2..totalProbes) {
            val start = System.currentTimeMillis()
            var connected = false
            try {
                val socket = wifiNetwork.socketFactory.createSocket()
                socket.use {
                    it.connect(InetSocketAddress(gatewayIp, workingPort), 800)
                }
                connected = true
            } catch (_: Exception) {
            }
            if (connected) {
                totalRtt += (System.currentTimeMillis() - start)
                okCount++
            }
        }
        val avgRtt = (totalRtt / okCount.coerceAtLeast(1)).coerceAtLeast(1L)
        val lossPct = (((totalProbes - okCount) * 100) / totalProbes).coerceIn(0, 100)
        return Pair(avgRtt, lossPct)
    }

    fun measureGatewayLatencyMs(wifiNetwork: Network, gatewayIp: String): Long? {
        return measureGatewayLatencyAndLoss(wifiNetwork, gatewayIp).first
    }

    /**
     * Quickly scans standard router/ONU last octets (.1, .2, .10, .100, .254) on the same /24 subnet
     * so support engineers can switch between ONT bridge + secondary Wi-Fi router without another code.
     */
    fun discoverSecondaryRouters(wifiNetwork: Network, gatewayIp: String): List<String> {
        if (!isPrivateLanIp(gatewayIp)) return emptyList()
        val parts = gatewayIp.split(".")
        if (parts.size != 4) return emptyList()
        val prefix = "${parts[0]}.${parts[1]}.${parts[2]}"
        val ownOctet = parts[3].toIntOrNull() ?: return emptyList()

        val sameSubnetCandidates = listOf(1, 2, 10, 50, 100, 254)
            .filter { it != ownOctet }
            .map { "$prefix.$it" }
        val crossSubnetOnuCandidates = listOf(
            "192.168.1.1",
            "192.168.0.1",
            "192.168.100.1",
            "192.168.10.1",
            "192.168.2.1",
            "10.0.0.1"
        )
        val candidates = (sameSubnetCandidates + crossSubnetOnuCandidates)
            .distinct()
            .filter { it != gatewayIp && isPrivateLanIp(it) }
        if (candidates.isEmpty()) return emptyList()

        val found = Collections.synchronizedList(mutableListOf<String>())
        val pool = Executors.newFixedThreadPool(candidates.size.coerceAtMost(6))
        try {
            val futures = candidates.map { candidateIp ->
                pool.submit {
                    for (port in listOf(80, 443, 8080)) {
                        var reachable = false
                        try {
                            val sock = wifiNetwork.socketFactory.createSocket()
                            sock.use {
                                it.connect(InetSocketAddress(candidateIp, port), 280)
                            }
                            reachable = true
                        } catch (_: Exception) {
                        }
                        if (reachable) {
                            found.add(if (port == 80) candidateIp else "$candidateIp:$port")
                            break
                        }
                    }
                }
            }
            for (f in futures) {
                try {
                    f.get(950L, TimeUnit.MILLISECONDS)
                } catch (_: Exception) {
                }
            }
        } finally {
            pool.shutdownNow()
        }
        return found.distinct().take(8)
    }

    fun buildTroubleshootReport(snap: DiagnosticsSnapshot): String {
        val sb = StringBuilder()
        if (!snap.wifiConnected) {
            sb.append("• Wi-Fi: Disconnected — Connect your phone to your home Wi-Fi.\n")
        } else {
            sb.append("• Wi-Fi (${snap.wifiName}): Connected")
            if (snap.signalDbm != null) {
                sb.append(" · ${snap.signalDbm} dBm (${snap.signalQuality})")
            }
            if (snap.bandLabel.isNotBlank()) {
                sb.append(" · ${snap.bandLabel}")
            }
            sb.append("\n")
            if (snap.signalDbm != null && snap.signalDbm < -75) {
                sb.append("  ↳ Advice: Weak Wi-Fi signal (${snap.signalDbm} dBm). Move closer to router or switch to 2.4 GHz.\n")
            }
        }

        if (snap.routerReady) {
            val rttText = snap.routerLatencyMs?.let { "${it} ms" } ?: "Unreachable"
            val lossText = snap.packetLossPct?.let { "$it% loss" } ?: "N/A"
            sb.append("• Local Router (${snap.routerIp}): $rttText · $lossText\n")
            if ((snap.packetLossPct ?: 0) > 10) {
                sb.append("  ↳ Advice: Local Wi-Fi packet loss detected. Restart router or reduce walls/interference.\n")
            }
            if (snap.secondaryRouters.isNotEmpty()) {
                sb.append("• Other LAN Routers Found: ${snap.secondaryRouters.joinToString(", ")}\n")
            }
        } else {
            sb.append("• Local Router: Not reachable. Restart router power & reconnect Wi-Fi.\n")
        }

        sb.append(
            if (snap.wifiHasInternet) "• Broadband Internet: Online via Wi-Fi\n"
            else "• Broadband Internet: No upstream internet on Wi-Fi (ONT fiber/PPPoE down — share code with support!)\n"
        )
        sb.append(
            when {
                snap.mobileDataConnected -> "• Mobile Data Backup: Ready for offline remote support"
                snap.mobileDataEnabledSetting -> "• Mobile Data Backup: Enabled (turn off Airplane mode or keep Wi-Fi active)"
                else -> "• Mobile Data Backup: OFF (turn ON if Wi-Fi has no internet)"
            }
        )
        return sb.toString().trim()
    }

    fun measureLockedServerLatencyMs(network: Network?): Long? {
        repeat(2) { attempt ->
            try {
                val client = EndpointVault.buildServerClient(
                    network = network,
                    connectTimeoutMs = 3500L,
                    readTimeoutMs = 3500L
                )
                val req = Request.Builder()
                    .url("${EndpointVault.httpsBaseUrl()}/api/health")
                    .get()
                    .build()
                val start = System.currentTimeMillis()
                client.newCall(req).execute().use { resp ->
                    if (resp.isSuccessful) {
                        return (System.currentTimeMillis() - start).coerceAtLeast(1L)
                    }
                }
            } catch (_: Exception) {
                if (attempt == 0) {
                    try {
                        Thread.sleep(250L)
                    } catch (_: InterruptedException) {
                        return null
                    }
                }
            }
        }
        return null
    }

    fun isLockedServerReachable(network: Network): Boolean {
        return measureLockedServerLatencyMs(network) != null
    }

    /**
     * Fast AnyDesk-style server heartbeat check returning Pair(latencyMsOrNull, activeTransportLabel).
     */
    fun checkServerHeartbeat(context: Context, heldCellNetwork: Network? = null): Pair<Long?, String> {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val wifiNet = findActiveWifiNetwork(cm)
        val wifiHasInternet = wifiNet?.let {
            cm.getNetworkCapabilities(it)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
        } == true
        val cellNet = heldCellNetwork ?: findActiveCellularNetwork(cm)

        val wifiMs = if (wifiNet != null && wifiHasInternet) measureLockedServerLatencyMs(wifiNet) else null
        val cellMs = if (cellNet != null) measureLockedServerLatencyMs(cellNet) else null

        return when {
            wifiMs != null && cellMs != null -> Pair(wifiMs, "Wi-Fi + Mobile Data")
            wifiMs != null -> Pair(wifiMs, "Wi-Fi")
            cellMs != null -> Pair(cellMs, "Mobile Data")
            else -> Pair(null, "Offline")
        }
    }

    fun collectDiagnostics(context: Context, heldCellNetwork: Network? = null): DiagnosticsSnapshot {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val wifiNet = findActiveWifiNetwork(cm)
        val wifiCaps = wifiNet?.let { cm.getNetworkCapabilities(it) }
        val wifiHasInternet = wifiCaps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
        val gateway = extractGatewayIp(context, cm, wifiNet)
        val radio = if (wifiNet != null) collectWifiRadioMetrics(context) else WifiRadioMetrics(null, "", "", null)
        val (ping, lossPct) = if (wifiNet != null && gateway.isNotBlank()) {
            measureGatewayLatencyAndLoss(wifiNet, gateway)
        } else {
            Pair(null, null)
        }
        val secondaryRouters = if (wifiNet != null && gateway.isNotBlank()) {
            discoverSecondaryRouters(wifiNet, gateway)
        } else {
            emptyList()
        }

        val cellNet = heldCellNetwork ?: findActiveCellularNetwork(cm)
        val mobileSettingOn = isMobileDataEnabledSetting(context)

        val cellLatencyMs = if (cellNet != null) measureLockedServerLatencyMs(cellNet) else null
        val wifiServerLatencyMs = if (wifiNet != null && wifiHasInternet) {
            measureLockedServerLatencyMs(wifiNet)
        } else {
            null
        }
        val serverReachable = cellLatencyMs != null || wifiServerLatencyMs != null
        val serverLatencyMs = when {
            wifiServerLatencyMs != null -> wifiServerLatencyMs
            cellLatencyMs != null -> cellLatencyMs
            else -> null
        }
        val serverPathLabel = when {
            wifiServerLatencyMs != null && cellLatencyMs != null -> "Wi-Fi + Mobile Data"
            wifiServerLatencyMs != null -> "Wi-Fi"
            cellLatencyMs != null -> "Mobile Data"
            else -> "Offline"
        }

        return DiagnosticsSnapshot(
            wifiConnected = wifiNet != null,
            wifiName = if (wifiNet != null) getWifiDisplayName(context) else "Not connected",
            routerIp = gateway.ifBlank { "Not detected" },
            routerLatencyMs = ping,
            wifiHasInternet = wifiHasInternet,
            cellularInterfaceUp = cellNet != null,
            mobileDataConnected = cellNet != null && cellLatencyMs != null,
            mobileDataEnabledSetting = mobileSettingOn,
            serverReachable = serverReachable,
            serverLatencyMs = serverLatencyMs,
            serverPathLabel = serverPathLabel,
            signalDbm = radio.rssiDbm,
            signalQuality = radio.quality,
            bandLabel = radio.bandLabel,
            linkSpeedMbps = radio.linkSpeedMbps,
            packetLossPct = lossPct,
            secondaryRouters = secondaryRouters
        )
    }

    fun normalizeNearbyScanEntries(entries: List<NearbyWifiAp>, maxEntries: Int = 20): List<NearbyWifiAp> {
        val byKey = LinkedHashMap<String, NearbyWifiAp>()
        for (item in entries) {
            val cleanSsid = item.ssid.trim().ifEmpty { "(Hidden SSID)" }.take(48)
            val normalized = item.copy(
                ssid = cleanSsid,
                rssiDbm = item.rssiDbm.coerceIn(-127, 0)
            )
            val key = "${cleanSsid.lowercase(Locale.US)}|${normalized.band}"
            val prev = byKey[key]
            if (prev == null || normalized.rssiDbm > prev.rssiDbm) {
                byKey[key] = normalized
            }
        }
        return byKey.values
            .sortedByDescending { it.rssiDbm }
            .take(maxEntries.coerceIn(1, 25))
    }

    fun scanNearbyWifi(context: Context): List<NearbyWifiAp> {
        return try {
            @Suppress("DEPRECATION")
            val wifiMgr = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            @Suppress("DEPRECATION")
            val results = wifiMgr.scanResults ?: return emptyList()
            val mapped = results.mapNotNull { sr ->
                val freq = sr.frequency
                if (freq !in 2400..7200) return@mapNotNull null
                @Suppress("DEPRECATION")
                val rawSsid = sr.SSID ?: ""
                NearbyWifiAp(
                    ssid = rawSsid.trim().ifEmpty { "(Hidden SSID)" },
                    band = classifyBandFromFreq(freq),
                    channel = frequencyToChannel(freq),
                    rssiDbm = sr.level,
                    frequencyMhz = freq
                )
            }
            normalizeNearbyScanEntries(mapped)
        } catch (_: SecurityException) {
            emptyList()
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun collectMobileRadioInfo(context: Context, heldCellNetwork: Network? = null): MobileRadioInfo {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val cellNet = heldCellNetwork ?: findActiveCellularNetwork(cm)
        val downstreamKbps = cellNet?.let { net ->
            cm.getNetworkCapabilities(net)?.linkDownstreamBandwidthKbps?.takeIf { it > 0 }
        }
        if (cellNet == null) {
            return MobileRadioInfo(
                networkType = if (isMobileDataEnabledSetting(context)) "Mobile Idle" else "OFF",
                signalDbm = null,
                signalLevel = null,
                downstreamKbps = null
            )
        }
        return try {
            val tm = context.applicationContext.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
            val strengths = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                tm?.signalStrength?.cellSignalStrengths.orEmpty()
            } else {
                emptyList()
            }
            val primary = strengths.firstOrNull()
            val radioLabel = when {
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && primary is CellSignalStrengthNr -> "5G NR"
                primary is CellSignalStrengthLte -> "4G LTE"
                primary is CellSignalStrengthWcdma -> "3G HSPA"
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && primary is CellSignalStrengthTdscdma -> "3G"
                primary is CellSignalStrengthGsm || primary is CellSignalStrengthCdma -> "2G"
                else -> "Mobile Data"
            }
            val dbm = primary?.dbm?.takeIf { it in -150..-1 }
            val level = primary?.level?.takeIf { it in 0..4 }
            MobileRadioInfo(
                networkType = radioLabel,
                signalDbm = dbm,
                signalLevel = level,
                downstreamKbps = downstreamKbps
            )
        } catch (_: SecurityException) {
            MobileRadioInfo("Mobile Data", null, null, downstreamKbps)
        } catch (_: Exception) {
            MobileRadioInfo("Mobile Data", null, null, downstreamKbps)
        }
    }

    private fun roundTwoDecimals(value: Double): Double = (value * 100.0).roundToInt() / 100.0

    fun runSpeedProbe(
        network: Network?,
        downloadBytes: Int = 1_048_576,
        uploadBytes: Int = 262_144
    ): SpeedProbeResult {
        if (network == null) return SpeedProbeResult(null, null, null)
        val pingMs = measureLockedServerLatencyMs(network)
        val client = EndpointVault.buildServerClient(
            network = network,
            connectTimeoutMs = 6000L,
            readTimeoutMs = 15000L
        ).newBuilder()
            .writeTimeout(15000L, TimeUnit.MILLISECONDS)
            .callTimeout(20000L, TimeUnit.MILLISECONDS)
            .build()

        var downMbps: Double? = null
        try {
            val safeDownBytes = downloadBytes.coerceIn(32768, 2 * 1024 * 1024)
            val req = Request.Builder()
                .url("${EndpointVault.httpsBaseUrl()}/api/speedtest-probe?bytes=$safeDownBytes")
                .get()
                .build()
            val startNs = System.nanoTime()
            client.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    var totalRead = 0L
                    resp.body?.byteStream()?.use { stream ->
                        val buf = ByteArray(16 * 1024)
                        while (true) {
                            val n = stream.read(buf)
                            if (n <= 0) break
                            totalRead += n
                        }
                    }
                    val elapsedSec = (System.nanoTime() - startNs) / 1_000_000_000.0
                    if (totalRead > 0 && elapsedSec > 0.01) {
                        downMbps = roundTwoDecimals((totalRead * 8.0) / (elapsedSec * 1_000_000.0))
                    }
                }
            }
        } catch (_: Exception) {
        }

        var upMbps: Double? = null
        try {
            val safeUpBytes = uploadBytes.coerceIn(32768, 1_048_576)
            val payload = ByteArray(safeUpBytes) { (it and 0x5A).toByte() }
            val body = payload.toRequestBody("application/octet-stream".toMediaType())
            val req = Request.Builder()
                .url("${EndpointVault.httpsBaseUrl()}/api/speedtest-probe")
                .post(body)
                .build()
            val startNs = System.nanoTime()
            client.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    val elapsedSec = (System.nanoTime() - startNs) / 1_000_000_000.0
                    if (elapsedSec > 0.01) {
                        upMbps = roundTwoDecimals((safeUpBytes * 8.0) / (elapsedSec * 1_000_000.0))
                    }
                }
            }
        } catch (_: Exception) {
        }

        return SpeedProbeResult(pingMs = pingMs, downloadMbps = downMbps, uploadMbps = upMbps)
    }

    fun deviceDisplayName(): String {
        val brand = Build.MANUFACTURER.replaceFirstChar { it.uppercase() }
        val model = Build.MODEL
        return if (model.startsWith(brand, ignoreCase = true)) model else "$brand $model"
    }

    fun formatBytes(bytes: Long): String {
        return when {
            bytes < 1024L -> "$bytes B"
            bytes < 1024L * 1024L -> "${bytes / 1024L} KB"
            else -> String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
        }
    }
}
