package sh.paseo.mediasave

import android.content.ContentProvider
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.io.FileNotFoundException

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [34])
class MediaStoreImageSaverTest {
  private val context: Context = RuntimeEnvironment.getApplication()

  class FakeMediaProvider : ContentProvider() {
    data class Row(
      val values: ContentValues,
      val backingFile: File,
    )

    val rows = linkedMapOf<Long, Row>()
    var failOpenOutput = false
    private var nextId = 1L

    override fun onCreate(): Boolean = true

    override fun insert(uri: Uri, values: ContentValues?): Uri {
      val id = nextId++
      val file = File(context!!.cacheDir, "fake-media-$id.bin")
      rows[id] = Row(ContentValues(values ?: ContentValues()), file)
      return ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id)
    }

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
      if (failOpenOutput && mode.contains("w")) {
        throw IllegalStateException("Simulated stream failure")
      }
      val id = ContentUris.parseId(uri)
      val row = rows[id] ?: throw FileNotFoundException("Unknown media URI: $uri")
      val flags =
        if (mode.contains("w")) {
          ParcelFileDescriptor.MODE_CREATE or
            ParcelFileDescriptor.MODE_TRUNCATE or
            ParcelFileDescriptor.MODE_READ_WRITE
        } else {
          ParcelFileDescriptor.MODE_READ_ONLY
        }
      return ParcelFileDescriptor.open(row.backingFile, flags)
    }

    override fun update(
      uri: Uri,
      values: ContentValues?,
      selection: String?,
      selectionArgs: Array<out String>?,
    ): Int {
      val id = ContentUris.parseId(uri)
      val row = rows[id] ?: return 0
      if (values != null) {
        row.values.putAll(values)
      }
      return 1
    }

    override fun delete(
      uri: Uri,
      selection: String?,
      selectionArgs: Array<out String>?,
    ): Int {
      val id = ContentUris.parseId(uri)
      val removed = rows.remove(id) ?: return 0
      removed.backingFile.delete()
      return 1
    }

    override fun query(
      uri: Uri,
      projection: Array<out String>?,
      selection: String?,
      selectionArgs: Array<out String>?,
      sortOrder: String?,
    ): Cursor {
      val columns = projection ?: arrayOf(MediaStore.MediaColumns._ID)
      val cursor = MatrixCursor(columns)
      val targets =
        if (uri == MediaStore.Images.Media.EXTERNAL_CONTENT_URI) {
          rows.entries.toList()
        } else {
          val id = ContentUris.parseId(uri)
          rows[id]?.let { listOf(java.util.AbstractMap.SimpleEntry(id, it)) } ?: emptyList()
        }
      for ((id, row) in targets) {
        cursor.addRow(
          columns.map { column ->
            if (column == MediaStore.MediaColumns._ID) id else row.values.get(column)
          },
        )
      }
      return cursor
    }

    override fun getType(uri: Uri): String? = null
  }

  private lateinit var provider: FakeMediaProvider

  @Before
  fun setUp() {
    provider = Robolectric.buildContentProvider(FakeMediaProvider::class.java)
      .create("media")
      .get()
  }

  @Test
  fun sanitizesFileNameAndAppendsExtensionFromMimeType() {
    assertEquals("photo_1.png", MediaStoreImageSaver.sanitizeFileName("photo/1", "image/png"))
    assertEquals("image.jpg", MediaStoreImageSaver.sanitizeFileName("  image.jpg  ", "image/jpeg"))
    assertEquals("paseo-image.webp", MediaStoreImageSaver.sanitizeFileName("...", "image/webp"))
  }

  @Test
  fun savesOriginalBytesAndMarksMediaStoreEntryPublished() {
    val payload = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 1, 2, 3, 4, 5)
    val sourceFile = File(context.cacheDir, "sample-original.png").apply {
      writeBytes(payload)
    }

    val uriString = MediaStoreImageSaver.saveFileToPictures(
      context = context,
      sourcePath = Uri.fromFile(sourceFile).toString(),
      fileName = "folder/sample-original",
      mimeType = "image/png",
    )

    assertNotNull(uriString)
    val uri = Uri.parse(uriString)
    val savedBytes = context.contentResolver.openInputStream(uri)!!.use { it.readBytes() }
    assertArrayEquals(payload, savedBytes)

    val cursor = context.contentResolver.query(
      uri,
      arrayOf(
        MediaStore.MediaColumns.DISPLAY_NAME,
        MediaStore.MediaColumns.MIME_TYPE,
        MediaStore.MediaColumns.RELATIVE_PATH,
        MediaStore.MediaColumns.IS_PENDING,
      ),
      null,
      null,
      null,
    )!!
    cursor.use {
      assertTrue(it.moveToFirst())
      assertEquals("folder_sample-original.png", it.getString(0))
      assertEquals("image/png", it.getString(1))
      assertEquals("Pictures/Paseo", it.getString(2))
      assertEquals(0, it.getInt(3))
    }
  }

  @Test(expected = FileNotFoundException::class)
  fun throwsForMissingSourceFileWithoutCreatingMediaStoreEntry() {
    val missing = File(context.cacheDir, "does-not-exist.png")
    try {
      MediaStoreImageSaver.saveFileToPictures(
        context = context,
        sourcePath = Uri.fromFile(missing).toString(),
        fileName = "missing.png",
        mimeType = "image/png",
      )
    } finally {
      assertEquals(0, provider.rows.size)
    }
  }

  @Test(expected = IllegalStateException::class)
  fun deletesPendingEntryWhenStreamOpenFails() {
    val sourceFile = File(context.cacheDir, "fail-open.png").apply {
      writeBytes(byteArrayOf(1, 2, 3))
    }
    provider.failOpenOutput = true
    try {
      MediaStoreImageSaver.saveFileToPictures(
        context = context,
        sourcePath = Uri.fromFile(sourceFile).toString(),
        fileName = "fail-open.png",
        mimeType = "image/png",
      )
    } finally {
      assertEquals(0, provider.rows.size)
    }
  }
}
