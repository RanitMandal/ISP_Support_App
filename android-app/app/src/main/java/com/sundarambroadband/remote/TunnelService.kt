package com.sundarambroadband.remote

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.IBinder
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import java.security.KeyStore
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import kotlin.coroutines.resume

class TunnelService : Service() {

    companion object {
        const val ACTION_START = "com.sundarambroadband.remote.START_TUNNEL"
        const val ACTION_STOP = "com.sundarambroadband.remote.STOP_TUNNEL"
        const val ACTION_SEND_PHOTO = "com.sundarambroadband.remote.SEND_PHOTO"
        const val EXTRA_CODE = "code"
        const val EXTRA_COMPANY_NAME = "company_name"
        const val EXTRA_TECH_NAME = "tech_name"
        const val EXTRA_PHOTO_B64 = "photo_b64"
        const val EXTRA_PHOTO_CAPTION = "photo_caption"

        private const val CHANNEL_ID = "sundaram_remote_tunnel"
        private const val NOTIFICATION_ID = 4001
        private const val MAX_ROUTER_RESPONSE_BYTES = 10 * 1024 * 1024
        private val CODE_REGEX = Regex("^\\d{6}$")
    }

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private lateinit var connectivityManager: ConnectivityManager

    private var wifiCallback: ConnectivityManager.NetworkCallback? = null
    private var wifiMonitorCallback: ConnectivityManager.NetworkCallback? = null
    private var cellularCallback: ConnectivityManager.NetworkCallback? = null

    @Volatile
    private var activeCompanyName: String = "My Sundaram"

    @Volatile
    private var wifiClient: OkHttpClient? = null
    private var serverClient: OkHttpClient? = null
    private var webSocket: WebSocket? = null
    @Volatile
    private var currentWifiNet: Network? = null
    @Volatile
    private var lockedRouterIp: String = ""
    @Volatile
    private var lockedRouterPort: Int = 80
    @Volatile
    private var lockedRouterScheme: String = "http"
    private var connectJob: Job? = null
    private var stopping = false

