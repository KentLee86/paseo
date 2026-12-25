package sh.paseo.livestatus

import android.content.SharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveStatusPrefsPushTest {
  /** 메모리 SharedPreferences. commit·apply 는 바로 반영한다. */
  internal class FakePrefs : SharedPreferences {
    val map = HashMap<String, Any?>()
    override fun getAll(): MutableMap<String, *> = HashMap(map)
    override fun getString(key: String, defValue: String?) = map[key] as? String ?: defValue
    @Suppress("UNCHECKED_CAST")
    override fun getStringSet(key: String, defValues: MutableSet<String>?) = map[key] as? MutableSet<String> ?: defValues
    override fun getInt(key: String, defValue: Int) = map[key] as? Int ?: defValue
    override fun getLong(key: String, defValue: Long) = map[key] as? Long ?: defValue
    override fun getFloat(key: String, defValue: Float) = map[key] as? Float ?: defValue
    override fun getBoolean(key: String, defValue: Boolean) = map[key] as? Boolean ?: defValue
    override fun contains(key: String) = map.containsKey(key)
    override fun registerOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) {}
    override fun unregisterOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) {}
    override fun edit(): SharedPreferences.Editor = Ed()

    inner class Ed : SharedPreferences.Editor {
      private val puts = HashMap<String, Any?>()
      private val removes = HashSet<String>()
      private var clear = false
      override fun putString(key: String, value: String?) = apply { puts[key] = value }
      override fun putStringSet(key: String, values: MutableSet<String>?) = apply { puts[key] = values }
      override fun putInt(key: String, value: Int) = apply { puts[key] = value }
      override fun putLong(key: String, value: Long) = apply { puts[key] = value }
      override fun putFloat(key: String, value: Float) = apply { puts[key] = value }
      override fun putBoolean(key: String, value: Boolean) = apply { puts[key] = value }
      override fun remove(key: String) = apply { removes += key }
      override fun clear() = apply { clear = true }
      override fun commit(): Boolean {
        if (clear) map.clear()
        removes.forEach { map.remove(it) }
        map.putAll(puts)
        return true
      }
      override fun apply() { commit() }
    }
  }

  private val sp = FakePrefs()
  private val url = "https://push.example.net"
  private val topic = "np-paseols-status"

  private fun seedCursor() {
    sp.map["push.lastId"] = "m9"
    sp.map["push.lastMsgWall"] = 1_797_800_000_000L
    sp.map["push.hosts.v1"] = "{}"
  }

  @Test fun storesSourceAndRevAndReadsThemBack() {
    assertNull(LiveStatusPrefs.writePush(sp, "$url/", topic, "tk_read", 45_000, "srv_A", "0123456789ab"))
    val c = LiveStatusPrefs.readPush(sp)!!
    assertEquals(url, c.url)
    assertEquals(topic, c.topic)
    assertEquals("tk_read", c.token)
    assertEquals(45_000L, c.keepaliveMs)
    assertEquals("srv_A", c.source)
    assertEquals("0123456789ab", c.rev)
  }

  @Test fun sameTargetKeepsCursorNewTargetClearsIt() {
    LiveStatusPrefs.writePush(sp, url, topic, "tk_read", 45_000, "srv_A", "rev1")
    seedCursor()
    // 토큰·rev 만 바뀌면(토큰 회전) 커서와 host 상태를 남긴다
    LiveStatusPrefs.writePush(sp, url, topic, "tk_new", 45_000, "srv_A", "rev2")
    assertEquals("m9", sp.getString("push.lastId", null))
    assertTrue(sp.contains("push.hosts.v1"))
    assertEquals("rev2", LiveStatusPrefs.readPush(sp)!!.rev)
    // 토픽이 바뀌면 지운다
    LiveStatusPrefs.writePush(sp, url, "np-other", "tk_new", 45_000, "srv_A", "rev3")
    assertFalse(sp.contains("push.lastId"))
    assertFalse(sp.contains("push.lastMsgWall"))
    assertFalse(sp.contains("push.hosts.v1"))
  }

  @Test fun emptyUrlClearsEverythingIncludingSource() {
    LiveStatusPrefs.writePush(sp, url, topic, "tk_read", 45_000, "srv_A", "rev1")
    seedCursor()
    assertNull(LiveStatusPrefs.writePush(sp, "", null, null, 0))
    assertNull(LiveStatusPrefs.readPush(sp))
    assertTrue(sp.map.keys.none { it.startsWith("push.") })
  }

  @Test fun debugWriteWithoutSourceDropsStoredSource() {
    LiveStatusPrefs.writePush(sp, url, topic, "tk_read", 45_000, "srv_A", "rev1")
    LiveStatusPrefs.writePush(sp, url, topic, null, 0)
    val c = LiveStatusPrefs.readPush(sp)!!
    assertNull(c.source)
    assertNull(c.rev)
    assertNull(c.token)
  }

  @Test fun rejectsBadUrlOrTopicWithoutWriting() {
    LiveStatusPrefs.writePush(sp, url, topic, "tk_read", 45_000, "srv_A", "rev1")
    val before = HashMap(sp.map)
    assertEquals("url", LiveStatusPrefs.writePush(sp, "ftp://x", topic, "tk", 45_000, "srv_B", "rev2"))
    assertEquals("url", LiveStatusPrefs.writePush(sp, "https://u:p@x", topic, "tk", 45_000, "srv_B", "rev2"))
    assertEquals("topic", LiveStatusPrefs.writePush(sp, url, "bad topic", "tk", 45_000, "srv_B", "rev2"))
    assertEquals(before, sp.map)
  }

  @Test fun parsesJsInputAndNamesTheBadField() {
    val ok = mapOf<String, Any?>("url" to url, "topic" to topic, "token" to "tk_read", "keepaliveMs" to 45000.0,
      "source" to "srv_A", "rev" to "0123456789ab")
    val (c, err) = LiveStatusPrefs.parsePushInput(ok)
    assertNull(err)
    assertEquals(PushConfig(url, topic, "tk_read", 45_000, "srv_A", "0123456789ab"), c)
    assertNull(LiveStatusPrefs.parsePushInput(ok + ("token" to null)).second)
    assertEquals("url", LiveStatusPrefs.parsePushInput(ok + ("url" to "")).second)
    assertEquals("topic", LiveStatusPrefs.parsePushInput(ok - "topic").second)
    assertEquals("token", LiveStatusPrefs.parsePushInput(ok + ("token" to 5.0)).second)
    assertEquals("keepaliveMs", LiveStatusPrefs.parsePushInput(ok + ("keepaliveMs" to 0.0)).second)
    assertEquals("keepaliveMs", LiveStatusPrefs.parsePushInput(ok + ("keepaliveMs" to "45000")).second)
    assertEquals("source", LiveStatusPrefs.parsePushInput(ok + ("source" to "")).second)
    assertEquals("rev", LiveStatusPrefs.parsePushInput(ok - "rev").second)
  }
}
