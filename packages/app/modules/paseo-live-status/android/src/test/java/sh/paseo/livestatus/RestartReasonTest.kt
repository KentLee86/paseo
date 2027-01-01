package sh.paseo.livestatus

import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RestartReasonTest {
  private fun reason(action: String?, enabled: Boolean = true, startOnBoot: Boolean = true) =
    BootReceiver.restartReason(action, enabled, startOnBoot)

  @Test fun bootNeedsBothSwitches() {
    assertEquals("boot", reason(Intent.ACTION_BOOT_COMPLETED))
    assertNull(reason(Intent.ACTION_BOOT_COMPLETED, startOnBoot = false))
    assertNull(reason(Intent.ACTION_BOOT_COMPLETED, enabled = false))
  }

  @Test fun updateContinuesWhatWasOn() {
    assertEquals("package_replaced", reason(Intent.ACTION_MY_PACKAGE_REPLACED, startOnBoot = false))
    assertNull(reason(Intent.ACTION_MY_PACKAGE_REPLACED, enabled = false))
  }

  @Test fun otherActionsStartNothing() {
    assertNull(reason(Intent.ACTION_PACKAGE_REPLACED))
    assertNull(reason(null))
  }
}
