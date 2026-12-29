package sh.paseo.drawbounds

import android.content.Context
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class PaseoDrawBoundsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PaseoDrawBounds")
    View(PaseoDrawBoundsView::class) {}
  }
}

/**
 * Tells Android that nothing inside this view's child reaches past the child's own box.
 *
 * React Native lets every view draw outside its parent (`clipChildren = false`), so Android cannot
 * tell how much of the window a change touches and draws all of it again. A child of a view that
 * clips has a box Android can trust: it draws that box alone, and when the box is outside a
 * scrolling viewport bounded the same way, or off the window, it draws no frame at all.
 */
class PaseoDrawBoundsView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  init {
    clipChildren = true
    clipToPadding = false
  }
}