    override fun onCreate() {
        super.onCreate()
        connectivityManager = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        createNotificationChannel()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopTunnel("Stopped by you")
                return START_NOT_STICKY
            }
            ACTION_START -> {
                val code = intent.getStringExtra(EXTRA_CODE)?.trim() ?: return START_NOT_STICKY
                if (!CODE_REGEX.matches(code)) return START_NOT_STICKY
                val companyName = intent.getStringExtra(EXTRA_COMPANY_NAME)?.takeIf { it.isNotBlank() }
                    ?: "Sundaram Broadband"
                val techDisplayName = intent.getStringExtra(EXTRA_TECH_NAME)?.trim().orEmpty()
                activeCompanyName = companyName
                promoteToForeground("Connecting to $companyName...")
                startTunnelFlow(code, companyName, techDisplayName)
            }
            ACTION_SEND_PHOTO -> {
                val b64 = intent.getStringExtra(EXTRA_PHOTO_B64)?.trim() ?: return START_NOT_STICKY
                val caption = intent.getStringExtra(EXTRA_PHOTO_CAPTION)?.trim().orEmpty()
                    .ifEmpty { "Router / ONU LED photo" }
                val payload = JSONObject()
                    .put("type", "router_photo")
                    .put("imageBase64", b64)
                    .put("caption", caption)
                    .toString()
                val sent = webSocket?.send(payload) == true
                if (sent) {
                    TunnelStateBus.update {
                        it.copy(
                            photosSent = it.photosSent + 1,
                            logs = (it.logs + ActivityEntry(nowTimeLabel(), "Sent $caption to support")).takeLast(50)
                        )
                    }
                }
            }
        }
        return START_NOT_STICKY
    }

    private fun startTunnelFlow(code: String, companyName: String, techDisplayName: String) {
        stopping = false
        connectJob?.cancel()
        TunnelStateBus.update {
            TunnelUiState(
                phase = TunnelPhase.CONNECTING,
                code = code,
                companyName = companyName,
                techDisplayName = techDisplayName,
                wifiName = NetworkUtils.getWifiDisplayName(this)
            )
        }

        connectJob = serviceScope.launch {
            // 1. Bind Wi-Fi network (works even when router has NO internet)
            val wifiNet = requestNetworkAsync(
                NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                    .build(),
                timeoutMs = 8000L,
                isWifi = true
            )

            if (wifiNet == null) {
                failConnection("Wi-Fi is not connected. Please connect to the router's Wi-Fi first.")
                return@launch
            }

            val gatewayIp = NetworkUtils.extractGatewayIp(this@TunnelService, connectivityManager, wifiNet)
            if (gatewayIp.isBlank() || !NetworkUtils.isPrivateLanIp(gatewayIp)) {
                failConnection("Could not detect a valid local router gateway IP.")
                return@launch
            }

            currentWifiNet = wifiNet
            lockedRouterIp = gatewayIp
            lockedRouterPort = 80
            lockedRouterScheme = "http"
            wifiClient = buildWifiClientForTarget(wifiNet, "http", gatewayIp)

            val radio = NetworkUtils.collectWifiRadioMetrics(this@TunnelService)
            val (_, packetLossPct) = NetworkUtils.measureGatewayLatencyAndLoss(wifiNet, gatewayIp)
            val secondaryRouters = NetworkUtils.discoverSecondaryRouters(wifiNet, gatewayIp)

            TunnelStateBus.update {
                it.copy(
                    routerIp = gatewayIp,
                    routerPort = 80,
                    routerScheme = "http",
                    secondaryRouters = secondaryRouters,
                    stepRouterReady = true
                )
            }

            // 2. Select Internet path: Wi-Fi when validated, otherwise wake/bind Cellular Mobile Data concurrently with Wi-Fi.
            var selectedInternetNet: Network? = null
            var internetPathLabel = "Wi-Fi"

            val wifiValidated = connectivityManager.getNetworkCapabilities(wifiNet)
                ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true

            if (wifiValidated && NetworkUtils.isLockedServerReachable(wifiNet)) {
                selectedInternetNet = wifiNet
                internetPathLabel = "Wi-Fi"
            } else {
                val cellNet = requestNetworkAsync(
                    NetworkRequest.Builder()
                        .addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
                        .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                        .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                        .build(),
                    timeoutMs = 10000L,
                    isWifi = false
                )

                if (cellNet != null && NetworkUtils.isLockedServerReachable(cellNet)) {
                    selectedInternetNet = cellNet
                    internetPathLabel = "Mobile data"
                } else if (!wifiValidated && NetworkUtils.isLockedServerReachable(wifiNet)) {
                    selectedInternetNet = wifiNet
                    internetPathLabel = "Wi-Fi"
                }
            }

            if (selectedInternetNet == null) {
                failConnection(
                    "Unable to reach $companyName support server. Please turn ON Mobile Data or check internet."
                )
                return@launch
            }

            TunnelStateBus.update {
                it.copy(internetPath = internetPathLabel, stepInternetReady = true)
            }

            // 3. Open TLS-enforced WebSocket Reverse Tunnel to the locked server domain (with network-bound DNS)
            serverClient = EndpointVault.buildServerClient(
                network = selectedInternetNet,
                connectTimeoutMs = 10000L,
                readTimeoutMs = 15000L,
                pingIntervalSec = 20L
            )

            openTunnelWebSocket(
                code = code,
                routerIp = gatewayIp,
                internetPath = internetPathLabel,
                radio = radio,
                packetLossPct = packetLossPct,
                secondaryRouters = secondaryRouters
            )
        }
    }

    private fun openTunnelWebSocket(
        code: String,
        routerIp: String,
        internetPath: String,
        radio: WifiRadioMetrics,
        packetLossPct: Int?,
        secondaryRouters: List<String>
    ) {
        val wsBase = EndpointVault.wssBaseUrl()
        val device = URLEncoder.encode(NetworkUtils.deviceDisplayName(), "UTF-8")
        val wifi = URLEncoder.encode(NetworkUtils.getWifiDisplayName(this), "UTF-8")
        val pathEnc = URLEncoder.encode(internetPath, "UTF-8")
        val qualityEnc = URLEncoder.encode(radio.quality, "UTF-8")
        val bandEnc = URLEncoder.encode(radio.bandLabel, "UTF-8")
        val secEnc = URLEncoder.encode(secondaryRouters.joinToString(","), "UTF-8")
        val fullWsUrl = buildString {
            append("$wsBase/ws/phone?code=$code&device=$device&wifi=$wifi&routerIp=$routerIp&path=$pathEnc")
            if (radio.rssiDbm != null) append("&rssi=${radio.rssiDbm}")
            if (radio.quality.isNotBlank()) append("&quality=$qualityEnc")
            if (radio.bandLabel.isNotBlank()) append("&band=$bandEnc")
            if (radio.linkSpeedMbps != null) append("&linkSpeed=${radio.linkSpeedMbps}")
            if (packetLossPct != null) append("&loss=$packetLossPct")
            if (secondaryRouters.isNotEmpty()) append("&secondaryRouters=$secEnc")
        }

        val request = Request.Builder().url(fullWsUrl).build()
        if (request.url.host != EndpointVault.serverHost()) {
            failConnection("Untrusted endpoint blocked.")
            return
        }

        webSocket = serverClient?.newWebSocket(request, object : WebSocketListener() {

            override fun onOpen(webSocket: WebSocket, response: Response) {
                promoteToForeground("Remote Router Login active ($internetPath)")
                registerWifiSwitchMonitor()
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handleServerMessage(webSocket, text)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (!stopping) {
                    finishFromRemote(reason.ifBlank { "Session closed" })
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (!stopping) {
                    failConnection("Tunnel disconnected. Please check Mobile Data or Wi-Fi.")
                }
            }
        })
    }

    private fun handleServerMessage(ws: WebSocket, text: String) {
        val json = try {
            JSONObject(text)
        } catch (_: Exception) {
            return
        }

        when (json.optString("type")) {
            "welcome" -> {
                val expiresAt = json.optLong("expiresAt", System.currentTimeMillis() + 30 * 60_000L)
                TunnelStateBus.update {
                    it.copy(
                        phase = TunnelPhase.ACTIVE,
                        stepServerReady = true,
                        expiresAtMs = expiresAt
                    )
                }
            }
            "activity_log" -> {
                val entryObj = json.optJSONObject("entry")
                val bytes = json.optLong("bytesUsed", TunnelStateBus.state.value.bytesUsed)
                if (entryObj != null) {
                    val entry = ActivityEntry(
                        timeLabel = entryObj.optString("timeLabel", nowTimeLabel()),
                        message = entryObj.optString("message", "")
                    )
                    TunnelStateBus.update {
                        it.copy(
                            bytesUsed = bytes,
                            logs = (it.logs + entry).takeLast(50)
                        )
                    }
                }
            }
            "http_request" -> {
                forwardHttpToRouter(ws, json)
            }
            "switch_router" -> {
                val nextIp = json.optString("routerIp", "").trim()
                val rawPort = json.optInt("routerPort", 80)
                val nextPort = if (rawPort in 1..65535) rawPort else 80
                val nextScheme = if (json.optString("routerScheme", "http").equals("https", ignoreCase = true)) {
                    "https"
                } else {
                    "http"
                }
                if (NetworkUtils.isPrivateLanIp(nextIp)) {
                    currentWifiNet?.let { wNet ->
                        wifiClient = buildWifiClientForTarget(wNet, nextScheme, nextIp)
                    }
                    lockedRouterIp = nextIp
                    lockedRouterPort = nextPort
                    lockedRouterScheme = nextScheme
                    val label = if (nextScheme == "http" && nextPort == 80) {
                        nextIp
                    } else {
                        "$nextScheme://$nextIp:$nextPort"
                    }
                    TunnelStateBus.update {
                        it.copy(
                            routerIp = nextIp,
                            routerPort = nextPort,
                            routerScheme = nextScheme,
                            logs = (it.logs + ActivityEntry(nowTimeLabel(), "Target switched to $label")).takeLast(50)
                        )
                    }
                }
            }
            "session_extended" -> {
                val nextExpiry = json.optLong("expiresAt", TunnelStateBus.state.value.expiresAtMs)
                if (nextExpiry > 0L) {
                    TunnelStateBus.update {
                        it.copy(expiresAtMs = nextExpiry)
                    }
                }
            }
            "session_ended" -> {
                val reason = json.optString("reason", "Session ended")
                finishFromRemote(reason)
            }
        }
    }

    private fun isSafeRelativePath(path: String): Boolean {
        if (!path.startsWith("/")) return false
        if (path.startsWith("//")) return false
        if (path.contains("://") || path.contains("\\")) return false
        if (path.contains("..")) return false
        return path.none { it.code < 0x20 || it.code == 0x7F }
    }

    private fun forwardHttpToRouter(ws: WebSocket, reqJson: JSONObject) {
        val client = wifiClient ?: return
        val reqId = reqJson.optString("reqId")
        val method = reqJson.optString("method", "GET").uppercase(Locale.US)
        val rawPath = reqJson.optString("path", "/")
        val bodyB64 = reqJson.optString("bodyBase64", "")
        val headersJson = reqJson.optJSONObject("headers")

        // Strict private-LAN IP & path-safety validation
        val targetIp = lockedRouterIp
        val targetPort = lockedRouterPort
        val targetScheme = lockedRouterScheme
        if (!NetworkUtils.isPrivateLanIp(targetIp)) return
        val safePath = if (rawPath.startsWith("/")) rawPath else "/$rawPath"
        if (!isSafeRelativePath(safePath)) {
            sendErrorResponse(ws, reqId, 400, "Blocked invalid router path")
            return
        }

        val parsedTarget = "$targetScheme://$targetIp:$targetPort$safePath".toHttpUrlOrNull()
        if (parsedTarget == null ||
            parsedTarget.host != targetIp ||
            parsedTarget.username.isNotEmpty() ||
            parsedTarget.password.isNotEmpty()
        ) {
            sendErrorResponse(ws, reqId, 400, "Blocked untrusted target host")
            return
        }

        val allowedMethods = setOf("GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS")
        if (method !in allowedMethods) {
            sendErrorResponse(ws, reqId, 405, "Method not allowed")
            return
        }

        val reqBuilder = Request.Builder().url(parsedTarget)
        val canonicalHeaders = linkedMapOf<String, String>()
        var requestContentType = ""

        try {
            if (headersJson != null) {
                val keys = headersJson.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val lower = k.lowercase(Locale.US)
                    if (lower == "content-type") {
                        requestContentType = headersJson.optString(k, "").trim()
                        continue
                    }
                    if (lower in setOf(
                            "host", "content-length", "accept-encoding",
                            "connection", "transfer-encoding", "te", "upgrade",
                            "keep-alive", "proxy-connection"
                        )
                    ) {
                        continue
                    }
                    val canonicalName = canonicalHttpHeaderName(lower)
                    val valStr = headersJson.optString(k, "")
                    canonicalHeaders[canonicalName] = valStr
                    reqBuilder.header(canonicalName, valStr)
                }
            }

            val reqBytes = if (bodyB64.isNotEmpty()) Base64.decode(bodyB64, Base64.DEFAULT) else ByteArray(0)
            if (method != "GET" && method != "HEAD") {
                val contentType = requestContentType.takeIf { it.isNotBlank() }
                if (contentType != null) canonicalHeaders["Content-Type"] = contentType
                reqBuilder.method(method, reqBytes.toRequestBody(contentType?.toMediaTypeOrNull()))
            } else {
                reqBuilder.method(method, null)
            }

            val builtRequest = reqBuilder
                .header("Connection", "close")
                .header("Accept-Encoding", "identity")
                .build()
            val maxAttempts = if (method in setOf("GET", "HEAD", "OPTIONS")) 3 else 1
            enqueueRouterCallWithRetry(
                client = client,
                request = builtRequest,
                ws = ws,
                reqId = reqId,
                targetScheme = targetScheme,
                targetIp = targetIp,
                targetPort = targetPort,
                method = method,
                safePath = safePath,
                canonicalHeaders = canonicalHeaders,
                reqBytes = reqBytes,
                attemptsRemaining = maxAttempts
            )
        } catch (_: IllegalArgumentException) {
            sendErrorResponse(ws, reqId, 400, "Blocked malformed request header")
        }
    }

    private fun canonicalHttpHeaderName(lowerName: String): String = when (lowerName) {
        "accept" -> "Accept"
        "accept-language" -> "Accept-Language"
        "authorization" -> "Authorization"
        "cache-control" -> "Cache-Control"
        "content-type" -> "Content-Type"
        "cookie" -> "Cookie"
        "origin" -> "Origin"
        "pragma" -> "Pragma"
        "range" -> "Range"
        "referer" -> "Referer"
        "user-agent" -> "User-Agent"
        "x-requested-with" -> "X-Requested-With"
        else -> lowerName.split('-').joinToString("-") { part ->
            part.replaceFirstChar { c -> if (c.isLowerCase()) c.titlecase(Locale.US) else c.toString() }
        }
    }

    private fun sendRouterHttpResponse(
        ws: WebSocket,
        reqId: String,
        status: Int,
        resHeaders: JSONObject,
        resBytes: ByteArray,
        reqSize: Int
    ) {
        val resJson = JSONObject().apply {
            put("type", "http_response")
            put("reqId", reqId)
            put("status", status)
            put("headers", resHeaders)
            put("bodyBase64", Base64.encodeToString(resBytes, Base64.NO_WRAP))
        }
        ws.send(resJson.toString())
        TunnelStateBus.update {
            it.copy(bytesUsed = it.bytesUsed + reqSize + resBytes.size)
        }
    }

    private fun minimalFallbackHeaders(canonicalHeaders: Map<String, String>): Map<String, String> {
        val out = linkedMapOf<String, String>()
        val keep = setOf("Accept", "Content-Type", "Referer", "Origin", "User-Agent", "Authorization", "X-Requested-With")
        for ((k, v) in canonicalHeaders) {
            if (k == "Cookie") {
                val nonEmptyCookies = v.split(';')
                    .map { it.trim() }
                    .filter { part ->
                        val eq = part.indexOf('=')
                        eq > 0 && part.substring(eq + 1).isNotBlank()
                    }
                    .joinToString("; ")
                if (nonEmptyCookies.isNotEmpty()) out["Cookie"] = nonEmptyCookies
            } else if (k in keep) {
                out[k] = v
            }
        }
        return out
    }

    private fun tryRawHttpFallbackOrError(
        ws: WebSocket,
        reqId: String,
        targetScheme: String,
        targetIp: String,
        targetPort: Int,
        method: String,
        safePath: String,
        canonicalHeaders: Map<String, String>,
        reqBytes: ByteArray,
        originalError: Exception
    ) {
        val wNet = currentWifiNet
        var fallbackErrMsg = ""
        if (targetScheme == "http" && wNet != null && !stopping) {
            try {
                val rawResp = rawHttpFallbackOverWifi(
                    wifiNet = wNet,
                    targetIp = targetIp,
                    targetPort = targetPort,
                    method = method,
                    safePath = safePath,
                    canonicalHeaders = canonicalHeaders,
                    reqBytes = reqBytes
                )
                sendRouterHttpResponse(ws, reqId, rawResp.first, rawResp.second, rawResp.third, reqBytes.size)
                return
            } catch (firstErr: Exception) {
                fallbackErrMsg = firstErr.message ?: firstErr.javaClass.simpleName
                if (fallbackErrMsg.contains("echoed", ignoreCase = true) ||
                    fallbackErrMsg.contains("Empty", ignoreCase = true)
                ) {
                    try {
                        val rawRetry = rawHttpFallbackOverWifi(
                            wifiNet = wNet,
                            targetIp = targetIp,
                            targetPort = targetPort,
                            method = method,
                            safePath = safePath,
                            canonicalHeaders = minimalFallbackHeaders(canonicalHeaders),
                            reqBytes = reqBytes
                        )
                        sendRouterHttpResponse(ws, reqId, rawRetry.first, rawRetry.second, rawRetry.third, reqBytes.size)
                        return
                    } catch (retryErr: Exception) {
                        fallbackErrMsg = retryErr.message ?: retryErr.javaClass.simpleName
                    }
                }
            }
        }
        val detail = if (fallbackErrMsg.isNotBlank()) " [raw: $fallbackErrMsg]" else ""
        sendErrorResponse(
            ws,
            reqId,
            502,
            "Router unreachable ($targetIp): ${originalError.message ?: originalError.javaClass.simpleName}$detail"
        )
    }

    private fun decodeChunkedHttpBody(raw: ByteArray, startOffset: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        var pos = startOffset
        try {
            while (pos < raw.size) {
                var lineEnd = pos
                while (lineEnd < raw.size && raw[lineEnd] != '\n'.code.toByte()) {
                    lineEnd++
                }
                val sizeLine = String(raw, pos, lineEnd - pos, Charsets.ISO_8859_1)
                    .substringBefore(';')
                    .trim()
                if (sizeLine.isEmpty()) {
                    pos = lineEnd + 1
                    continue
                }
                val chunkSize = sizeLine.toInt(16)
                pos = if (lineEnd < raw.size) lineEnd + 1 else raw.size
                if (chunkSize <= 0) break
                val copyLen = minOf(chunkSize, raw.size - pos)
                if (copyLen <= 0) break
                out.write(raw, pos, copyLen)
                pos += copyLen
                if (pos < raw.size && raw[pos] == '\r'.code.toByte()) pos++
                if (pos < raw.size && raw[pos] == '\n'.code.toByte()) pos++
            }
            return out.toByteArray()
        } catch (_: Exception) {
            return raw.copyOfRange(startOffset, raw.size)
        }
    }

    private fun rawHttpFallbackOverWifi(
        wifiNet: Network,
        targetIp: String,
        targetPort: Int,
        method: String,
        safePath: String,
        canonicalHeaders: Map<String, String>,
        reqBytes: ByteArray
    ): Triple<Int, JSONObject, ByteArray> {
        if (!NetworkUtils.isPrivateLanIp(targetIp)) {
            throw IOException("Refusing non-LAN IP")
        }
        wifiNet.socketFactory.createSocket().use { sock ->
            sock.soTimeout = 15000
            sock.connect(java.net.InetSocketAddress(targetIp, targetPort), 8000)

            val out = sock.getOutputStream()
            val cleanPath = safePath.replace(Regex("[\\r\\n\\u0000]"), "")
            val hostVal = if (targetPort == 80) targetIp else "$targetIp:$targetPort"
            val reqHead = StringBuilder()
            reqHead.append("$method $cleanPath HTTP/1.0\r\n")
            reqHead.append("Host: $hostVal\r\n")
            for ((name, value) in canonicalHeaders) {
                val safeName = name.replace(Regex("[^!#$%&'*+\\-.^_`|~0-9A-Za-z]"), "")
                val safeVal = value.replace(Regex("[\\r\\n\\u0000]"), "")
                if (safeName.isNotEmpty() &&
                    !safeName.equals("Host", true) &&
                    !safeName.equals("Connection", true) &&
                    !safeName.equals("Accept-Encoding", true) &&
                    !safeName.equals("Content-Length", true)
                ) {
                    reqHead.append("$safeName: $safeVal\r\n")
                }
            }
            if (method != "GET" && method != "HEAD") {
                reqHead.append("Content-Length: ${reqBytes.size}\r\n")
            }
            reqHead.append("Accept-Encoding: identity\r\n")
            reqHead.append("Connection: close\r\n\r\n")

            out.write(reqHead.toString().toByteArray(Charsets.ISO_8859_1))
            if (reqBytes.isNotEmpty() && method != "GET" && method != "HEAD") {
                out.write(reqBytes)
            }
            out.flush()

            val input = sock.getInputStream()
            val baos = java.io.ByteArrayOutputStream()
            val buf = ByteArray(8192)
            var total = 0
            var headersParsed = false
            var headerStartOffset = 0
            var bodyStartOffset = 0
            var expectedContentLen = -1
            var isChunked = false
            var parsedHeaderLines: List<String> = emptyList()
            val tailWindow = ByteArray(10)
            var tailLen = 0

            while (total < MAX_ROUTER_RESPONSE_BYTES) {
                val n = try {
                    input.read(buf, 0, minOf(buf.size, MAX_ROUTER_RESPONSE_BYTES - total))
                } catch (_: java.net.SocketTimeoutException) {
                    break
                }
                if (n <= 0) break
                baos.write(buf, 0, n)
                total += n

                val keep = minOf(10, tailLen + n)
                val combinedTail = ByteArray(tailLen + n)
                System.arraycopy(tailWindow, 0, combinedTail, 0, tailLen)
                System.arraycopy(buf, 0, combinedTail, tailLen, n)
                System.arraycopy(combinedTail, combinedTail.size - keep, tailWindow, 0, keep)
                tailLen = keep

                if (!headersParsed) {
                    val snapshot = baos.toByteArray()
                    val asLatin = String(snapshot, Charsets.ISO_8859_1)
                    val trimmedStart = asLatin.indexOfFirst { it != '\r' && it != '\n' && it != ' ' }.coerceAtLeast(0)
                    if (asLatin.startsWith("HTTP/", trimmedStart, ignoreCase = true)) {
                        var sepIdx = asLatin.indexOf("\r\n\r\n", trimmedStart)
                        var sepLen = 4
                        val lfSep = asLatin.indexOf("\n\n", trimmedStart)
                        if (lfSep >= 0 && (sepIdx < 0 || lfSep < sepIdx)) {
                            sepIdx = lfSep
                            sepLen = 2
                        }
                        if (sepIdx >= 0) {
                            headersParsed = true
                            headerStartOffset = trimmedStart
                            bodyStartOffset = sepIdx + sepLen
                            parsedHeaderLines = asLatin.substring(headerStartOffset, sepIdx).split(Regex("\\r?\\n"))
                            for (i in 1 until parsedHeaderLines.size) {
                                val line = parsedHeaderLines[i]
                                val colon = line.indexOf(':')
                                if (colon <= 0) continue
                                val hName = line.substring(0, colon).trim().lowercase(Locale.US)
                                val hVal = line.substring(colon + 1).trim()
                                if (hName == "content-length") {
                                    expectedContentLen = hVal.toIntOrNull()?.takeIf { it >= 0 } ?: -1
                                } else if (hName == "transfer-encoding" && hVal.contains("chunked", ignoreCase = true)) {
                                    isChunked = true
                                }
                            }
                        }
                    } else if (trimmedStart < asLatin.length && asLatin.length - trimmedStart > 16) {
                        val preview = asLatin.substring(trimmedStart).trimStart()
                        if (preview.startsWith("cookie ", ignoreCase = true)) {
                            throw IOException("Router echoed raw headers without HTTP response")
                        }
                    }
                }

                if (headersParsed) {
                    if (expectedContentLen >= 0 && total >= bodyStartOffset + expectedContentLen) {
                        break
                    }
                    if (isChunked && tailLen >= 5) {
                        val tailStr = String(tailWindow, 0, tailLen, Charsets.ISO_8859_1)
                        if (tailStr.endsWith("0\r\n\r\n") || tailStr.endsWith("0\n\n")) {
                            break
                        }
                    }
                }
            }

            val raw = baos.toByteArray()
            if (raw.isEmpty()) throw IOException("Empty raw response from router")

            if (!headersParsed) {
                val asLatin = String(raw, Charsets.ISO_8859_1)
                val trimmedStart = asLatin.indexOfFirst { it != '\r' && it != '\n' && it != ' ' }.coerceAtLeast(0)
                if (!asLatin.startsWith("HTTP/", trimmedStart, ignoreCase = true)) {
                    val preview = asLatin.substring(trimmedStart).trimStart()
                    if (preview.startsWith("cookie ", ignoreCase = true)) {
                        throw IOException("Router echoed raw headers without HTTP response")
                    }
                    val bodySlice = if (trimmedStart > 0) raw.copyOfRange(trimmedStart, raw.size) else raw
                    val guessedCt = if (preview.startsWith("<")) {
                        "text/html; charset=utf-8"
                    } else {
                        "application/octet-stream"
                    }
                    return Triple(200, JSONObject().put("content-type", guessedCt), bodySlice)
                }
                val lines = asLatin.substring(trimmedStart).split(Regex("\\r?\\n"))
                val statusMatch = Regex("^HTTP/\\d\\.\\d\\s+(\\d{3})").find(lines.firstOrNull().orEmpty())
                val status = statusMatch?.groupValues?.getOrNull(1)?.toIntOrNull() ?: 200
                return Triple(status, JSONObject(), ByteArray(0))
            }

            val statusMatch = Regex("^HTTP/\\d\\.\\d\\s+(\\d{3})").find(parsedHeaderLines.firstOrNull().orEmpty())
            val status = statusMatch?.groupValues?.getOrNull(1)?.toIntOrNull() ?: 200
            val resHeaders = JSONObject()
            val cookieArr = JSONArray()
            for (i in 1 until parsedHeaderLines.size) {
                val line = parsedHeaderLines[i]
                val colon = line.indexOf(':')
                if (colon <= 0) continue
                val name = line.substring(0, colon).trim().lowercase(Locale.US)
                val value = line.substring(colon + 1).trim()
                if (name in setOf("content-encoding", "content-length", "transfer-encoding", "connection")) continue
                if (name == "set-cookie") {
                    cookieArr.put(value)
                } else {
                    resHeaders.put(name, value)
                }
            }
            if (cookieArr.length() > 0) {
                resHeaders.put("set-cookie", cookieArr)
            }
            val bodyBytes = when {
                expectedContentLen >= 0 -> raw.copyOfRange(bodyStartOffset, minOf(raw.size, bodyStartOffset + expectedContentLen))
                isChunked -> decodeChunkedHttpBody(raw, bodyStartOffset)
                else -> raw.copyOfRange(bodyStartOffset, raw.size)
            }
            return Triple(status, resHeaders, bodyBytes)
        }
    }

    private fun enqueueRouterCallWithRetry(
        client: OkHttpClient,
        request: Request,
        ws: WebSocket,
        reqId: String,
        targetScheme: String,
        targetIp: String,
        targetPort: Int,
        method: String,
        safePath: String,
        canonicalHeaders: Map<String, String>,
        reqBytes: ByteArray,
        attemptsRemaining: Int
    ) {
        client.newCall(request).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (attemptsRemaining > 1 && !stopping) {
                    serviceScope.launch {
                        kotlinx.coroutines.delay(120L)
                        enqueueRouterCallWithRetry(
                            client = client,
                            request = request,
                            ws = ws,
                            reqId = reqId,
                            targetScheme = targetScheme,
                            targetIp = targetIp,
                            targetPort = targetPort,
                            method = method,
                            safePath = safePath,
                            canonicalHeaders = canonicalHeaders,
                            reqBytes = reqBytes,
                            attemptsRemaining = attemptsRemaining - 1
                        )
                    }
                    return
                }
                tryRawHttpFallbackOrError(
                    ws = ws,
                    reqId = reqId,
                    targetScheme = targetScheme,
                    targetIp = targetIp,
                    targetPort = targetPort,
                    method = method,
                    safePath = safePath,
                    canonicalHeaders = canonicalHeaders,
                    reqBytes = reqBytes,
                    originalError = e
                )
            }

            override fun onResponse(call: Call, response: Response) {
                try {
                    response.use { resp ->
                        val source = resp.body?.source()
                        val resBytes = if (source != null) {
                            try {
                                source.request(MAX_ROUTER_RESPONSE_BYTES.toLong() + 1L)
                            } catch (readErr: IOException) {
                                // Some embedded TP-Link/Mercusys httpd daemons close TCP right after body write
                                if (source.buffer.size <= 0L) {
                                    throw readErr
                                }
                            }
                            source.buffer.readByteArray(
                                minOf(source.buffer.size, MAX_ROUTER_RESPONSE_BYTES.toLong())
                            )
                        } else {
                            ByteArray(0)
                        }

                        val resHeaders = JSONObject()
                        for ((k, values) in resp.headers.toMultimap()) {
                            val lower = k.lowercase(Locale.US)
                            if (lower in setOf("content-encoding", "content-length", "transfer-encoding")) continue
                            if (values.size > 1 || lower == "set-cookie") {
                                val arr = JSONArray()
                                values.forEach { arr.put(it) }
                                resHeaders.put(k, arr)
                            } else if (values.isNotEmpty()) {
                                resHeaders.put(k, values.first())
                            }
                        }

                        sendRouterHttpResponse(ws, reqId, resp.code, resHeaders, resBytes, reqBytes.size)
                    }
                } catch (e: IOException) {
                    if (attemptsRemaining > 1 && !stopping) {
                        serviceScope.launch {
                            kotlinx.coroutines.delay(120L)
                            enqueueRouterCallWithRetry(
                                client = client,
                                request = request,
                                ws = ws,
                                reqId = reqId,
                                targetScheme = targetScheme,
                                targetIp = targetIp,
                                targetPort = targetPort,
                                method = method,
                                safePath = safePath,
                                canonicalHeaders = canonicalHeaders,
                                reqBytes = reqBytes,
                                attemptsRemaining = attemptsRemaining - 1
                            )
                        }
                        return
                    }
                    tryRawHttpFallbackOrError(
                        ws = ws,
                        reqId = reqId,
                        targetScheme = targetScheme,
                        targetIp = targetIp,
                        targetPort = targetPort,
                        method = method,
                        safePath = safePath,
                        canonicalHeaders = canonicalHeaders,
                        reqBytes = reqBytes,
                        originalError = e
                    )
                } catch (e: Exception) {
                    sendErrorResponse(ws, reqId, 502, "Router proxy error ($targetIp): ${e.javaClass.simpleName}")
                }
            }
        })
    }

    private fun sendErrorResponse(ws: WebSocket, reqId: String, status: Int, msg: String) {
        val errRes = JSONObject().apply {
            put("type", "http_response")
            put("reqId", reqId)
            put("status", status)
            put("headers", JSONObject().put("content-type", "text/plain"))
            put("bodyBase64", Base64.encodeToString(msg.toByteArray(), Base64.NO_WRAP))
        }
        ws.send(errRes.toString())
    }

    private suspend fun requestNetworkAsync(
        request: NetworkRequest,
        timeoutMs: Long,
        isWifi: Boolean
    ): Network? = withTimeoutOrNull(timeoutMs) {
        suspendCancellableCoroutine { cont ->
            val callback = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    if (cont.isActive) cont.resume(network)
                }

                override fun onUnavailable() {
                    if (cont.isActive) cont.resume(null)
                }
            }

            if (isWifi) {
                wifiCallback?.let { runCatching { connectivityManager.unregisterNetworkCallback(it) } }
                wifiCallback = callback
            } else {
                cellularCallback?.let { runCatching { connectivityManager.unregisterNetworkCallback(it) } }
                cellularCallback = callback
            }

            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    connectivityManager.requestNetwork(request, callback, timeoutMs.toInt())
                } else {
                    connectivityManager.requestNetwork(request, callback)
                }
            } catch (_: Exception) {
                if (cont.isActive) cont.resume(null)
            }
        }
    }

    private fun failConnection(reason: String) {
        cleanupResources()
        TunnelStateBus.update {
            it.copy(phase = TunnelPhase.ERROR, finishReason = reason)
        }
        stopForegroundCompat()
        stopSelf()
    }

    private fun finishFromRemote(reason: String) {
        stopping = true
        cleanupResources()
        TunnelStateBus.update {
            it.copy(phase = TunnelPhase.FINISHED, finishReason = reason)
        }
        stopForegroundCompat()
        stopSelf()
    }

    private fun stopTunnel(reason: String) {
        stopping = true
        try {
            webSocket?.send(JSONObject().put("type", "stop_by_customer").toString())
        } catch (_: Exception) {
        }
        cleanupResources()
        TunnelStateBus.update {
            it.copy(phase = TunnelPhase.FINISHED, finishReason = reason)
        }
        stopForegroundCompat()
        stopSelf()
    }

    private fun buildWifiClientForTarget(
        wifiNet: Network,
        scheme: String,
        expectedHost: String
    ): OkHttpClient {
        val routerDispatcher = Dispatcher().apply {
            maxRequests = 16
            maxRequestsPerHost = 4
        }
        val builder = OkHttpClient.Builder()
            .socketFactory(wifiNet.socketFactory)
            .connectionPool(ConnectionPool(0, 1, TimeUnit.MILLISECONDS))
            .dispatcher(routerDispatcher)
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(18, TimeUnit.SECONDS)

        if (scheme == "https" && NetworkUtils.isPrivateLanIp(expectedHost)) {
            val defaultTmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply {
                init(null as KeyStore?)
            }
            val defaultTm = defaultTmf.trustManagers.filterIsInstance<X509TrustManager>().firstOrNull()
            val lanTrustManager = object : X509TrustManager {
                override fun checkClientTrusted(chain: Array<X509Certificate>?, authType: String?) {
                    defaultTm?.checkClientTrusted(chain, authType)
                        ?: throw CertificateException("Client cert validation unsupported")
                }

                override fun checkServerTrusted(chain: Array<X509Certificate>?, authType: String?) {
                    if (chain.isNullOrEmpty() || authType.isNullOrBlank()) {
                        throw CertificateException("Missing LAN certificate chain")
                    }
                    if (!NetworkUtils.isPrivateLanIp(expectedHost)) {
                        throw CertificateException("Refusing custom TLS trust outside RFC1918 LAN")
                    }
                    if (chain.size == 1) {
                        chain[0].verify(chain[0].publicKey)
                    } else if (defaultTm != null) {
                        defaultTm.checkServerTrusted(chain, authType)
                    } else {
                        throw CertificateException("Unable to validate router certificate chain")
                    }
                }

                override fun getAcceptedIssuers(): Array<X509Certificate> =
                    defaultTm?.acceptedIssuers ?: emptyArray()
            }
            val sslCtx = SSLContext.getInstance("TLS")
            sslCtx.init(null, arrayOf<TrustManager>(lanTrustManager), SecureRandom())
            builder.sslSocketFactory(sslCtx.socketFactory, lanTrustManager)
            builder.hostnameVerifier(HostnameVerifier { hostname, _ ->
                hostname == expectedHost && NetworkUtils.isPrivateLanIp(hostname)
            })
        }
        return builder.build()
    }

    private fun registerWifiSwitchMonitor() {
        wifiMonitorCallback?.let { runCatching { connectivityManager.unregisterNetworkCallback(it) } }
        val req = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            .build()
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                if (stopping || network == currentWifiNet) return
                serviceScope.launch {
                    val newGateway = NetworkUtils.extractGatewayIp(this@TunnelService, connectivityManager, network)
                    if (newGateway.isBlank() || !NetworkUtils.isPrivateLanIp(newGateway)) return@launch
                    currentWifiNet = network
                    lockedRouterIp = newGateway
                    lockedRouterPort = 80
                    lockedRouterScheme = "http"
                    wifiClient = buildWifiClientForTarget(network, "http", newGateway)

                    val wifiName = NetworkUtils.getWifiDisplayName(this@TunnelService)
                    val radio = NetworkUtils.collectWifiRadioMetrics(this@TunnelService)
                    val secRouters = NetworkUtils.discoverSecondaryRouters(network, newGateway)

                    val meta = JSONObject().apply {
                        put("routerIp", newGateway)
                        put("routerPort", 80)
                        put("routerScheme", "http")
                        put("wifiName", wifiName)
                        put("secondaryRouters", JSONArray(secRouters))
                        if (radio.rssiDbm != null) put("signalDbm", radio.rssiDbm)
                        if (radio.quality.isNotBlank()) put("signalQuality", radio.quality)
                        if (radio.bandLabel.isNotBlank()) put("bandLabel", radio.bandLabel)
                        if (radio.linkSpeedMbps != null) put("linkSpeedMbps", radio.linkSpeedMbps)
                    }
                    webSocket?.send(JSONObject().put("type", "meta_update").put("meta", meta).toString())

                    TunnelStateBus.update {
                        it.copy(
                            routerIp = newGateway,
                            routerPort = 80,
                            routerScheme = "http",
                            wifiName = wifiName,
                            secondaryRouters = secRouters,
                            logs = (it.logs + ActivityEntry(nowTimeLabel(), "Switched Wi-Fi to $wifiName ($newGateway)")).takeLast(50)
                        )
                    }
                }
            }
        }
        wifiMonitorCallback = cb
        runCatching { connectivityManager.registerNetworkCallback(req, cb) }
    }

    private fun cleanupResources() {
        connectJob?.cancel()
        connectJob = null
        runCatching { webSocket?.close(1000, "Stopped") }
        webSocket = null
        wifiMonitorCallback?.let { runCatching { connectivityManager.unregisterNetworkCallback(it) } }
        wifiMonitorCallback = null
        wifiCallback?.let { runCatching { connectivityManager.unregisterNetworkCallback(it) } }
        wifiCallback = null
        cellularCallback?.let { runCatching { connectivityManager.unregisterNetworkCallback(it) } }
        cellularCallback = null
        currentWifiNet = null
    }

    private fun promoteToForeground(statusText: String) {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, TunnelService::class.java).apply { action = ACTION_STOP },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("$activeCompanyName Support")
            .setContentText(statusText)
            .setSmallIcon(R.drawable.ic_app_logo)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .addAction(0, "Stop", stopIntent)
            .build()

        val fgType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgType)
    }

    private fun stopForegroundCompat() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Remote Router Support",
                NotificationManager.IMPORTANCE_LOW
            )
            val manager = getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(channel)
        }
    }

    private fun nowTimeLabel(): String =
        SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date())

    override fun onTimeout(startId: Int, fgsType: Int) {
        stopTunnel("Session timed out by system")
    }

    override fun onDestroy() {
        cleanupResources()
        serviceScope.cancel()
        super.onDestroy()
    }
}
