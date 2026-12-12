package ai.nuphos.android.benchmark

/**
 * What the benchmark fixture screen in :app and the benchmark processes (:benchmark and :baselineprofile)
 * agree on. The three modules cannot depend on each other, so each one compiles this file from
 * `benchmark-shared` instead of repeating the literals.
 */
object BenchmarkContract {
    /** Broadcast the benchmark sends to the fixture activity to submit its prompt. */
    const val ACTION_SEND = "ai.nuphos.android.benchmark.SEND"

    /** Broadcast the fixture sends back, to the package in [EXTRA_REPORT_TO], when the reply has ended. */
    const val ACTION_DONE = "ai.nuphos.android.benchmark.DONE"

    /** Extra on [ACTION_SEND]: the package that receives [ACTION_DONE]. Optional. */
    const val EXTRA_REPORT_TO = "reportTo"
}
