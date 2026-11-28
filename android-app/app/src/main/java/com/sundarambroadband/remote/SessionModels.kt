package com.sundarambroadband.remote

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

enum class TunnelPhase {
    IDLE,
    CONNECTING,
    ACTIVE,
    FINISHED,
    ERROR
}

data class ActivityEntry(
    val timeLabel: String,
    val message: String
)

data class TunnelUiState(
    val phase: TunnelPhase = TunnelPhase.IDLE,
    val code: String = "",
    val companyName: String = "Sundaram Broadband",
    val techDisplayName: String = "",
    val routerIp: String = "192.168.0.1",
    val routerPort: Int = 80,
    val routerScheme: String = "http",
    val wifiName: String = "Checking...",
    val internetPath: String = "Checking...",
    val expiresAtMs: Long = 0L,
    val bytesUsed: Long = 0L,
    val stepRouterReady: Boolean = false,
    val stepInternetReady: Boolean = false,
    val stepServerReady: Boolean = false,
    val statusNote: String = "",
    val finishReason: String = "",
    val secondaryRouters: List<String> = emptyList(),
    val photosSent: Int = 0,
    val logs: List<ActivityEntry> = emptyList()
)

object TunnelStateBus {
    private val _state = MutableStateFlow(TunnelUiState())
    val state: StateFlow<TunnelUiState> = _state.asStateFlow()

    @Volatile
    var activeBrandLogo: android.graphics.Bitmap? = null

    fun update(transform: (TunnelUiState) -> TunnelUiState) {
        _state.value = transform(_state.value)
    }

    fun reset() {
        activeBrandLogo = null
        _state.value = TunnelUiState()
    }
}
