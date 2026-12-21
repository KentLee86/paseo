package sh.paseo.compression

import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PaseoCompressionModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PaseoCompression")

    Function("encodeBase64") { input: ByteArray ->
      Base64.encodeToString(input, Base64.NO_WRAP)
    }

    Function("decodeBase64") { input: String ->
      Base64.decode(input, Base64.DEFAULT)
    }

    AsyncFunction("deflateRaw") { input: ByteArray, level: Int? ->
      DeflateRawCodec.deflate(input, level ?: DeflateRawCodec.DEFAULT_LEVEL)
    }

    AsyncFunction("inflateRaw") { input: ByteArray, maxOutputBytes: Int ->
      DeflateRawCodec.inflate(input, maxOutputBytes)
    }
  }
}
