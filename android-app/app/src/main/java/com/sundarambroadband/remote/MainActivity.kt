package com.sundarambroadband.remote

import android.Manifest
import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.Editable
import android.text.TextWatcher
import android.util.Base64
import android.view.KeyEvent
import android.view.LayoutInflater
import android.view.View
import android.widget.ArrayAdapter
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.google.android.material.button.MaterialButton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URLEncoder
import java.util.Locale

class MainActivity : AppCompatActivity() {

    private val defaultHttpClient by lazy { EndpointVault.buildServerClient() }
    private val connectivityManager by lazy {
        getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    }

    private lateinit var layoutHome: View
    private lateinit var layoutConnecting: View
    private lateinit var layoutActive: View
    private lateinit var layoutFinished: View

    private lateinit var tvDualNetGateStatus: TextView
    private lateinit var layoutDualNetActions: View
    private lateinit var btnFixInternetPanel: MaterialButton
    private lateinit var btnRetryDualNet: MaterialButton
    private lateinit var btnStartRemoteLogin: MaterialButton

    private lateinit var ivHomeLogo: ImageView
    private lateinit var tvServerHint: TextView
    private lateinit var btnLangToggle: TextView
    private lateinit var cardServerConnection: View
    private lateinit var viewServerStatusDot: View
    private lateinit var tvServerConnTitle: TextView
    private lateinit var tvServerConnSub: TextView
    private lateinit var tvServerConnBadge: TextView
    private lateinit var chipRouterReady: TextView
    private lateinit var chipCloudReady: TextView

    private lateinit var cardNoticeBanner: View
    private lateinit var tvNoticeBannerText: TextView
    private lateinit var cardAppUpdateBanner: View
    private lateinit var tvAppUpdateText: TextView
    private lateinit var tvHeroTitle: TextView
    private lateinit var tvHeroDesc: TextView
    private lateinit var tvDiagTitle: TextView
    private lateinit var btnRefreshDiagnostics: TextView
    private lateinit var tvLabelServerStatus: TextView
    private lateinit var tvServerRowStatus: TextView
    private lateinit var tvLabelWifiNetwork: TextView
    private lateinit var tvLabelWifiSignal: TextView
    private lateinit var tvSignalBand: TextView
    private lateinit var tvLabelGateway: TextView
    private lateinit var tvLabelPing: TextView
    private lateinit var tvLabelPacketLoss: TextView
    private lateinit var tvPacketLoss: TextView
    private lateinit var tvLabelMobileData: TextView
    private lateinit var tvLabelInternetPath: TextView

    private lateinit var tvToolsTitle: TextView
    private lateinit var btnToolSpeedtest: View
    private lateinit var btnToolSelfcare: View
    private lateinit var btnToolTroubleshooter: View
    private lateinit var btnToolMoreServices: View
    private lateinit var btnToolWhatsapp: View
    private lateinit var btnToolCall: View
    private lateinit var tvTileSpeedTitle: TextView
    private lateinit var tvTileSelfcareTitle: TextView
    private lateinit var tvTileFixTitle: TextView
    private lateinit var tvTileMoreTitle: TextView
    private lateinit var tvToolWhatsappLabel: TextView
    private lateinit var tvToolCallLabel: TextView
    private lateinit var tvFooterTip: TextView
    private lateinit var btnPrivacyHome: TextView

    private lateinit var tvWifiName: TextView
    private lateinit var tvRouterGateway: TextView
    private lateinit var tvGatewayPing: TextView
    private lateinit var tvMobileDataStatus: TextView
    private lateinit var tvInternetMode: TextView

    private lateinit var ivConnectingLogo: ImageView
    private lateinit var tvConnectingBrand: TextView
    private lateinit var tvStepRouter: TextView
    private lateinit var tvStepInternet: TextView
    private lateinit var tvStepServer: TextView

    private lateinit var ivActiveBrandLogo: ImageView
    private lateinit var tvActiveBrandTitle: TextView
    private lateinit var tvActiveConnectedBy: TextView
    private lateinit var tvTimerRemaining: TextView
    private lateinit var tvActivePath: TextView
    private lateinit var tvActiveBytes: TextView
    private lateinit var llActivityLog: LinearLayout
    private lateinit var btnSendRouterPhoto: MaterialButton
    private lateinit var tvPhotoHint: TextView
    private lateinit var btnStopNow: MaterialButton

    private lateinit var tvFinishReason: TextView
    private lateinit var llFinishedLogs: LinearLayout

    private var latestDiagnostics: DiagnosticsSnapshot? = null
    private var currentLang: String = AppStrings.LANG_EN
    private var pendingDeepLinkCode: String? = null
    private var appConfigFetchedOnce: Boolean = false
    private var dotPulseAnimator: ObjectAnimator? = null
    private var availableUpdateUrl: String = ""
    private var availableUpdateName: String = ""
    private var cachedBrandBitmap: Bitmap? = null

    private var brandCompanyName: String = "Sundaram Broadband"
    private var brandSupportPhone: String = "+919932978787"
    private var brandSupportWhatsapp: String = "919932978787"
    private var brandSpeedtestUrl: String = "https://sundaram.speedtestcustom.com/"
    private var brandSelfcareUrl: String = "https://selfcare.sundarambroadband.co.in"
    private var brandPlansUrl: String = "https://sundarambroadband.co.in/plans.html"
    private var brandTvOttUrl: String = "https://sundarambroadband.co.in/tv.html"
    private var brandNoticeBanner: String = ""

    @Volatile
    private var heldCellularNetwork: Network? = null
    private var dualCellCallback: ConnectivityManager.NetworkCallback? = null
    private var dualWifiCallback: ConnectivityManager.NetworkCallback? = null
    private var dualRefreshJob: Job? = null
    private var heartbeatJob: Job? = null

