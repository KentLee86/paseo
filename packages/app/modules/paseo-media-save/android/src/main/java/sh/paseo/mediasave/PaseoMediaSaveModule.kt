package sh.paseo.mediasave

import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PaseoMediaSaveModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PaseoMediaSave")

    AsyncFunction("saveImageToGallery") { sourcePath: String, fileName: String, mimeType: String ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      MediaStoreImageSaver.saveFileToPictures(context, sourcePath, fileName, mimeType)
    }
  }
}
