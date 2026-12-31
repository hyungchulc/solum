package dev.solum.homeline

import android.annotation.SuppressLint
import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509TrustManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** See `src/phone/home.ts`. The bytes are made and read there, so that both systems do the same and a test can look at it. */
class HomeLineModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("HomeLine")

    AsyncFunction("exchange") Coroutine { host: String, port: Int, key: String, request: ByteArray, connectMs: Int, waitMs: Int ->
      withContext(Dispatchers.IO) { exchange(host, port, key, request, connectMs, waitMs) }
    }

    AsyncFunction("networks") Coroutine { ->
      withContext(Dispatchers.IO) {
        near().flatMap { (_, link) -> link.linkAddresses }.filter { it.address is Inet4Address }.map { mapOf("address" to it.address.hostAddress, "prefix" to it.prefixLength) }
      }
    }
  }

  /** Wi-Fi and a cable. Not the mobile network and no VPN. */
  @Suppress("DEPRECATION")
  private fun near(): List<Pair<Network, LinkProperties>> {
    val all = appContext.reactContext?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return emptyList()
    return all.allNetworks.mapNotNull { network ->
      val can = all.getNetworkCapabilities(network) ?: return@mapNotNull null
      if (can.hasTransport(NetworkCapabilities.TRANSPORT_VPN) || !can.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && !can.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) null
      else all.getLinkProperties(network)?.let { network to it }
    }
  }

  private fun exchange(host: String, port: Int, key: String, request: ByteArray, connectMs: Int, waitMs: Int): ByteArray {
    val answer = ByteArrayOutputStream()
    var sent = false
    try {
      Socket().use { line ->
        // The system can prefer the mobile network when the Wi-Fi at home has no internet.
        try { near().firstOrNull()?.first?.bindSocket(line) } catch (_: IOException) { }
        // Numbers only, so nothing is looked up.
        val numbers = host.split(".").map { it.toInt().toByte() }.toByteArray()
        line.connect(InetSocketAddress(InetAddress.getByAddress(numbers), port), connectMs)
        line.soTimeout = connectMs
        val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(OnlyThis(key)), null) }
        (tls.socketFactory.createSocket(line, host, port, true) as SSLSocket).use { socket ->
          socket.enabledProtocols = arrayOf("TLSv1.3")
          socket.startHandshake()
          if (request.isEmpty()) return ByteArray(0)
          socket.soTimeout = waitMs
          sent = true
          socket.outputStream.apply { write(request); flush() }
          val part = ByteArray(64 * 1024)
          while (answer.size() < MOST) {
            val length = socket.inputStream.read(part)
            if (length < 0) break
            answer.write(part, 0, length)
          }
        }
      }
    } catch (error: Exception) {
      // Whether what is there is whole, its length says.
      if (answer.size() == 0) throw CodedException(if (sent) "ERR_BROKEN" else "ERR_UNSENT", "The computer at home was not reached", error)
    }
    return answer.toByteArray()
  }

  private companion object {
    /** More than any answer of solumd. */
    const val MOST = 32 * 1024 * 1024
  }
}

/**
 * Solum makes its certificate itself, so nobody has signed it, and its names and dates are the same everywhere. What counts is the public
 * key, and that is compared before anything is sent.
 */
@SuppressLint("CustomX509TrustManager")
private class OnlyThis(private val key: String) : X509TrustManager {
  override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
    val hash = MessageDigest.getInstance("SHA-256").digest(chain[0].publicKey.encoded)
    if (Base64.encodeToString(hash, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP) != key) throw CertificateException("Another computer")
  }
  override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = throw CertificateException("Nobody comes in here")
  override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}