    private val locationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        refreshDiagnostics()
    }

    private val notifPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* Notification permission is optional for foreground service operation */ }

    private val cameraPreviewLauncher = registerForActivityResult(
        ActivityResultContracts.TakePicturePreview()
    ) { bitmap ->
        if (bitmap != null) {
            uploadRouterBitmap(bitmap, "Router / ONU Camera Photo")
        }
    }

    private val galleryPickerLauncher = registerForActivityResult(
        ActivityResultContracts.GetContent()
    ) { uri ->
        if (uri != null) {
            decodeAndUploadRouterUri(uri)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        loadSavedPreferences()
        bindViews()
        applyBrandingAndLanguageUi()
        setupListeners()
        observeTunnelState()
        startCountdownTicker()
        extractDeepLinkCode(intent)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED
        ) {
            notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        extractDeepLinkCode(intent)
    }

    override fun onStart() {
        super.onStart()
        startDualNetworkHold()
        startServerHeartbeatLoop()
    }

    override fun onResume() {
        super.onResume()
        if (TunnelStateBus.state.value.phase == TunnelPhase.IDLE) {
            refreshDiagnostics()
            if (!appConfigFetchedOnce) {
                fetchAppConfig()
            }
        }
    }

    override fun onStop() {
        stopDotPulse()
        heartbeatJob?.cancel()
        heartbeatJob = null
        stopDualNetworkHold()
        super.onStop()
    }

    private fun bindViews() {
        layoutHome = findViewById(R.id.layoutHome)
        layoutConnecting = findViewById(R.id.layoutConnecting)
        layoutActive = findViewById(R.id.layoutActive)
        layoutFinished = findViewById(R.id.layoutFinished)

        ivHomeLogo = findViewById(R.id.ivHomeLogo)
        tvServerHint = findViewById(R.id.tvServerHint)
        btnLangToggle = findViewById(R.id.btnLangToggle)
        cardServerConnection = findViewById(R.id.cardServerConnection)
        viewServerStatusDot = findViewById(R.id.viewServerStatusDot)
        tvServerConnTitle = findViewById(R.id.tvServerConnTitle)
        tvServerConnSub = findViewById(R.id.tvServerConnSub)
        tvServerConnBadge = findViewById(R.id.tvServerConnBadge)
        chipRouterReady = findViewById(R.id.chipRouterReady)
        chipCloudReady = findViewById(R.id.chipCloudReady)

        cardNoticeBanner = findViewById(R.id.cardNoticeBanner)
        tvNoticeBannerText = findViewById(R.id.tvNoticeBannerText)
        cardAppUpdateBanner = findViewById(R.id.cardAppUpdateBanner)
        tvAppUpdateText = findViewById(R.id.tvAppUpdateText)
        tvHeroTitle = findViewById(R.id.tvHeroTitle)
        tvHeroDesc = findViewById(R.id.tvHeroDesc)

        tvDualNetGateStatus = findViewById(R.id.tvDualNetGateStatus)
        layoutDualNetActions = findViewById(R.id.layoutDualNetActions)
        btnFixInternetPanel = findViewById(R.id.btnFixInternetPanel)
        btnRetryDualNet = findViewById(R.id.btnRetryDualNet)
        btnStartRemoteLogin = findViewById(R.id.btnStartRemoteLogin)

        tvDiagTitle = findViewById(R.id.tvDiagTitle)
        btnRefreshDiagnostics = findViewById(R.id.btnRefreshDiagnostics)
        tvLabelServerStatus = findViewById(R.id.tvLabelServerStatus)
        tvServerRowStatus = findViewById(R.id.tvServerRowStatus)
        tvLabelWifiNetwork = findViewById(R.id.tvLabelWifiNetwork)
        tvLabelWifiSignal = findViewById(R.id.tvLabelWifiSignal)
        tvSignalBand = findViewById(R.id.tvSignalBand)
        tvLabelGateway = findViewById(R.id.tvLabelGateway)
        tvLabelPing = findViewById(R.id.tvLabelPing)
        tvLabelPacketLoss = findViewById(R.id.tvLabelPacketLoss)
        tvPacketLoss = findViewById(R.id.tvPacketLoss)
        tvLabelMobileData = findViewById(R.id.tvLabelMobileData)
        tvLabelInternetPath = findViewById(R.id.tvLabelInternetPath)

        tvToolsTitle = findViewById(R.id.tvToolsTitle)
        btnToolSpeedtest = findViewById(R.id.btnToolSpeedtest)
        btnToolSelfcare = findViewById(R.id.btnToolSelfcare)
        btnToolTroubleshooter = findViewById(R.id.btnToolTroubleshooter)
        btnToolMoreServices = findViewById(R.id.btnToolMoreServices)
        btnToolWhatsapp = findViewById(R.id.btnToolWhatsapp)
        btnToolCall = findViewById(R.id.btnToolCall)
        tvTileSpeedTitle = findViewById(R.id.tvTileSpeedTitle)
        tvTileSelfcareTitle = findViewById(R.id.tvTileSelfcareTitle)
        tvTileFixTitle = findViewById(R.id.tvTileFixTitle)
        tvTileMoreTitle = findViewById(R.id.tvTileMoreTitle)
        tvToolWhatsappLabel = findViewById(R.id.tvToolWhatsappLabel)
        tvToolCallLabel = findViewById(R.id.tvToolCallLabel)
        tvFooterTip = findViewById(R.id.tvFooterTip)
        btnPrivacyHome = findViewById(R.id.btnPrivacyHome)

        tvWifiName = findViewById(R.id.tvWifiName)
        tvRouterGateway = findViewById(R.id.tvRouterGateway)
        tvGatewayPing = findViewById(R.id.tvGatewayPing)
        tvMobileDataStatus = findViewById(R.id.tvMobileDataStatus)
        tvInternetMode = findViewById(R.id.tvInternetMode)

        ivConnectingLogo = findViewById(R.id.ivConnectingLogo)
        tvConnectingBrand = findViewById(R.id.tvConnectingBrand)
        tvStepRouter = findViewById(R.id.tvStepRouter)
        tvStepInternet = findViewById(R.id.tvStepInternet)
        tvStepServer = findViewById(R.id.tvStepServer)

        ivActiveBrandLogo = findViewById(R.id.ivActiveBrandLogo)
        tvActiveBrandTitle = findViewById(R.id.tvActiveBrandTitle)
        tvActiveConnectedBy = findViewById(R.id.tvActiveConnectedBy)
        tvTimerRemaining = findViewById(R.id.tvTimerRemaining)
        tvActivePath = findViewById(R.id.tvActivePath)
        tvActiveBytes = findViewById(R.id.tvActiveBytes)
        llActivityLog = findViewById(R.id.llActivityLog)
        btnSendRouterPhoto = findViewById(R.id.btnSendRouterPhoto)
        tvPhotoHint = findViewById(R.id.tvPhotoHint)
        btnStopNow = findViewById(R.id.btnStopNow)

        tvFinishReason = findViewById(R.id.tvFinishReason)
        llFinishedLogs = findViewById(R.id.llFinishedLogs)
    }

    private fun setupListeners() {
        btnLangToggle.setOnClickListener {
            currentLang = AppStrings.nextLang(currentLang)
            getSharedPreferences("sundaram_prefs", MODE_PRIVATE)
                .edit()
                .putString("app_lang", currentLang)
                .apply()
            applyBrandingAndLanguageUi()
            val diag = latestDiagnostics
            if (diag != null) {
                renderDiagnosticsSnapshot(diag)
            } else {
                setServerStatusChecking()
            }
        }
        btnRefreshDiagnostics.setOnClickListener {
            if (!NetworkUtils.hasLocationPermission(this) && latestDiagnostics?.wifiConnected == true) {
                showLocationDisclosureDialog()
            } else {
                setServerStatusChecking()
                refreshDiagnostics()
            }
        }
        cardServerConnection.setOnClickListener {
            setServerStatusChecking()
            startDualNetworkHold()
            refreshDiagnostics()
        }
        tvWifiName.setOnClickListener {
            if (!NetworkUtils.hasLocationPermission(this)) {
                showLocationDisclosureDialog()
            } else if (!NetworkUtils.isSystemLocationEnabled(this)) {
                startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
            } else {
                refreshDiagnostics()
            }
        }
        btnFixInternetPanel.setOnClickListener { showDualNetworkHelpDialog() }
        btnRetryDualNet.setOnClickListener {
            setServerStatusChecking()
            tvDualNetGateStatus.text = "Reconnecting Wi-Fi & Mobile Data..."
            tvDualNetGateStatus.setTextColor(ContextCompat.getColor(this, R.color.amber_warn))
            startDualNetworkHold()
            scheduleDiagnosticsRefresh(450L)
        }
        btnStartRemoteLogin.setOnClickListener {
            val diag = latestDiagnostics
            if (diag != null && diag.canStartSupport) {
                val codePrefill = pendingDeepLinkCode
                pendingDeepLinkCode = null
                showOtpBottomSheet(codePrefill)
            } else {
                showDualNetworkHelpDialog()
            }
        }
        btnToolSpeedtest.setOnClickListener {
            WebPortalActivity.launch(this, currentStrings().toolSpeedtest, brandSpeedtestUrl)
        }
        btnToolSelfcare.setOnClickListener {
            WebPortalActivity.launch(this, currentStrings().toolSelfcare, brandSelfcareUrl)
        }
        btnToolTroubleshooter.setOnClickListener { runAutoTroubleshooter() }
        btnToolMoreServices.setOnClickListener { showMoreServicesDialog() }
        btnToolWhatsapp.setOnClickListener { openWhatsAppDiagnostics() }
        btnToolCall.setOnClickListener { callSupportPhone() }
        tvSignalBand.setOnClickListener { showLiveSignalMeterDialog() }
        cardAppUpdateBanner.setOnClickListener {
            if (WebPortalActivity.isAllowedHttpsUrl(availableUpdateUrl)) {
                WebPortalActivity.launch(this, "App Update $availableUpdateName", availableUpdateUrl)
            }
        }
        btnSendRouterPhoto.setOnClickListener { showPhotoPickerChooser() }
        btnPrivacyHome.setOnClickListener { showPrivacyPolicyDialog() }

        findViewById<View>(R.id.btnCancelConnecting).setOnClickListener { stopTunnelService() }
        btnStopNow.setOnClickListener { stopTunnelService() }

        findViewById<View>(R.id.btnFinishedDone).setOnClickListener {
            TunnelStateBus.reset()
            refreshDiagnostics()
        }
    }

    private fun observeTunnelState() {
        lifecycleScope.launch {
            TunnelStateBus.state.collect { state ->
                layoutHome.visibility = View.GONE
                layoutConnecting.visibility = View.GONE
                layoutActive.visibility = View.GONE
                layoutFinished.visibility = View.GONE

                when (state.phase) {
                    TunnelPhase.IDLE -> {
                        layoutHome.visibility = View.VISIBLE
                    }
                    TunnelPhase.CONNECTING -> {
                        layoutConnecting.visibility = View.VISIBLE
                        val brand = state.companyName.ifBlank { "Sundaram Broadband" }
                        val logo = TunnelStateBus.activeBrandLogo
                        if (logo != null) {
                            ivConnectingLogo.setImageBitmap(logo)
                        } else {
                            ivConnectingLogo.setImageResource(R.drawable.ic_sundaram_icon)
                        }
                        tvConnectingBrand.text = "Connecting to $brand..."
                        tvStepRouter.text = if (state.stepRouterReady) {
                            "✓ Finding your router (${state.routerIp})"
                        } else {
                            "• Finding your router..."
                        }
                        tvStepInternet.text = if (state.stepInternetReady) {
                            "✓ Internet for the connection: ${state.internetPath}"
                        } else {
                            "• Selecting internet path (Wi-Fi / Mobile data)..."
                        }
                        tvStepServer.text = if (state.stepServerReady) {
                            "✓ Connected to $brand"
                        } else {
                            "• Connecting to $brand..."
                        }
                    }
                    TunnelPhase.ACTIVE -> {
                        layoutActive.visibility = View.VISIBLE
                        val brand = state.companyName.ifBlank { "Sundaram Broadband" }
                        val logo = TunnelStateBus.activeBrandLogo
                        if (logo != null) {
                            ivActiveBrandLogo.setImageBitmap(logo)
                        } else {
                            ivActiveBrandLogo.setImageResource(R.drawable.ic_sundaram_icon)
                        }
                        tvActiveBrandTitle.text = "$brand can open your router"
                        val techName = state.techDisplayName.trim()
                        if (techName.isNotEmpty()) {
                            tvActiveConnectedBy.text = "${currentStrings().connectedByPrefix} $techName"
                            tvActiveConnectedBy.visibility = View.VISIBLE
                        } else {
                            tvActiveConnectedBy.visibility = View.GONE
                        }
                        tvActivePath.text = state.internetPath
                        tvActiveBytes.text = NetworkUtils.formatBytes(state.bytesUsed)
                        renderActivityRows(llActivityLog, state.logs)
                    }
                    TunnelPhase.FINISHED, TunnelPhase.ERROR -> {
                        layoutFinished.visibility = View.VISIBLE
                        val brand = state.companyName.ifBlank { "Sundaram Broadband" }
                        tvFinishReason.text = state.finishReason.ifBlank {
                            "$brand can't reach your router any more."
                        }
                        renderActivityRows(llFinishedLogs, state.logs)
                    }
                }
            }
        }
    }

    private fun startCountdownTicker() {
        lifecycleScope.launch {
            while (true) {
                val state = TunnelStateBus.state.value
                if (state.phase == TunnelPhase.ACTIVE && state.expiresAtMs > 0L) {
                    val remainingSec = ((state.expiresAtMs - System.currentTimeMillis()) / 1000L)
                        .coerceAtLeast(0L)
                    val mins = remainingSec / 60L
                    val secs = remainingSec % 60L
                    tvTimerRemaining.text = String.format(Locale.US, "%02d:%02d", mins, secs)
                }
                delay(1000L)
            }
        }
    }

    private fun renderActivityRows(container: LinearLayout, logs: List<ActivityEntry>) {
        container.removeAllViews()
        if (logs.isEmpty()) {
            val empty = TextView(this).apply {
                text = "Waiting for technician to open your router..."
                setTextColor(ContextCompat.getColor(context, R.color.text_secondary))
                textSize = 13f
            }
            container.addView(empty)
            return
        }
        for (entry in logs) {
            val row = TextView(this).apply {
                text = "${entry.timeLabel}   ${entry.message}"
                setTextColor(ContextCompat.getColor(context, R.color.text_primary))
                textSize = 13f
                setPadding(0, 6, 0, 6)
            }
            container.addView(row)
        }
    }

    private fun showLocationDisclosureDialog() {
        AlertDialog.Builder(this)
            .setTitle("Show Connected Wi-Fi Name")
            .setMessage(
                "My Sundaram uses Android Location permission (\"While using the app\") only to read your connected Wi-Fi router's network name (SSID) for Connection Diagnostics and support session identification.\n\nWe never track, store, or share your GPS location with third parties."
            )
            .setPositiveButton("Continue") { _, _ ->
                locationPermissionLauncher.launch(
                    arrayOf(
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION
                    )
                )
            }
            .setNegativeButton("Not Now", null)
            .show()
    }

    private fun startDualNetworkHold() {
        stopDualNetworkHold()

        val cellReq = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            .build()

        val cellCb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                heldCellularNetwork = network
                scheduleDiagnosticsRefresh(350L)
            }

            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                heldCellularNetwork = network
                if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) {
                    scheduleDiagnosticsRefresh(150L)
                }
            }

            override fun onLost(network: Network) {
                if (heldCellularNetwork == network) {
                    heldCellularNetwork = null
                    scheduleDiagnosticsRefresh(250L)
                }
            }

            override fun onUnavailable() {
                heldCellularNetwork = null
                scheduleDiagnosticsRefresh(250L)
            }
        }
        dualCellCallback = cellCb
        runCatching { connectivityManager.requestNetwork(cellReq, cellCb) }

        val wifiReq = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            .build()

        val wifiCb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                scheduleDiagnosticsRefresh(300L)
            }

            override fun onLost(network: Network) {
                scheduleDiagnosticsRefresh(250L)
            }
        }
        dualWifiCallback = wifiCb
        runCatching { connectivityManager.requestNetwork(wifiReq, wifiCb) }
    }

    private fun stopDualNetworkHold() {
        dualRefreshJob?.cancel()
        dualRefreshJob = null
        dualCellCallback?.let { runCatching { connectivityManager.unregisterNetworkCallback(it) } }
        dualCellCallback = null
        dualWifiCallback?.let { runCatching { connectivityManager.unregisterNetworkCallback(it) } }
        dualWifiCallback = null
        heldCellularNetwork = null
    }

    private fun scheduleDiagnosticsRefresh(delayMs: Long = 250L) {
        dualRefreshJob?.cancel()
        dualRefreshJob = lifecycleScope.launch {
            delay(delayMs)
            if (TunnelStateBus.state.value.phase == TunnelPhase.IDLE) {
                refreshDiagnostics()
            }
        }
    }

    private fun openInternetSettingsPanel() {
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            Intent(Settings.Panel.ACTION_INTERNET_CONNECTIVITY)
        } else {
            Intent(Settings.ACTION_WIRELESS_SETTINGS)
        }
        runCatching { startActivity(intent) }.onFailure {
            runCatching { startActivity(Intent(Settings.ACTION_WIFI_SETTINGS)) }
        }
    }

    private fun showDualNetworkHelpDialog() {
        val diag = latestDiagnostics
        val msg = buildString {
            append("To let support log into your router (even when Wi-Fi has NO internet), BOTH connections must stay active:\n\n")
            if (diag == null || !diag.wifiConnected) {
                append("1. Connect your phone to the Wi-Fi router (even if it says 'No Internet').\n")
            } else if (!NetworkUtils.isPrivateLanIp(diag.routerIp)) {
                append("1. Waiting for valid Wi-Fi router IP (if a VPN is ON, pause it briefly).\n")
            } else {
                append("✓ Wi-Fi Router connected (${diag.routerIp}).\n")
            }

            if (diag == null || !diag.serverReachable) {
                append("2. Turn ON Mobile Data while keeping Wi-Fi connected.\n")
                append("3. If Android asks 'Wi-Fi has no internet', tap 'Keep Wi-Fi connection'.\n\n")
                append("On Redmi/Realme/Vivo phones: if Mobile Data turns off automatically on Wi-Fi, enable 'Dual-channel acceleration' in Wi-Fi Settings or 'Mobile data always active' in Developer Options.")
            } else {
                append("✓ Internet path ready.")
            }
        }

        AlertDialog.Builder(this)
            .setTitle("Keep Wi-Fi & Mobile Data Connected")
            .setMessage(msg)
            .setPositiveButton("Open Internet Settings") { _, _ ->
                openInternetSettingsPanel()
            }
            .setNeutralButton("Reconnect Both") { _, _ ->
                startDualNetworkHold()
                scheduleDiagnosticsRefresh(500L)
            }
            .setNegativeButton("Close", null)
            .show()
    }

    private fun refreshDiagnostics() {
        lifecycleScope.launch {
            val diag = withContext(Dispatchers.IO) {
                NetworkUtils.collectDiagnostics(this@MainActivity, heldCellularNetwork)
            }
            latestDiagnostics = diag
            renderDiagnosticsSnapshot(diag)
            val linkCode = pendingDeepLinkCode
            if (linkCode != null && diag.canStartSupport && TunnelStateBus.state.value.phase == TunnelPhase.IDLE) {
                pendingDeepLinkCode = null
                showOtpBottomSheet(linkCode)
            }
        }
    }

    private fun renderDiagnosticsSnapshot(diag: DiagnosticsSnapshot) {
        val strings = currentStrings()
        renderServerConnectionState(
            reachable = diag.serverReachable,
            latencyMs = diag.serverLatencyMs,
            pathLabel = diag.serverPathLabel
        )

        if (diag.routerReady) {
            val lat = diag.routerLatencyMs?.let { " · ${it} ms" } ?: ""
            chipRouterReady.text = "✓ ${diag.routerIp}$lat"
            chipRouterReady.setTextColor(ContextCompat.getColor(this, R.color.green_ok))
        } else {
            chipRouterReady.text = if (diag.wifiConnected) "✕ Router IP" else "✕ No Wi-Fi"
            chipRouterReady.setTextColor(ContextCompat.getColor(this, R.color.red_stop))
        }

        tvWifiName.text = diag.wifiName
        val wifiColorRes = when {
            !diag.wifiConnected -> R.color.red_stop
            diag.wifiName.startsWith("Tap to show") || diag.wifiName.startsWith("Turn On GPS") -> R.color.amber_warn
            else -> R.color.text_primary
        }
        tvWifiName.setTextColor(ContextCompat.getColor(this, wifiColorRes))

        if (diag.wifiConnected && diag.signalDbm != null) {
            val bandPart = if (diag.bandLabel.isNotBlank()) " · ${diag.bandLabel}" else ""
            val speedPart = diag.linkSpeedMbps?.let { " · $it Mbps" } ?: ""
            tvSignalBand.text = "${diag.signalDbm} dBm (${diag.signalQuality})$bandPart$speedPart"
            tvSignalBand.setTextColor(
                ContextCompat.getColor(
                    this,
                    if (diag.signalDbm < -76) R.color.amber_warn else R.color.green_ok
                )
            )
        } else {
            tvSignalBand.text = if (diag.wifiConnected) diag.bandLabel.ifBlank { "--" } else "--"
            tvSignalBand.setTextColor(ContextCompat.getColor(this, R.color.text_secondary))
        }

        tvRouterGateway.text = diag.routerIp
        tvRouterGateway.setTextColor(
            ContextCompat.getColor(
                this,
                if (NetworkUtils.isPrivateLanIp(diag.routerIp)) R.color.text_primary else R.color.red_stop
            )
        )

        if (diag.routerLatencyMs != null) {
            tvGatewayPing.text = "${diag.routerLatencyMs} ms"
            tvGatewayPing.setTextColor(
                ContextCompat.getColor(
                    this,
                    if (diag.routerLatencyMs >= 100L) R.color.amber_warn else R.color.green_ok
                )
            )
        } else {
            tvGatewayPing.text = "Unreachable"
            tvGatewayPing.setTextColor(ContextCompat.getColor(this, R.color.red_stop))
        }

        if (diag.packetLossPct != null) {
            tvPacketLoss.text = "${diag.packetLossPct}%"
            tvPacketLoss.setTextColor(
                ContextCompat.getColor(
                    this,
                    if (diag.packetLossPct > 0) R.color.amber_warn else R.color.green_ok
                )
            )
        } else {
            tvPacketLoss.text = "--"
            tvPacketLoss.setTextColor(ContextCompat.getColor(this, R.color.text_secondary))
        }

        when {
            diag.mobileDataConnected -> {
                tvMobileDataStatus.text = "Connected (Active)"
                tvMobileDataStatus.setTextColor(ContextCompat.getColor(this, R.color.green_ok))
            }
            diag.cellularInterfaceUp -> {
                tvMobileDataStatus.text = "Data ON · Server Blocked"
                tvMobileDataStatus.setTextColor(ContextCompat.getColor(this, R.color.amber_warn))
            }
            !diag.mobileDataEnabledSetting -> {
                tvMobileDataStatus.text = "Off in Settings"
                tvMobileDataStatus.setTextColor(ContextCompat.getColor(this, R.color.red_stop))
            }
            else -> {
                tvMobileDataStatus.text = "Paused by Phone OS"
                tvMobileDataStatus.setTextColor(ContextCompat.getColor(this, R.color.amber_warn))
            }
        }

        tvInternetMode.text = when {
            !diag.wifiConnected -> "No Wi-Fi"
            diag.wifiHasInternet && diag.mobileDataConnected -> "Wi-Fi + Mobile Data Ready"
            diag.wifiHasInternet -> "Wi-Fi (Online)"
            diag.serverReachable -> "Wi-Fi (Local) + Mobile Data"
            else -> "Mobile Data Needed"
        }
        tvInternetMode.setTextColor(
            ContextCompat.getColor(
                this,
                if (diag.canStartSupport) R.color.green_ok else R.color.amber_warn
            )
        )

        if (diag.canStartSupport) {
            tvDualNetGateStatus.text = if (diag.wifiHasInternet) {
                "✓ Ready: Wi-Fi (${diag.routerIp}) & Internet connected"
            } else {
                "✓ Ready: Offline Wi-Fi (${diag.routerIp}) + Mobile Data both active"
            }
            tvDualNetGateStatus.setTextColor(ContextCompat.getColor(this, R.color.green_ok))
            layoutDualNetActions.visibility = View.GONE
            btnStartRemoteLogin.text = strings.enterCodeBtn
            btnStartRemoteLogin.backgroundTintList =
                ColorStateList.valueOf(ContextCompat.getColor(this, R.color.primary_blue))
        } else {
            layoutDualNetActions.visibility = View.VISIBLE
            btnStartRemoteLogin.text = strings.connectBothFirstBtn
            btnStartRemoteLogin.backgroundTintList =
                ColorStateList.valueOf(ContextCompat.getColor(this, R.color.border_subtle))

            when {
                !diag.wifiConnected -> {
                    tvDualNetGateStatus.text = "1. Connect Wi-Fi (even with No Internet) & keep Mobile Data ON."
                    tvDualNetGateStatus.setTextColor(ContextCompat.getColor(this, R.color.red_stop))
                }
                !NetworkUtils.isPrivateLanIp(diag.routerIp) -> {
                    tvDualNetGateStatus.text = "Waiting for valid router IP (pause VPN if turned ON)."
                    tvDualNetGateStatus.setTextColor(ContextCompat.getColor(this, R.color.amber_warn))
                }
                !diag.mobileDataEnabledSetting -> {
                    tvDualNetGateStatus.text = "Wi-Fi has no internet & Mobile Data is OFF. Turn ON Mobile Data."
                    tvDualNetGateStatus.setTextColor(ContextCompat.getColor(this, R.color.red_stop))
                }
                else -> {
                    tvDualNetGateStatus.text = "Mobile Data paused while on offline Wi-Fi. Tap Reconnect or Internet Settings."
                    tvDualNetGateStatus.setTextColor(ContextCompat.getColor(this, R.color.amber_warn))
                }
            }
        }
    }

    private fun showOtpBottomSheet(prefillCode: String? = null) {
        val sheet = BottomSheetDialog(this)
        val view = LayoutInflater.from(this).inflate(R.layout.bottom_sheet_otp, null)
        sheet.setContentView(view)

        val boxes = listOf<EditText>(
            view.findViewById(R.id.etOtp1),
            view.findViewById(R.id.etOtp2),
            view.findViewById(R.id.etOtp3),
            view.findViewById(R.id.etOtp4),
            view.findViewById(R.id.etOtp5),
            view.findViewById(R.id.etOtp6)
        )
        wireOtpBoxes(boxes)
        if (!prefillCode.isNullOrBlank() && Regex("^\\d{6}$").matches(prefillCode.trim())) {
            val clean = prefillCode.trim()
            clean.forEachIndexed { idx, ch ->
                boxes[idx].setText(ch.toString())
            }
        }

        val diag = latestDiagnostics
        val wifiCheck = view.findViewById<TextView>(R.id.tvOtpWifiCheck)
        val routerCheck = view.findViewById<TextView>(R.id.tvOtpRouterCheck)

        if (diag != null && diag.wifiConnected) {
            wifiCheck.text = "✓ Wi-Fi: ${diag.wifiName}"
            wifiCheck.setTextColor(ContextCompat.getColor(this, R.color.green_ok))
        } else {
            wifiCheck.text = "✕ Wi-Fi: Not connected"
            wifiCheck.setTextColor(ContextCompat.getColor(this, R.color.red_stop))
        }

        if (diag != null && NetworkUtils.isPrivateLanIp(diag.routerIp)) {
            routerCheck.text = "✓ Your router: ${diag.routerIp}"
            routerCheck.setTextColor(ContextCompat.getColor(this, R.color.green_ok))
        } else {
            routerCheck.text = "• Your router: Detecting on connect"
            routerCheck.setTextColor(ContextCompat.getColor(this, R.color.amber_warn))
        }

        val btnContinue = view.findViewById<MaterialButton>(R.id.btnOtpContinue)
        val btnCancel = view.findViewById<MaterialButton>(R.id.btnOtpCancel)

        btnCancel.setOnClickListener { sheet.dismiss() }
        btnContinue.setOnClickListener {
            val code = boxes.joinToString("") { it.text.toString().trim() }
            if (!Regex("^\\d{6}$").matches(code)) {
                Toast.makeText(this, "Enter the 6-digit support code", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }

            btnContinue.isEnabled = false
            btnContinue.text = "Checking code..."

            lifecycleScope.launch {
                val validation = validateCodeWithServer(code)
                if (validation == null || !validation.optBoolean("valid", false)) {
                    btnContinue.isEnabled = true
                    btnContinue.text = "Continue"
                    val msg = validation?.optString("error")?.takeIf { it.isNotBlank() }
                        ?: "Support server unreachable. Check Mobile Data / Wi-Fi."
                    Toast.makeText(
                        this@MainActivity,
                        msg,
                        Toast.LENGTH_LONG
                    ).show()
                    return@launch
                }

                val companyName = validation.optString("companyName")
                    .ifBlank { validation.optString("ispName", "Sundaram Broadband") }
                    .ifBlank { "Sundaram Broadband" }
                val techDisplayName = validation.optString("techDisplayName", "").trim()
                val durationMinutes = validation.optInt("durationMinutes", 30).coerceIn(5, 180)
                val hasCustomLogo = validation.optBoolean("hasCustomLogo", false)
                val logoBitmap = if (hasCustomLogo) fetchBrandLogo(code) else null
                applyServerBrandingJson(validation)

                btnContinue.isEnabled = true
                btnContinue.text = "Continue"

                TunnelStateBus.activeBrandLogo = logoBitmap
                sheet.dismiss()
                showConsentDialog(code, companyName, techDisplayName, durationMinutes, logoBitmap)
            }
        }

        sheet.show()
        boxes.first().requestFocus()
    }

    private fun wireOtpBoxes(boxes: List<EditText>) {
        boxes.forEachIndexed { idx, editText ->
            editText.addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    val txt = s?.toString() ?: ""
                    if (idx == 0 && txt.length > 1) {
                        val digits = txt.filter { it.isDigit() }.take(6)
                        digits.forEachIndexed { dIdx, ch ->
                            boxes[dIdx].setText(ch.toString())
                        }
                        boxes[(digits.length - 1).coerceIn(0, 5)].setSelection(1)
                        return
                    }
                    if (txt.length == 1 && idx < boxes.lastIndex) {
                        boxes[idx + 1].requestFocus()
                    }
                }
            })

            editText.setOnKeyListener { _, keyCode, event ->
                if (keyCode == KeyEvent.KEYCODE_DEL &&
                    event.action == KeyEvent.ACTION_DOWN &&
                    editText.text.isEmpty() &&
                    idx > 0
                ) {
                    boxes[idx - 1].requestFocus()
                    boxes[idx - 1].text.clear()
                    true
                } else {
                    false
                }
            }
        }
    }

    private fun buildServerClients(): List<OkHttpClient> {
        val wifiNet = NetworkUtils.findActiveWifiNetwork(connectivityManager)
        val cellNet = heldCellularNetwork ?: NetworkUtils.findActiveCellularNetwork(connectivityManager)
        val wifiValidated = wifiNet != null &&
            connectivityManager.getNetworkCapabilities(wifiNet)
                ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true

        return buildList {
            if (wifiValidated && wifiNet != null) {
                add(
                    EndpointVault.buildServerClient(
                        network = wifiNet,
                        connectTimeoutMs = 3500L,
                        readTimeoutMs = 4500L
                    )
                )
            }
            if (cellNet != null) {
                add(
                    EndpointVault.buildServerClient(
                        network = cellNet,
                        connectTimeoutMs = 4500L,
                        readTimeoutMs = 5500L
                    )
                )
            }
            add(defaultHttpClient)
            if (!wifiValidated && wifiNet != null) {
                add(
                    EndpointVault.buildServerClient(
                        network = wifiNet,
                        connectTimeoutMs = 2500L,
                        readTimeoutMs = 3000L
                    )
                )
            }
        }
    }

    private suspend fun validateCodeWithServer(code: String): JSONObject? =
        withContext(Dispatchers.IO) {
            val baseUrl = EndpointVault.httpsBaseUrl()
            for (client in buildServerClients()) {
                try {
                    val req = Request.Builder()
                        .url("$baseUrl/api/tunnel/validate/$code")
                        .get()
                        .build()
                    client.newCall(req).execute().use { resp ->
                        val body = resp.body?.string() ?: return@use
                        if (resp.isSuccessful) {
                            return@withContext JSONObject(body)
                        }
                        if (resp.code == 404 || resp.code == 429) {
                            return@withContext runCatching { JSONObject(body) }.getOrNull()
                        }
                    }
                } catch (_: Exception) {
                    // Try fallback interface
                }
            }
            null
        }

    private suspend fun fetchBrandLogo(code: String): Bitmap? =
        withContext(Dispatchers.IO) {
            val baseUrl = EndpointVault.httpsBaseUrl()
            for (client in buildServerClients()) {
                try {
                    val req = Request.Builder()
                        .url("$baseUrl/api/branding/logo/$code")
                        .get()
                        .build()
                    client.newCall(req).execute().use { resp ->
                        if (resp.isSuccessful) {
                            val bytes = resp.body?.bytes() ?: return@use
                            if (bytes.isNotEmpty() && bytes.size <= 512 * 1024) {
                                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                                if (bounds.outWidth <= 0 || bounds.outHeight <= 0 ||
                                    bounds.outWidth > 1024 || bounds.outHeight > 1024
                                ) {
                                    return@use
                                }
                                val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                                if (bmp != null) {
                                    saveCachedBrandLogoBytes(bytes)
                                    cachedBrandBitmap = bmp
                                    runOnUiThread { ivHomeLogo.setImageBitmap(bmp) }
                                }
                                return@withContext bmp
                            }
                        }
                    }
                } catch (_: Exception) {
                    // Ignore logo fetch failures and fall back to default icon
                }
            }
            null
        }

    private fun showConsentDialog(
        code: String,
        companyName: String,
        techDisplayName: String,
        durationMinutes: Int,
        logoBitmap: Bitmap?
    ) {
        val dialog = BottomSheetDialog(this)
        val view = LayoutInflater.from(this).inflate(R.layout.dialog_consent, null)
        dialog.setContentView(view)

        val ivLogo = view.findViewById<ImageView>(R.id.ivConsentBrandLogo)
        if (logoBitmap != null) {
            ivLogo.setImageBitmap(logoBitmap)
        } else {
            ivLogo.setImageResource(R.drawable.ic_sundaram_icon)
        }
        view.findViewById<TextView>(R.id.tvConsentBrandName).text = companyName
        val tvTechName = view.findViewById<TextView>(R.id.tvConsentTechName)
        if (techDisplayName.isNotBlank()) {
            tvTechName.text = "${currentStrings().requestedByPrefix} $techDisplayName"
            tvTechName.visibility = View.VISIBLE
        } else {
            tvTechName.visibility = View.GONE
        }

        val routerIp = latestDiagnostics?.routerIp?.takeIf { NetworkUtils.isPrivateLanIp(it) } ?: "192.168.0.1"
        view.findViewById<TextView>(R.id.tvConsentBullet1).text =
            "✓  They can open your router's settings page ($routerIp) and change Wi-Fi name, password or channel."
        view.findViewById<TextView>(R.id.tvConsentDuration).text =
            "⏱  It ends by itself after $durationMinutes minutes. You can stop it any time."

        val btnAllow = view.findViewById<MaterialButton>(R.id.btnConsentAllow)
        btnAllow.text = "Allow for $durationMinutes minutes"

        view.findViewById<View>(R.id.btnConsentPrivacy).setOnClickListener {
            showPrivacyPolicyDialog()
        }
        btnAllow.setOnClickListener {
            dialog.dismiss()
            startTunnelService(code, companyName, techDisplayName)
        }
        view.findViewById<View>(R.id.btnConsentDeny).setOnClickListener {
            dialog.dismiss()
        }
        dialog.show()
    }

    private fun showPrivacyPolicyDialog() {
        val policyText = """
            My Sundaram — Privacy Policy
            Platform: Sundaram Broadband White-Label Remote Support

            1. User Consent Only
            Remote router support begins only when you enter a 6-digit support code and tap "Allow".

            2. What Is Processed
            Only your local router gateway IP (e.g. 192.168.0.1), Wi-Fi connection status, Wi-Fi radio signal quality/band (dBm), optional on-device Wi-Fi name (SSID), device model, and temporary router page requests are forwarded during the active session.

            3. Location Permission Usage (SSID Only)
            If granted, Android Location permission ("While using the app") is used exclusively on your device to display your connected Wi-Fi router name (SSID) on the Diagnostics card. Your GPS coordinates are never stored, tracked, or sent to any server.

            4. Optional Router / ONU Light Photo
            Only when you explicitly tap "Send Router / ONU Light Photo" and take or pick a photo during an active support session is that compressed image sent temporarily in RAM for troubleshooting. Other gallery files are never touched.

            5. Private Data Is Never Accessed
            My Sundaram never accesses or transmits your files, messages, contacts, or unrelated devices on your Wi-Fi network.

            6. Automatic Expiry & Control
            Sessions expire automatically when the timer finishes or immediately when you tap "Stop now".
        """.trimIndent()

        AlertDialog.Builder(this)
            .setTitle(currentStrings().privacyPolicy)
            .setMessage(policyText)
            .setPositiveButton("Close", null)
            .show()
    }

    private fun currentStrings(): AppStrings.Bundle = AppStrings.forLang(currentLang)

    private fun loadSavedPreferences() {
        val prefs = getSharedPreferences("sundaram_prefs", MODE_PRIVATE)
        currentLang = AppStrings.normalizeLang(prefs.getString("app_lang", AppStrings.LANG_EN))
        brandCompanyName = prefs.getString("brand_company", brandCompanyName) ?: brandCompanyName
        brandSupportPhone = prefs.getString("brand_phone", brandSupportPhone) ?: brandSupportPhone
        brandSupportWhatsapp = prefs.getString("brand_whatsapp", brandSupportWhatsapp) ?: brandSupportWhatsapp
        brandSpeedtestUrl = prefs.getString("brand_speedtest", brandSpeedtestUrl) ?: brandSpeedtestUrl
        brandSelfcareUrl = prefs.getString("brand_selfcare", brandSelfcareUrl) ?: brandSelfcareUrl
        brandPlansUrl = prefs.getString("brand_plans", brandPlansUrl) ?: brandPlansUrl
        brandTvOttUrl = prefs.getString("brand_tv", brandTvOttUrl) ?: brandTvOttUrl
        brandNoticeBanner = prefs.getString("brand_notice", "") ?: ""

        val logoFile = File(filesDir, "last_brand_logo.png")
        if (logoFile.exists() && logoFile.length() in 16..(512 * 1024)) {
            cachedBrandBitmap = runCatching { BitmapFactory.decodeFile(logoFile.absolutePath) }.getOrNull()
        }
    }

    private fun saveCachedBrandLogoBytes(bytes: ByteArray) {
        runCatching {
            File(filesDir, "last_brand_logo.png").writeBytes(bytes)
        }
    }

    private fun applyServerBrandingJson(obj: JSONObject) {
        val company = obj.optString("companyName").trim()
        if (company.isNotBlank()) brandCompanyName = company

        val phone = obj.optString("supportPhone").trim()
        if (phone.isNotBlank()) brandSupportPhone = phone

        val wa = obj.optString("supportWhatsapp").filter { it.isDigit() }
        if (wa.length >= 10) brandSupportWhatsapp = wa

        val st = obj.optString("speedtestUrl").trim()
        if (WebPortalActivity.isAllowedHttpsUrl(st)) brandSpeedtestUrl = st

        val sc = obj.optString("selfcareUrl").trim()
        if (WebPortalActivity.isAllowedHttpsUrl(sc)) brandSelfcareUrl = sc

        val pl = obj.optString("plansUrl").trim()
        if (WebPortalActivity.isAllowedHttpsUrl(pl)) brandPlansUrl = pl

        val tv = obj.optString("tvOttUrl").trim()
        if (WebPortalActivity.isAllowedHttpsUrl(tv)) brandTvOttUrl = tv

        if (obj.has("noticeBanner")) {
            brandNoticeBanner = obj.optString("noticeBanner", "").trim()
        }

        getSharedPreferences("sundaram_prefs", MODE_PRIVATE)
            .edit()
            .putString("brand_company", brandCompanyName)
            .putString("brand_phone", brandSupportPhone)
            .putString("brand_whatsapp", brandSupportWhatsapp)
            .putString("brand_speedtest", brandSpeedtestUrl)
            .putString("brand_selfcare", brandSelfcareUrl)
            .putString("brand_plans", brandPlansUrl)
            .putString("brand_tv", brandTvOttUrl)
            .putString("brand_notice", brandNoticeBanner)
            .apply()

        runOnUiThread { applyBrandingAndLanguageUi() }
    }

    private fun applyBrandingAndLanguageUi() {
        val s = currentStrings()
        btnLangToggle.text = "${s.toggleLabel} ▾"
        tvServerHint.text = if (brandCompanyName.isNotBlank() && brandCompanyName != "Sundaram Broadband") {
            "$brandCompanyName Remote Support"
        } else {
            s.headerSubtitleDefault
        }

        if (brandCompanyName != "Sundaram Broadband" && cachedBrandBitmap != null) {
            ivHomeLogo.setImageBitmap(cachedBrandBitmap)
        } else {
            ivHomeLogo.setImageResource(R.drawable.ic_sundaram_icon)
        }

        if (brandNoticeBanner.isNotBlank()) {
            cardNoticeBanner.visibility = View.VISIBLE
            tvNoticeBannerText.text = "${s.noticePrefix}: $brandNoticeBanner"
        } else {
            cardNoticeBanner.visibility = View.GONE
        }

        tvHeroTitle.text = s.heroTitle
        tvHeroDesc.text = s.heroDesc
        tvDiagTitle.text = s.diagTitle
        btnRefreshDiagnostics.text = s.btnRefresh
        tvLabelServerStatus.text = s.labelServerStatus
        tvLabelWifiNetwork.text = s.labelWifiNetwork
        tvLabelWifiSignal.text = s.labelWifiSignal
        tvLabelGateway.text = s.labelGateway
        tvLabelPing.text = s.labelPing
        tvLabelPacketLoss.text = s.labelPacketLoss
        tvLabelMobileData.text = s.labelMobileData
        tvLabelInternetPath.text = s.labelInternetPath
        btnFixInternetPanel.text = s.btnInternetSettings
        btnRetryDualNet.text = s.btnReconnectBoth

        tvToolsTitle.text = s.toolsTitle
        tvTileSpeedTitle.text = s.toolSpeedtest
        tvTileSelfcareTitle.text = s.toolSelfcare
        tvTileFixTitle.text = s.toolTroubleshooter
        tvTileMoreTitle.text = "${s.toolPlans} & TV"
        tvToolWhatsappLabel.text = s.toolWhatsapp
        tvToolCallLabel.text = if (brandSupportPhone == "+919932978787") s.toolCallSupport else "Call $brandSupportPhone"
        tvFooterTip.text = s.footerTip
        btnPrivacyHome.text = s.privacyPolicy
        btnSendRouterPhoto.text = s.btnSendOnuPhoto
        tvPhotoHint.text = s.noRouterPhotoHint
        btnStopNow.text = s.btnStopDisconnect
    }

    private fun setServerStatusChecking() {
        val s = currentStrings()
        stopDotPulse()
        cardServerConnection.setBackgroundResource(R.drawable.bg_status_warn)
        viewServerStatusDot.setBackgroundResource(R.drawable.bg_dot_warn)
        tvServerConnTitle.text = s.serverCheckingTitle
        tvServerConnTitle.setTextColor(ContextCompat.getColor(this, R.color.amber_warn))
        tvServerConnSub.text = "Testing reachability over Wi-Fi & Mobile Data..."
        tvServerConnBadge.text = s.serverCheckingBadge
        tvServerConnBadge.setTextColor(ContextCompat.getColor(this, R.color.amber_warn))
        tvServerRowStatus.text = "Checking..."
        tvServerRowStatus.setTextColor(ContextCompat.getColor(this, R.color.amber_warn))
        chipCloudReady.text = "• Server: Checking"
        chipCloudReady.setTextColor(ContextCompat.getColor(this, R.color.amber_warn))
    }

    private fun startDotPulse() {
        if (dotPulseAnimator?.isRunning == true) return
        dotPulseAnimator = ObjectAnimator.ofFloat(viewServerStatusDot, View.ALPHA, 1.0f, 0.35f).apply {
            duration = 950L
            repeatMode = ValueAnimator.REVERSE
            repeatCount = ValueAnimator.INFINITE
            start()
        }
    }

    private fun stopDotPulse() {
        dotPulseAnimator?.cancel()
        dotPulseAnimator = null
        viewServerStatusDot.alpha = 1.0f
    }

    private fun renderServerConnectionState(reachable: Boolean, latencyMs: Long?, pathLabel: String) {
        val s = currentStrings()
        if (reachable) {
            val msStr = "${latencyMs ?: 1} ms"
            cardServerConnection.setBackgroundResource(R.drawable.bg_status_online)
            viewServerStatusDot.setBackgroundResource(R.drawable.bg_dot_online)
            startDotPulse()
            tvServerConnTitle.text = s.serverOnlineTitle
            tvServerConnTitle.setTextColor(ContextCompat.getColor(this, R.color.green_ok))
            tvServerConnSub.text = "Ready for support · $msStr · $pathLabel"
            tvServerConnBadge.text = s.serverOnlineBadge
            tvServerConnBadge.setTextColor(ContextCompat.getColor(this, R.color.green_ok))
            tvServerRowStatus.text = "Online ($msStr · $pathLabel)"
            tvServerRowStatus.setTextColor(ContextCompat.getColor(this, R.color.green_ok))
            chipCloudReady.text = "✓ Server: $msStr"
            chipCloudReady.setTextColor(ContextCompat.getColor(this, R.color.green_ok))
        } else {
            stopDotPulse()
            cardServerConnection.setBackgroundResource(R.drawable.bg_status_offline)
            viewServerStatusDot.setBackgroundResource(R.drawable.bg_dot_offline)
            tvServerConnTitle.text = s.serverOfflineTitle
            tvServerConnTitle.setTextColor(ContextCompat.getColor(this, R.color.red_stop))
            tvServerConnSub.text = "Tap to retry · Turn ON Mobile Data or check internet"
            tvServerConnBadge.text = s.serverOfflineBadge
            tvServerConnBadge.setTextColor(ContextCompat.getColor(this, R.color.red_stop))
            tvServerRowStatus.text = "Offline"
            tvServerRowStatus.setTextColor(ContextCompat.getColor(this, R.color.red_stop))
            chipCloudReady.text = "✕ Server: Offline"
            chipCloudReady.setTextColor(ContextCompat.getColor(this, R.color.red_stop))
        }
    }

    private fun startServerHeartbeatLoop() {
        heartbeatJob?.cancel()
        heartbeatJob = lifecycleScope.launch {
            while (true) {
                delay(14_000L)
                if (TunnelStateBus.state.value.phase == TunnelPhase.IDLE) {
                    val (latencyMs, pathLabel) = withContext(Dispatchers.IO) {
                        NetworkUtils.checkServerHeartbeat(this@MainActivity, heldCellularNetwork)
                    }
                    val reachable = latencyMs != null
                    val prevReachable = latestDiagnostics?.serverReachable
                    if (prevReachable != null && prevReachable != reachable) {
                        refreshDiagnostics()
                    } else {
                        renderServerConnectionState(reachable, latencyMs, pathLabel)
                    }
                }
            }
        }
    }

    private fun showMoreServicesDialog() {
        val s = currentStrings()
        val items = arrayOf(
            s.toolDiagnosticsFetcher,
            s.toolCallbackTicket,
            s.toolLiveSignalMeter,
            s.toolPlans,
            s.toolTvOtt,
            s.toolNewConnection
        )
        AlertDialog.Builder(this)
            .setTitle("${brandCompanyName} Services")
            .setItems(items) { _, which ->
                when (which) {
                    0 -> showFieldFetcherDialog()
                    1 -> showRequestCallbackDialog()
                    2 -> showLiveSignalMeterDialog()
                    3 -> WebPortalActivity.launch(this, s.toolPlans, brandPlansUrl)
                    4 -> WebPortalActivity.launch(this, s.toolTvOtt, brandTvOttUrl)
                    5 -> openWhatsAppNewConnection()
                }
            }
            .setNegativeButton(s.btnCancelConnect, null)
            .show()
    }

    private fun showLiveSignalMeterDialog() {
        val s = currentStrings()
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(56, 36, 56, 20)
        }
        val tvDbm = TextView(this).apply {
            text = "Measuring..."
            textSize = 26f
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.primary_blue))
        }
        val tvDetails = TextView(this).apply {
            text = "Walk around your rooms to see real-time Wi-Fi signal strength."
            textSize = 13f
            setPadding(0, 10, 0, 20)
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.text_secondary))
        }
        val bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
        }
        container.addView(tvDbm)
        container.addView(tvDetails)
        container.addView(bar)

        var meterJob: Job? = null
        val dlg = AlertDialog.Builder(this)
            .setTitle(s.toolLiveSignalMeter)
            .setView(container)
            .setPositiveButton(s.troubleshootOk, null)
            .create()

        dlg.setOnDismissListener { meterJob?.cancel() }
        dlg.show()

        meterJob = lifecycleScope.launch {
            while (dlg.isShowing) {
                val radio = withContext(Dispatchers.IO) {
                    NetworkUtils.collectWifiRadioMetrics(this@MainActivity)
                }
                val rssi = radio.rssiDbm
                if (rssi != null) {
                    val pct = (((rssi + 95) * 100) / 55).coerceIn(5, 100)
                    bar.progress = pct
                    tvDbm.text = "$rssi dBm (${radio.quality})"
                    tvDbm.setTextColor(
                        ContextCompat.getColor(
                            this@MainActivity,
                            if (rssi < -76) R.color.amber_warn else R.color.green_ok
                        )
                    )
                    val band = radio.bandLabel.ifBlank { "Wi-Fi" }
                    val speed = radio.linkSpeedMbps?.let { " · $it Mbps" } ?: ""
                    val advice = when {
                        rssi >= -55 -> "Strong signal — ideal for 4K streaming & gaming."
                        rssi >= -67 -> "Good signal — stable everyday performance."
                        rssi >= -77 -> "Fair signal — minor walls/distance attenuation."
                        else -> "Weak spot — move closer to router or use 2.4 GHz."
                    }
                    tvDetails.text = "$band$speed\n$advice"
                } else {
                    bar.progress = 0
                    tvDbm.text = "No Wi-Fi"
                    tvDbm.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.red_stop))
                    tvDetails.text = "Connect to your home Wi-Fi to measure signal strength."
                }
                delay(1000L)
            }
        }
    }

    private fun showRequestCallbackDialog() {
        val s = currentStrings()
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(52, 24, 52, 10)
        }
        val etName = EditText(this).apply { hint = "Your Name" }
        val etPhone = EditText(this).apply {
            hint = "Mobile Number (10 digits)"
            inputType = android.text.InputType.TYPE_CLASS_PHONE
        }
        val issues = arrayOf(
            "No Internet / Red LOS",
            "Slow Speed / Frequent Drop",
            "Wi-Fi Password / Range",
            "Billing / Plan Upgrade",
            "Router Setup / Other"
        )
        val spinner = Spinner(this).apply {
            adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, issues)
        }
        val etNotes = EditText(this).apply { hint = "Short note (optional)" }
        layout.addView(etName)
        layout.addView(etPhone)
        layout.addView(spinner)
        layout.addView(etNotes)

        AlertDialog.Builder(this)
            .setTitle(s.toolCallbackTicket)
            .setView(layout)
            .setPositiveButton("Submit Request") { _, _ ->
                val name = etName.text.toString().trim()
                val phone = etPhone.text.toString().trim()
                val issue = spinner.selectedItem?.toString() ?: issues[0]
                val notes = etNotes.text.toString().trim()
                submitTicketToServer(name, phone, issue, notes)
            }
            .setNegativeButton(s.btnCancelConnect, null)
            .show()
    }

    private fun submitTicketToServer(name: String, phone: String, issue: String, notes: String) {
        val diag = latestDiagnostics
        val bodyJson = JSONObject().apply {
            put("customerName", name)
            put("phone", phone)
            put("issue", issue)
            put("notes", notes)
            if (diag != null) {
                put(
                    "diagnostics",
                    JSONObject().apply {
                        put("wifiName", diag.wifiName)
                        put("routerIp", diag.routerIp)
                        if (diag.signalDbm != null) put("signalDbm", diag.signalDbm)
                        put("bandLabel", diag.bandLabel)
                        if (diag.packetLossPct != null) put("packetLossPct", diag.packetLossPct)
                        if (diag.routerLatencyMs != null) put("gatewayLatencyMs", diag.routerLatencyMs)
                        put("deviceModel", NetworkUtils.deviceDisplayName())
                    }
                )
            }
        }
        postPublicJson(
            endpointPath = "/api/tickets",
            bodyJson = bodyJson,
            fallbackError = "Could not send request. Check internet or use WhatsApp.",
            onSuccess = { parsed ->
                val tid = parsed.optJSONObject("ticket")?.optString("id").orEmpty()
                "Request $tid received! Support will call you soon."
            }
        )
    }

    private fun postPublicJson(
        endpointPath: String,
        bodyJson: JSONObject,
        fallbackError: String,
        onSuccess: (JSONObject) -> String
    ) {
        lifecycleScope.launch(Dispatchers.IO) {
            val baseUrl = EndpointVault.httpsBaseUrl()
            var feedback = fallbackError
            for (client in buildServerClients()) {
                try {
                    val req = Request.Builder()
                        .url("$baseUrl$endpointPath")
                        .post(bodyJson.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
                        .build()
                    client.newCall(req).execute().use { resp ->
                        val text = resp.body?.string() ?: ""
                        val parsed = runCatching { JSONObject(text) }.getOrNull()
                        if (resp.isSuccessful && parsed?.optBoolean("ok", false) == true) {
                            feedback = onSuccess(parsed)
                            withContext(Dispatchers.Main) {
                                Toast.makeText(this@MainActivity, feedback, Toast.LENGTH_LONG).show()
                            }
                            return@launch
                        } else if (parsed != null && parsed.has("error")) {
                            feedback = parsed.optString("error", feedback)
                            withContext(Dispatchers.Main) {
                                Toast.makeText(this@MainActivity, feedback, Toast.LENGTH_LONG).show()
                            }
                            return@launch
                        }
                    }
                } catch (_: Exception) {
                }
            }
            withContext(Dispatchers.Main) {
                Toast.makeText(this@MainActivity, feedback, Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun showFieldFetcherDialog() {
        val s = currentStrings()
        val scroll = ScrollView(this)
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(52, 24, 52, 16)
        }
        scroll.addView(container)

        val progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = true
        }
        val tvSummary = TextView(this).apply {
            text = "Collecting Wi-Fi scan, Wi-Fi speedtest, and mobile signal/speed..."
            textSize = 13f
            setPadding(0, 12, 0, 16)
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.text_primary))
        }
        val etName = EditText(this).apply { hint = "Customer Name (optional)" }
        val etPhone = EditText(this).apply {
            hint = "Mobile Number (optional, 10 digits)"
            inputType = android.text.InputType.TYPE_CLASS_PHONE
        }
        val etNotes = EditText(this).apply { hint = "Location / issue note (optional)" }

        container.addView(progressBar)
        container.addView(tvSummary)
        container.addView(etName)
        container.addView(etPhone)
        container.addView(etNotes)

        var readyPayload: JSONObject? = null
        var probeJob: Job? = null

        val dlg = AlertDialog.Builder(this)
            .setTitle(s.toolDiagnosticsFetcher)
            .setView(scroll)
            .setPositiveButton(s.sendReportToIsp) { _, _ ->
                val payload = readyPayload ?: return@setPositiveButton
                payload.put("customerName", etName.text.toString().trim().ifBlank { "Customer" })
                payload.put("phone", etPhone.text.toString().trim())
                payload.put("notes", etNotes.text.toString().trim())
                postPublicJson(
                    endpointPath = "/api/diagnostics-report",
                    bodyJson = payload,
                    fallbackError = "Could not upload diagnostics report. Check internet.",
                    onSuccess = { parsed ->
                        val rid = parsed.optJSONObject("report")?.optString("id").orEmpty()
                        "Report $rid sent to ISP!"
                    }
                )
            }
            .setNegativeButton(s.troubleshootOk, null)
            .create()

        dlg.setOnDismissListener { probeJob?.cancel() }
        dlg.show()
        val sendBtn = dlg.getButton(AlertDialog.BUTTON_POSITIVE)
        sendBtn.isEnabled = false

        probeJob = lifecycleScope.launch {
            val resultPair = withContext(Dispatchers.IO) {
                val diag = NetworkUtils.collectDiagnostics(this@MainActivity, heldCellularNetwork)
                val nearby = NetworkUtils.scanNearbyWifi(this@MainActivity)
                val mobileRadio = NetworkUtils.collectMobileRadioInfo(this@MainActivity, heldCellularNetwork)
                val wifiNet = NetworkUtils.findActiveWifiNetwork(connectivityManager)
                val cellNet = heldCellularNetwork ?: NetworkUtils.findActiveCellularNetwork(connectivityManager)
                val wifiSpeed = if (wifiNet != null && diag.wifiHasInternet) {
                    NetworkUtils.runSpeedProbe(wifiNet, downloadBytes = 1_048_576, uploadBytes = 262_144)
                } else {
                    SpeedProbeResult(null, null, null)
                }
                val cellSpeed = if (cellNet != null) {
                    NetworkUtils.runSpeedProbe(cellNet, downloadBytes = 524_288, uploadBytes = 131_072)
                } else {
                    SpeedProbeResult(null, null, null)
                }

                val nearbyArr = JSONArray()
                for (ap in nearby) {
                    nearbyArr.put(
                        JSONObject().apply {
                            put("ssid", ap.ssid)
                            put("band", ap.band)
                            if (ap.channel != null) put("channel", ap.channel)
                            put("rssiDbm", ap.rssiDbm)
                            put("frequencyMhz", ap.frequencyMhz)
                        }
                    )
                }

                val json = JSONObject().apply {
                    put("deviceModel", NetworkUtils.deviceDisplayName())
                    put(
                        "wifi",
                        JSONObject().apply {
                            put("ssid", diag.wifiName)
                            if (NetworkUtils.isPrivateLanIp(diag.routerIp)) put("gatewayIp", diag.routerIp)
                            if (diag.signalDbm != null) put("rssiDbm", diag.signalDbm)
                            put("quality", diag.signalQuality)
                            put("band", diag.bandLabel)
                            if (diag.linkSpeedMbps != null) put("linkSpeedMbps", diag.linkSpeedMbps)
                            if (diag.routerLatencyMs != null) put("gatewayPingMs", diag.routerLatencyMs)
                            if (diag.packetLossPct != null) put("packetLossPct", diag.packetLossPct)
                            if (wifiSpeed.downloadMbps != null) put("downloadMbps", wifiSpeed.downloadMbps)
                            if (wifiSpeed.uploadMbps != null) put("uploadMbps", wifiSpeed.uploadMbps)
                            if (wifiSpeed.pingMs != null) put("serverPingMs", wifiSpeed.pingMs)
                        }
                    )
                    put(
                        "mobile",
                        JSONObject().apply {
                            put("networkType", mobileRadio.networkType)
                            if (mobileRadio.signalDbm != null) put("signalDbm", mobileRadio.signalDbm)
                            if (mobileRadio.signalLevel != null) put("signalLevel", mobileRadio.signalLevel)
                            if (mobileRadio.downstreamKbps != null) put("downstreamKbps", mobileRadio.downstreamKbps)
                            if (cellSpeed.downloadMbps != null) put("downloadMbps", cellSpeed.downloadMbps)
                            if (cellSpeed.uploadMbps != null) put("uploadMbps", cellSpeed.uploadMbps)
                            if (cellSpeed.pingMs != null) put("serverPingMs", cellSpeed.pingMs)
                        }
                    )
                    put("nearbyWifi", nearbyArr)
                }

                val summaryText = buildString {
                    append("• Wi-Fi: ${diag.wifiName}")
                    if (diag.signalDbm != null) append(" (${diag.signalDbm} dBm · ${diag.bandLabel})")
                    append("\n")
                    append(
                        if (wifiSpeed.downloadMbps != null || wifiSpeed.uploadMbps != null) {
                            "  Wi-Fi Speed: ↓ ${wifiSpeed.downloadMbps ?: "--"} Mbps · ↑ ${wifiSpeed.uploadMbps ?: "--"} Mbps (${wifiSpeed.pingMs ?: "--"} ms)\n"
                        } else if (!diag.wifiHasInternet) {
                            "  Wi-Fi Speed: No internet on Wi-Fi\n"
                        } else {
                            "  Wi-Fi Speed: Probe skipped\n"
                        }
                    )
                    append("• Mobile (${mobileRadio.networkType}): ")
                    append(mobileRadio.signalDbm?.let { "$it dBm" } ?: "Signal N/A")
                    if (mobileRadio.signalLevel != null) append(" (${mobileRadio.signalLevel}/4 bars)")
                    append("\n")
                    append(
                        if (cellSpeed.downloadMbps != null || cellSpeed.uploadMbps != null) {
                            "  Mobile Speed: ↓ ${cellSpeed.downloadMbps ?: "--"} Mbps · ↑ ${cellSpeed.uploadMbps ?: "--"} Mbps (${cellSpeed.pingMs ?: "--"} ms)\n"
                        } else {
                            "  Mobile Speed: Data idle/unavailable\n"
                        }
                    )
                    append("• Nearby Wi-Fi Found (${nearby.size}):\n")
                    if (nearby.isEmpty()) {
                        append("  None visible (enable Location permission to include Wi-Fi scan)")
                    } else {
                        for (ap in nearby.take(8)) {
                            val ch = ap.channel?.let { "Ch $it" } ?: ""
                            append("  - ${ap.ssid} [$ch ${ap.band}] ${ap.rssiDbm} dBm\n")
                        }
                    }
                }.trim()

                Pair(json, summaryText)
            }

            if (!dlg.isShowing) return@launch
            progressBar.visibility = View.GONE
            readyPayload = resultPair.first
            tvSummary.text = resultPair.second
            sendBtn.isEnabled = true
        }
    }

    private fun fetchAppConfig() {
        lifecycleScope.launch(Dispatchers.IO) {
            val baseUrl = EndpointVault.httpsBaseUrl()
            for (client in buildServerClients()) {
                try {
                    val req = Request.Builder()
                        .url("$baseUrl/api/app-config")
                        .get()
                        .build()
                    val payload = client.newCall(req).execute().use { resp ->
                        if (resp.isSuccessful) resp.body?.string() else null
                    }
                    if (!payload.isNullOrBlank()) {
                        val json = JSONObject(payload)
                        val branding = json.optJSONObject("branding")
                        if (branding != null) {
                            appConfigFetchedOnce = true
                            applyServerBrandingJson(branding)
                        }
                        val upd = json.optJSONObject("appUpdate")
                        if (upd != null) {
                            val latestCode = upd.optLong("latestVersionCode", 0L)
                            val latestName = upd.optString("latestVersionName", "").trim()
                            val updUrl = upd.optString("updateUrl", "").trim()
                            val currentCode = runCatching {
                                val pi = packageManager.getPackageInfo(packageName, 0)
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) pi.longVersionCode else @Suppress("DEPRECATION") pi.versionCode.toLong()
                            }.getOrDefault(0L)
                            if (latestCode > currentCode && WebPortalActivity.isAllowedHttpsUrl(updUrl)) {
                                availableUpdateUrl = updUrl
                                availableUpdateName = latestName
                                runOnUiThread {
                                    cardAppUpdateBanner.visibility = View.VISIBLE
                                    tvAppUpdateText.text = if (latestName.isNotBlank()) {
                                        "${currentStrings().updateAvailableLabel} (v$latestName)"
                                    } else {
                                        currentStrings().updateAvailableLabel
                                    }
                                }
                            }
                        }
                        if (branding != null) return@launch
                    }
                } catch (_: Exception) {
                }
            }
        }
    }

    private fun extractDeepLinkCode(incomingIntent: Intent?) {
        val data = incomingIntent?.data ?: return
        val scheme = data.scheme?.lowercase()
        val host = data.host?.lowercase()
        if (scheme == "mysundaram" && host == "open") {
            val code = data.getQueryParameter("code")?.trim().orEmpty()
            if (Regex("^\\d{6}$").matches(code)) {
                if (TunnelStateBus.state.value.phase == TunnelPhase.IDLE) {
                    if (latestDiagnostics?.canStartSupport == true) {
                        pendingDeepLinkCode = null
                        showOtpBottomSheet(code)
                    } else {
                        pendingDeepLinkCode = code
                        refreshDiagnostics()
                    }
                }
            }
        }
    }

    private fun buildDiagnosticsMessage(includeAdvice: Boolean): String {
        val diag = latestDiagnostics
        return if (diag == null) {
            "App: My Sundaram ($brandCompanyName)\nStatus: Checking Wi-Fi diagnostics..."
        } else {
            buildString {
                append("Support Diagnostics — $brandCompanyName\n")
                append(NetworkUtils.buildTroubleshootReport(diag))
                if (includeAdvice) {
                    append("\nDevice: ${NetworkUtils.deviceDisplayName()}")
                }
            }
        }
    }

    private fun openWhatsAppWithText(message: String) {
        val digits = brandSupportWhatsapp.filter { it.isDigit() }.ifBlank { "919932978787" }
        val encoded = URLEncoder.encode(message, "UTF-8")
        val uri = Uri.parse("https://api.whatsapp.com/send?phone=$digits&text=$encoded")
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
            .onFailure { Toast.makeText(this, "No browser or WhatsApp app found", Toast.LENGTH_SHORT).show() }
    }

    private fun openWhatsAppDiagnostics() {
        openWhatsAppWithText(buildDiagnosticsMessage(includeAdvice = true))
    }

    private fun openWhatsAppNewConnection() {
        val msg = "Hello $brandCompanyName team, I would like to inquire about a new broadband fiber connection or plan upgrade / refer a friend."
        openWhatsAppWithText(msg)
    }

    private fun callSupportPhone() {
        val tel = brandSupportPhone.filter { it.isDigit() || it == '+' }.ifBlank { "+919932978787" }
        runCatching { startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:$tel"))) }
            .onFailure { Toast.makeText(this, "Phone dialer unavailable", Toast.LENGTH_SHORT).show() }
    }

    private fun runAutoTroubleshooter() {
        val s = currentStrings()
        btnToolTroubleshooter.isEnabled = false
        lifecycleScope.launch {
            val fresh = withContext(Dispatchers.IO) {
                NetworkUtils.collectDiagnostics(this@MainActivity, heldCellularNetwork)
            }
            latestDiagnostics = fresh
            renderDiagnosticsSnapshot(fresh)
            btnToolTroubleshooter.isEnabled = true

            val report = NetworkUtils.buildTroubleshootReport(fresh)
            AlertDialog.Builder(this@MainActivity)
                .setTitle(s.troubleshootTitle)
                .setMessage(report)
                .setNegativeButton(s.toolDiagnosticsFetcher) { _, _ ->
                    showFieldFetcherDialog()
                }
                .setNeutralButton(s.toolWhatsapp) { _, _ ->
                    openWhatsAppDiagnostics()
                }
                .setPositiveButton(s.troubleshootOk, null)
                .show()
        }
    }

    private fun showPhotoPickerChooser() {
        val s = currentStrings()
        val options = arrayOf(s.photoOptionCamera, s.photoOptionGallery)
        AlertDialog.Builder(this)
            .setTitle(s.photoPickerTitle)
            .setItems(options) { _, which ->
                if (which == 0) {
                    runCatching { cameraPreviewLauncher.launch(null) }
                        .onFailure { Toast.makeText(this, "Camera unavailable on this device", Toast.LENGTH_SHORT).show() }
                } else {
                    runCatching { galleryPickerLauncher.launch("image/*") }
                        .onFailure { Toast.makeText(this, "Gallery unavailable", Toast.LENGTH_SHORT).show() }
                }
            }
            .setNegativeButton(s.btnCancelConnect, null)
            .show()
    }

    private fun decodeAndUploadRouterUri(uri: Uri) {
        lifecycleScope.launch(Dispatchers.IO) {
            val decoded = try {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                contentResolver.openInputStream(uri)?.use { stream ->
                    BitmapFactory.decodeStream(stream, null, bounds)
                }
                var sample = 1
                while (bounds.outWidth / sample > 1280 || bounds.outHeight / sample > 1280) {
                    sample *= 2
                }
                val opts = BitmapFactory.Options().apply { inSampleSize = sample }
                contentResolver.openInputStream(uri)?.use { stream ->
                    BitmapFactory.decodeStream(stream, null, opts)
                }
            } catch (_: Exception) {
                null
            }
            if (decoded == null) {
                withContext(Dispatchers.Main) {
                    Toast.makeText(this@MainActivity, currentStrings().photoFailedToast, Toast.LENGTH_SHORT).show()
                }
                return@launch
            }
            uploadRouterBitmap(decoded, "ONU / Router Photo")
        }
    }

    private fun uploadRouterBitmap(sourceBitmap: Bitmap, caption: String) {
        lifecycleScope.launch(Dispatchers.IO) {
            val encodedB64 = try {
                val maxSide = maxOf(sourceBitmap.width, sourceBitmap.height).coerceAtLeast(1)
                val scaled = if (maxSide > 640) {
                    val scale = 640f / maxSide
                    Bitmap.createScaledBitmap(
                        sourceBitmap,
                        (sourceBitmap.width * scale).toInt().coerceAtLeast(1),
                        (sourceBitmap.height * scale).toInt().coerceAtLeast(1),
                        true
                    )
                } else {
                    sourceBitmap
                }
                var outBytes = ByteArray(0)
                for (q in listOf(80, 62, 45)) {
                    val baos = ByteArrayOutputStream()
                    scaled.compress(Bitmap.CompressFormat.JPEG, q, baos)
                    outBytes = baos.toByteArray()
                    if (outBytes.size <= 420_000) break
                }
                if (outBytes.isNotEmpty() && outBytes.size <= 500_000) {
                    Base64.encodeToString(outBytes, Base64.NO_WRAP)
                } else {
                    null
                }
            } catch (_: Exception) {
                null
            }

            withContext(Dispatchers.Main) {
                if (encodedB64.isNullOrBlank()) {
                    Toast.makeText(this@MainActivity, currentStrings().photoFailedToast, Toast.LENGTH_SHORT).show()
                    return@withContext
                }
                val intent = Intent(this@MainActivity, TunnelService::class.java).apply {
                    action = TunnelService.ACTION_SEND_PHOTO
                    putExtra(TunnelService.EXTRA_PHOTO_B64, encodedB64)
                    putExtra(TunnelService.EXTRA_PHOTO_CAPTION, caption)
                }
                runCatching { startService(intent) }
                Toast.makeText(this@MainActivity, currentStrings().photoSentToast, Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun startTunnelService(code: String, companyName: String, techDisplayName: String) {
        val intent = Intent(this, TunnelService::class.java).apply {
            action = TunnelService.ACTION_START
            putExtra(TunnelService.EXTRA_CODE, code)
            putExtra(TunnelService.EXTRA_COMPANY_NAME, companyName)
            putExtra(TunnelService.EXTRA_TECH_NAME, techDisplayName)
        }
        ContextCompat.startForegroundService(this, intent)
    }

    private fun stopTunnelService() {
        val intent = Intent(this, TunnelService::class.java).apply {
            action = TunnelService.ACTION_STOP
        }
        startService(intent)
    }
}
