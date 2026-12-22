package sh.paseo.livestatus

import org.junit.Assert.assertEquals
import org.junit.Test

class JsReceiptsTest {
  @Test fun emptyBeforeAnySnapshot() = assertEquals(
    listOf("ls.js.updates=0", "ls.js.rejected=0", "ls.js.ageMs=-1", "ls.js.hosts=-"),
    JsReceipts().dumpLines(5_000),
  )

  @Test fun countsEverySnapshotAndKeepsTheLastHosts() {
    val r = JsReceipts()
    r.record(1_000, Fixtures.snapshot("normal"))
    r.record(61_000, Fixtures.snapshot("offline"))
    assertEquals(
      listOf("ls.js.updates=2", "ls.js.rejected=0", "ls.js.ageMs=9000", "ls.js.hosts=0/3"),
      r.dumpLines(70_000),
    )
  }

  @Test fun rejectedSnapshotCountsButKeepsHosts() {
    val r = JsReceipts()
    r.record(1_000, Fixtures.snapshot("normal"))
    r.record(2_000, null)
    assertEquals(
      listOf("ls.js.updates=2", "ls.js.rejected=1", "ls.js.ageMs=500", "ls.js.hosts=3/3"),
      r.dumpLines(2_500),
    )
  }
}
