package `fun`.upup.musicfree.drive

import android.content.pm.PackageManager
import android.net.Uri
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule
import com.microsoft.identity.client.*
import com.microsoft.identity.client.exception.MsalException
import `fun`.upup.musicfree.specs.NativeDriveSpec
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors

@ReactModule(name = NativeDriveModule.NAME)
class NativeDriveModule(private val context: ReactApplicationContext) : NativeDriveSpec(context) {
    companion object {
        const val NAME = "NativeDrive"
        private const val AUTHORITY = "https://login.microsoftonline.com/consumers"
        private val scopes = listOf("https://graph.microsoft.com/Files.Read")
    }

    private val worker = Executors.newSingleThreadExecutor()

    // Entra Android 回调与实际安装包的签名一致。这个文件只包含公开配置。
    @Suppress("DEPRECATION")
    private val client by lazy {
        val pkg = context.packageName
        val signature = context.packageManager.getPackageInfo(pkg, PackageManager.GET_SIGNATURES)
            .signatures!!.single().toByteArray()
        val hash = Base64.encodeToString(MessageDigest.getInstance("SHA-1").digest(signature), Base64.NO_WRAP)
        val config = File(context.noBackupFilesDir, "musix-msal.json")
        config.writeText("""
            {
              "client_id": "99d8805d-b477-467b-88f8-d31fb425ffec",
              "redirect_uri": "msauth://$pkg/${Uri.encode(hash)}",
              "broker_redirect_uri_registered": false,
              "account_mode": "SINGLE",
              "authorization_user_agent": "BROWSER",
              "authorities": [{"type":"AAD","audience":{"type":"PersonalMicrosoftAccount"}}]
            }
        """.trimIndent())
        PublicClientApplication.createSingleAccountPublicClientApplication(context.applicationContext, config)
    }

    private fun complete(result: IAuthenticationResult, promise: Promise) {
        promise.resolve(Arguments.createMap().apply {
            putString("account", result.account.id)
            putString("token", result.accessToken)
        })
    }

    private fun execute(promise: Promise, action: () -> Unit) {
        worker.execute {
            try {
                action()
            } catch (e: MsalException) {
                promise.reject("MSAL", e.errorCode)
            } catch (e: InterruptedException) {
                Thread.currentThread().interrupt()
                promise.reject("MSAL", "Interrupted")
            } catch (e: Exception) {
                // RN 边界必须结束 Promise，不能把 SDK 异常中的账户或 URL 带入 JS 日志。
                promise.reject("MSAL_CONFIG", e.javaClass.simpleName)
            }
        }
    }

    override fun session(interactive: Boolean, promise: Promise) = execute(promise) {
        val app = client
        val account = app.currentAccount.currentAccount
        if (account != null) {
            val result = app.acquireTokenSilent(
                AcquireTokenSilentParameters.Builder().forAccount(account).withScopes(scopes)
                    .fromAuthority(AUTHORITY).build()
            )
            complete(result, promise)
        } else if (!interactive) {
            promise.reject("MSAL", "Login required")
        } else {
            val activity = context.currentActivity ?: error("No foreground activity")
            app.signIn(SignInParameters.builder().withActivity(activity).withScopes(scopes)
                .withCallback(object : AuthenticationCallback {
                    override fun onSuccess(result: IAuthenticationResult) = complete(result, promise)
                    override fun onError(error: MsalException) = promise.reject("MSAL", error.errorCode)
                    override fun onCancel() = promise.reject("MSAL", "Cancelled")
                }).build())
        }
    }

    override fun signOut(promise: Promise) = execute(promise) {
        if (client.currentAccount.currentAccount != null && !client.signOut()) {
            promise.reject("MSAL", "Sign out failed")
        } else promise.resolve(null)
    }

    override fun invalidate() {
        worker.shutdown()
        super.invalidate()
    }
}
