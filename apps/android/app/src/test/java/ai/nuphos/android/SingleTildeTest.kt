package ai.nuphos.android

import ai.nuphos.android.ui.components.SingleTilde
import org.intellij.markdown.ast.ASTNode
import org.intellij.markdown.flavours.gfm.GFMElementTypes
import org.intellij.markdown.flavours.gfm.GFMFlavourDescriptor
import org.intellij.markdown.parser.MarkdownParser
import org.junit.Assert.assertEquals
import org.junit.Test

/** A lone `~` stays a tilde in chat Markdown; only `~~` strikes text through, as on Desktop and iOS. */
class SingleTildeTest {
    private fun struck(markdown: String): List<String> {
        val parsed = SingleTilde.escaped(markdown)
        val found = mutableListOf<String>()
        fun walk(node: ASTNode) {
            if (node.type == GFMElementTypes.STRIKETHROUGH) found += parsed.substring(node.startOffset, node.endOffset)
            node.children.forEach(::walk)
        }
        walk(MarkdownParser(GFMFlavourDescriptor()).buildMarkdownTreeFromString(parsed))
        return found
    }

    @Test fun loneTildesNextToEmphasisStrikeNothing() {
        listOf(
            "**a** ~/x and~/y",
            "*b* about~3 GB to~5 GB",
            "*b* ~/p q~/r",
            "- **item** ~/x and~/y",
            "> *quote* ~/p q~/r",
            "**a** ~b~ *c*",
        ).forEach { assertEquals(it, emptyList<String>(), struck(it)) }
    }

    @Test fun doubleTildesStillStrikeThrough() {
        assertEquals(listOf("~~double~~"), struck("**a** ~~double~~ *c*"))
        assertEquals(listOf("~~old~~"), struck("Copy ~/a and~/b, ~~old~~ plan"))
    }

    @Test fun escapesEachLoneTildeOnly() {
        assertEquals("""**a** \~/x and\~/y""", SingleTilde.escaped("**a** ~/x and~/y"))
        assertEquals("""\~a ~~b~~ \~c""", SingleTilde.escaped("~a ~~b~~ ~c"))
        assertEquals("""already \~ escaped""", SingleTilde.escaped("""already \~ escaped"""))
        assertEquals("No tilde here", SingleTilde.escaped("No tilde here"))
    }

    @Test fun literalTextKeepsItsTildes() {
        listOf(
            "Run `cd ~/a and~/b` first",
            "Run ``a ` ~/b`` first",
            "```sh\ncp ~/a ~/b\n```",
            "~~~\ncp ~/a ~/b\n~~~",
            "- step\n  ```\n  cp ~/a ~/b\n  ```",
            "Text\n\n    cp ~/a ~/b",
            "See <https://example.com/~a> and https://example.com/~b or www.example.com/~c",
        ).forEach { assertEquals(it, it, SingleTilde.escaped(it)) }
    }

    @Test fun proseAroundLiteralTextIsStillEscaped() {
        assertEquals("""\~/a `~/b` \~/c""", SingleTilde.escaped("~/a `~/b` ~/c"))
        assertEquals("```\n~/a\n```\n\\~/b and\\~/c", SingleTilde.escaped("```\n~/a\n```\n~/b and~/c"))
        assertEquals("""Unclosed `\~/a""", SingleTilde.escaped("Unclosed `~/a"))
    }
}
