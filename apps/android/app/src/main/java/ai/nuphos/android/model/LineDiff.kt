package ai.nuphos.android.model

/** One line of a before/after text, kept, removed or added. */
data class DiffLine(val kind: Kind, val text: String) {
    enum class Kind { Same, Removed, Added }

    companion object {
        /** Past this many differing lines on a side a full diff is not worth its cost. */
        private const val LIMIT = 400

        private fun lines(text: String) = if (text.isEmpty()) emptyList() else text.split(Regex("\r?\n"))

        /** The lines of [from] and [to] in order, each marked as kept, removed or added. */
        fun between(from: String, to: String): List<DiffLine> {
            val x = lines(from)
            val y = lines(to)
            var head = 0
            while (head < x.size && head < y.size && x[head] == y[head]) head++
            var tail = 0
            while (tail < x.size - head && tail < y.size - head && x[x.size - 1 - tail] == y[y.size - 1 - tail]) tail++
            val a = x.subList(head, x.size - tail)
            val b = y.subList(head, y.size - tail)
            fun same(list: List<String>) = list.map { DiffLine(Kind.Same, it) }
            val middle = if (a.size > LIMIT || b.size > LIMIT) {
                a.map { DiffLine(Kind.Removed, it) } + b.map { DiffLine(Kind.Added, it) }
            } else {
                // lcs[i][j]: the longest run of kept lines in a[i..] and b[j..].
                val lcs = Array(a.size + 1) { IntArray(b.size + 1) }
                for (i in a.indices.reversed()) for (j in b.indices.reversed()) {
                    lcs[i][j] = if (a[i] == b[j]) lcs[i + 1][j + 1] + 1 else maxOf(lcs[i + 1][j], lcs[i][j + 1])
                }
                buildList {
                    var i = 0
                    var j = 0
                    while (i < a.size || j < b.size) {
                        when {
                            i < a.size && j < b.size && a[i] == b[j] -> { add(DiffLine(Kind.Same, a[i])); i++; j++ }
                            j >= b.size || (i < a.size && lcs[i + 1][j] >= lcs[i][j + 1]) -> add(DiffLine(Kind.Removed, a[i++]))
                            else -> add(DiffLine(Kind.Added, b[j++]))
                        }
                    }
                }
            }
            return same(x.subList(0, head)) + middle + same(x.subList(x.size - tail, x.size))
        }
    }
}
