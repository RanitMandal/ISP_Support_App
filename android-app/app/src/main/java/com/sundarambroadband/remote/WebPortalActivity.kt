package com.sundarambroadband.remote

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity

/**
 * In-app HTTPS-only portal viewer for Speed Test, Self-Care, Plans, and TV/OTT pages.
 * Blocks non-HTTPS navigation (file://, content://, javascript:, clear HTTP) inside the WebView.
 */
class WebPortalActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var progressBar: ProgressBar
    private var initialHttpsUrl: String = ""

    companion object {
        private const val EXTRA_TITLE = "extra_title"
        private const val EXTRA_URL = "extra_url"

        fun isAllowedHttpsUrl(rawUrl: String?): Boolean {
            if (rawUrl.isNullOrBlank()) return false
            return try {
                val uri = Uri.parse(rawUrl.trim())
                uri.scheme.equals("https", ignoreCase = true) && !uri.host.isNullOrBlank()
            } catch (_: Exception) {
                false
            }
        }

        fun launch(context: Context, title: String, httpsUrl: String) {
            if (!isAllowedHttpsUrl(httpsUrl)) return
            val intent = Intent(context, WebPortalActivity::class.java).apply {
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_URL, httpsUrl.trim())
            }
            context.startActivity(intent)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_web_portal)

        val title = intent.getStringExtra(EXTRA_TITLE)?.trim().orEmpty().ifEmpty { "Portal" }
        val url = intent.getStringExtra(EXTRA_URL)?.trim().orEmpty()
        if (!isAllowedHttpsUrl(url)) {
            Toast.makeText(this, "Invalid portal URL", Toast.LENGTH_SHORT).show()
            finish()
            return
        }
        initialHttpsUrl = url

        findViewById<TextView>(R.id.tvWebTitle).text = title
        progressBar = findViewById(R.id.webProgress)
        webView = findViewById(R.id.webPortalView)

        findViewById<Button>(R.id.btnWebBack).setOnClickListener {
            if (webView.canGoBack()) webView.goBack() else finish()
        }
        findViewById<Button>(R.id.btnWebRefresh).setOnClickListener {
            webView.reload()
        }
        findViewById<Button>(R.id.btnWebExternal).setOnClickListener {
            val current = webView.url?.takeIf { isAllowedHttpsUrl(it) } ?: initialHttpsUrl
            try {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(current)))
            } catch (_: Exception) {
                Toast.makeText(this, "No browser app found", Toast.LENGTH_SHORT).show()
            }
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                progressBar.progress = newProgress
                progressBar.visibility = if (newProgress in 1..99) View.VISIBLE else View.GONE
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                progressBar.visibility = View.VISIBLE
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                progressBar.visibility = View.GONE
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val targetUri = request?.url ?: return true
                val scheme = targetUri.scheme?.lowercase() ?: return true
                if (scheme == "https") {
                    val host = targetUri.host?.lowercase().orEmpty()
                    if (host == "wa.me" || host == "api.whatsapp.com") {
                        return openExternalUri(targetUri)
                    }
                    return false
                }
                if (scheme == "tel" || scheme == "upi") {
                    return openExternalUri(targetUri)
                }
                // Block non-HTTPS schemes such as http://, file://, content://, javascript:
                return true
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    finish()
                }
            }
        })

        webView.loadUrl(initialHttpsUrl)
    }

    private fun openExternalUri(uri: Uri): Boolean {
        return try {
            val action = if (uri.scheme.equals("tel", ignoreCase = true)) Intent.ACTION_DIAL else Intent.ACTION_VIEW
            startActivity(Intent(action, uri))
            true
        } catch (_: Exception) {
            true
        }
    }

    override fun onDestroy() {
        webView.stopLoading()
        webView.destroy()
        super.onDestroy()
    }
}
