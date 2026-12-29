package sh.paseo.livestatus

object Fixtures {
  fun json(name: String): String =
    requireNotNull(javaClass.classLoader?.getResource("fixtures/$name.json")) { "fixture $name" }.readText()

  fun snapshot(name: String): StatusSnapshot = requireNotNull(StatusSnapshot.parse(json(name))) { "parse $name" }
}
