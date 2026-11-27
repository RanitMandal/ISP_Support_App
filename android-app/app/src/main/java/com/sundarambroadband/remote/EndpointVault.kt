package com.sundarambroadband.remote

import android.net.Network
import okhttp3.ConnectionSpec
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.net.Inet4Address
import java.net.InetAddress
import java.net.URLEncoder
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.net.SocketFactory

/**
 * Holds the locked production server endpoint in obfuscated byte form so the URL
 * cannot be edited in the UI or easily read as plaintext in APK resources/strings.
 */
internal object EndpointVault {

    private val key = intArrayOf(0x5A, 0xA7, 0x3C, 0x91, 0x6E, 0xD4, 0x2B, 0x8F)
    private val encodedHost = intArrayOf(
        40, 197, 95, 235, 6, 146, 47, 205, 23, 246, 30, 189, 72, 238, 36, 132,
        88, 191, 35, 112, 128, 38, 223, 74, 220, 107, 229, 2, 195, 113
    )

    private const val DEAD_ISP_OVERRIDE_IP = "103.170.176.6"
    private const val DOH_CACHE_TTL_MS = 180_000L

    private data class CachedDnsEntry(val addresses: List<InetAddress>, val cachedAtMs: Long)

    private val dnsCache = ConcurrentHashMap<String, CachedDnsEntry>()

    fun serverHost(): String {
        val out = ByteArray(encodedHost.size)
        for (i in encodedHost.indices) {
            out[i] = (encodedHost[i] xor key[i % key.size] xor ((i * 7) and 0xFF)).toByte()
        }
        return String(out, Charsets.UTF_8)
    }

    fun httpsBaseUrl(): String = "https://${serverHost()}"

    fun wssBaseUrl(): String = "wss://${serverHost()}"

    private fun isUsablePublicIp(addr: InetAddress): Boolean {
        val ip = addr.hostAddress ?: return false
        return !addr.isSiteLocalAddress &&
            !addr.isLoopbackAddress &&
            !addr.isLinkLocalAddress &&
            !addr.isMulticastAddress &&
            ip != DEAD_ISP_OVERRIDE_IP &&
            ip != "0.0.0.0"
    }

    private fun resolveViaDoh(hostname: String, network: Network?): List<InetAddress> {
        val cacheKey = "${network?.networkHandle ?: 0L}:$hostname"
        val cached = dnsCache[cacheKey]
        if (cached != null && System.currentTimeMillis() - cached.cachedAtMs < DOH_CACHE_TTL_MS) {
            return cached.addresses
        }

        val endpoints = listOf(
            Pair("https://1.1.1.1/dns-query", byteArrayOf(1, 1, 1, 1)),
            Pair("https://8.8.8.8/resolve", byteArrayOf(8, 8, 8, 8))
        )

        val encHost = URLEncoder.encode(hostname, "UTF-8")
        for ((base, resolverBytes) in endpoints) {
            try {
                val resolverIp = InetAddress.getByAddress(hostname, resolverBytes)
                val fixedDns = object : Dns {
                    override fun lookup(name: String): List<InetAddress> {
                        return listOf(InetAddress.getByAddress(name, resolverIp.address))
                    }
                }
                val builder = OkHttpClient.Builder()
                    .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS, ConnectionSpec.COMPATIBLE_TLS))
                    .dns(fixedDns)
                    .followRedirects(false)
                    .followSslRedirects(false)
                    .connectTimeout(2500L, TimeUnit.MILLISECONDS)
                    .readTimeout(2500L, TimeUnit.MILLISECONDS)
                if (network != null) {
                    builder.socketFactory(network.socketFactory)
                }

                val req = Request.Builder()
                    .url("$base?name=$encHost&type=A")
                    .header("Accept", "application/dns-json")
                    .get()
                    .build()

                builder.build().newCall(req).execute().use { resp ->
                    val jsonStr = if (resp.isSuccessful) resp.body?.string() else null
                    val answers = if (!jsonStr.isNullOrBlank()) {
                        JSONObject(jsonStr).optJSONArray("Answer")
                    } else {
                        null
                    }
                    if (answers != null) {
                        val found = mutableListOf<InetAddress>()
                        for (i in 0 until answers.length()) {
                            val item = answers.optJSONObject(i) ?: continue
                            if (item.optInt("type", -1) != 1) continue
                            val dataIp = item.optString("data", "").trim()
                            if (dataIp.isBlank()) continue
                            val parsed = runCatching { InetAddress.getByName(dataIp) }.getOrNull() ?: continue
                            if (parsed is Inet4Address && isUsablePublicIp(parsed)) {
                                found.add(InetAddress.getByAddress(hostname, parsed.address))
                            }
                        }
                        if (found.isNotEmpty()) {
                            dnsCache[cacheKey] = CachedDnsEntry(found, System.currentTimeMillis())
                            return found
                        }
                    }
                }
            } catch (_: Exception) {
                // Try next DoH resolver
            }
        }
        return emptyList()
    }

    private fun createNetworkDns(network: Network?): Dns = object : Dns {
        override fun lookup(hostname: String): List<InetAddress> {
            val out = LinkedHashSet<InetAddress>()
            var sawDeadOverride = false

            try {
                val systemList = if (network != null) {
                    network.getAllByName(hostname).toList()
                } else {
                    Dns.SYSTEM.lookup(hostname)
                }
                for (addr in systemList) {
                    if (addr.hostAddress == DEAD_ISP_OVERRIDE_IP) {
                        sawDeadOverride = true
                    } else if (isUsablePublicIp(addr)) {
                        out.add(addr)
                    }
                }
            } catch (_: Exception) {
                // Fall back to network-bound DoH below
            }

            if (out.isEmpty() || sawDeadOverride) {
                for (dohAddr in resolveViaDoh(hostname, network)) {
                    out.add(dohAddr)
                }
            }

            if (out.isEmpty()) {
                throw UnknownHostException("Unable to resolve $hostname")
            }
            return out.toList()
        }
    }

    /**
     * Builds an OkHttpClient for server communication that binds DNS + sockets strictly
     * to [network] when supplied, enforces TLS, and blocks cleartext HTTP downgrades.
     */
    fun buildServerClient(
        network: Network? = null,
        socketFactory: SocketFactory? = null,
        connectTimeoutMs: Long = 5000L,
        readTimeoutMs: Long = 5000L,
        pingIntervalSec: Long = 0L
    ): OkHttpClient {
        val builder = OkHttpClient.Builder()
            .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS, ConnectionSpec.COMPATIBLE_TLS))
            .dns(createNetworkDns(network))
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
            .readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)

        val effectiveSocketFactory = network?.socketFactory ?: socketFactory
        if (effectiveSocketFactory != null) {
            builder.socketFactory(effectiveSocketFactory)
        }
        if (pingIntervalSec > 0L) {
            builder.pingInterval(pingIntervalSec, TimeUnit.SECONDS)
        }
        return builder.build()
    }
}
