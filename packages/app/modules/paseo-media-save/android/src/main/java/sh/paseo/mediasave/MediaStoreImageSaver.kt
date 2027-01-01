package sh.paseo.mediasave

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException

object MediaStoreImageSaver {
  private const val BUFFER_BYTES = 64 * 1024
  private const val GALLERY_SUBFOLDER = "Paseo"

  private val EXTENSION_BY_MIME = mapOf(
    "image/jpeg" to ".jpg",
    "image/jpg" to ".jpg",
    "image/png" to ".png",
    "image/webp" to ".webp",
    "image/gif" to ".gif",
    "image/avif" to ".avif",
    "image/heic" to ".heic",
    "image/heif" to ".heif",
    "image/bmp" to ".bmp",
    "image/tiff" to ".tiff",
  )

  fun sanitizeFileName(fileName: String, mimeType: String): String {
    val cleaned = fileName
      .trim()
      .replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]+"), "_")
      .trim('.')
      .ifBlank { "paseo-image" }
    val normalizedMime = mimeType.trim().lowercase()
    val expectedExt = EXTENSION_BY_MIME[normalizedMime]
    val dotIndex = cleaned.lastIndexOf('.')
    val hasExtension = dotIndex > 0 && dotIndex < cleaned.length - 1
    if (hasExtension) {
      return cleaned
    }
    return if (expectedExt != null) "$cleaned$expectedExt" else "$cleaned.img"
  }

  fun resolveSourceFile(sourcePath: String): File {
    val trimmed = sourcePath.trim()
    val path = if (trimmed.startsWith("file://", ignoreCase = true)) {
      Uri.parse(trimmed).path ?: throw FileNotFoundException("Invalid file URI: $sourcePath")
    } else {
      trimmed
    }
    val file = File(path)
    if (!file.exists() || !file.isFile || file.length() <= 0L) {
      throw FileNotFoundException("Source image file is missing or empty: $path")
    }
    return file
  }

  fun saveFileToPictures(
    context: Context,
    sourcePath: String,
    fileName: String,
    mimeType: String,
  ): String? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      return null
    }
    val sourceFile = resolveSourceFile(sourcePath)
    val safeMime = mimeType.trim().ifBlank { "image/jpeg" }
    val safeName = sanitizeFileName(fileName, safeMime)
    val relativePath = "${Environment.DIRECTORY_PICTURES}/$GALLERY_SUBFOLDER"
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
      put(MediaStore.MediaColumns.MIME_TYPE, safeMime)
      put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI
    val itemUri = resolver.insert(collection, values)
      ?: throw IllegalStateException("MediaStore failed to allocate destination entry.")
    try {
      val output = resolver.openOutputStream(itemUri, "w")
        ?: throw IllegalStateException("MediaStore failed to open destination stream.")
      output.use { out ->
        FileInputStream(sourceFile).use { input ->
          val buffer = ByteArray(BUFFER_BYTES)
          while (true) {
            val read = input.read(buffer)
            if (read <= 0) break
            out.write(buffer, 0, read)
          }
          out.flush()
        }
      }
      val publish = ContentValues().apply {
        put(MediaStore.MediaColumns.IS_PENDING, 0)
      }
      resolver.update(itemUri, publish, null, null)
      return itemUri.toString()
    } catch (error: Throwable) {
      resolver.delete(itemUri, null, null)
      throw error
    }
  }
}
