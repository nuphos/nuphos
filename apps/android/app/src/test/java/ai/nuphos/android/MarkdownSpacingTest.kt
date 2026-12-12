package ai.nuphos.android

import ai.nuphos.android.ui.components.MarkdownSpacing
import ai.nuphos.android.ui.components.markdownGapBefore
import org.intellij.markdown.IElementType
import org.intellij.markdown.MarkdownElementTypes
import org.intellij.markdown.ast.ASTNode
import org.intellij.markdown.flavours.gfm.GFMFlavourDescriptor
import org.intellij.markdown.parser.MarkdownParser
import org.junit.Assert.assertEquals
import org.junit.Test

/** The block gaps iOS AssistantMarkdown sets (theme 22/24/12, bubbleTheme 8/4/4). */
class MarkdownSpacingTest {
    private fun parse(text: String) = MarkdownParser(GFMFlavourDescriptor()).buildMarkdownTreeFromString(text)

    private fun ASTNode.all(type: IElementType): List<ASTNode> =
        (if (this.type == type) listOf(this) else emptyList()) + children.flatMap { it.all(type) }

    private fun gaps(text: String, type: IElementType, spacing: MarkdownSpacing) =
        parse(text).all(type).map { markdownGapBefore(it, text, spacing) }

    @Test fun firstBlockHasNoGapAndParagraphsAreAParagraphApart() {
        val text = "One\n\nTwo\n\nThree"
        assertEquals(listOf(0, 8, 8), gaps(text, MarkdownElementTypes.PARAGRAPH, MarkdownSpacing.Bubble))
        assertEquals(listOf(0, 22, 22), gaps(text, MarkdownElementTypes.PARAGRAPH, MarkdownSpacing.Chat))
    }

    @Test fun leadingBlankLinesDoNotCountAsABlock() {
        assertEquals(listOf(0), gaps("\n\nOnly", MarkdownElementTypes.PARAGRAPH, MarkdownSpacing.Chat))
    }

    @Test fun headingTakesTheLargerOfParagraphAndHeadingGap() {
        val text = "Here is the plan:\n\n**x**\n\n### Saturday\n\nText"
        assertEquals(listOf(8), gaps(text, MarkdownElementTypes.ATX_3, MarkdownSpacing.Bubble))
        assertEquals(listOf(24), gaps(text, MarkdownElementTypes.ATX_3, MarkdownSpacing.Chat))
    }

    @Test fun headingAtTheTopHasNoGap() {
        assertEquals(listOf(0), gaps("# Title\n\nText", MarkdownElementTypes.ATX_1, MarkdownSpacing.Chat))
    }

    @Test fun listItemTextHasNoGapAndNestedListsSitAListGapBelow() {
        val text = "Intro\n\n1. First\n   - nested\n2. Second"
        assertEquals(listOf(8), gaps(text, MarkdownElementTypes.ORDERED_LIST, MarkdownSpacing.Bubble))
        assertEquals(listOf(4), gaps(text, MarkdownElementTypes.UNORDERED_LIST, MarkdownSpacing.Bubble))
        // "Intro", then the text of each item, which starts its item.
        assertEquals(listOf(0, 0, 0, 0), gaps(text, MarkdownElementTypes.PARAGRAPH, MarkdownSpacing.Bubble))
    }

    @Test fun blockAfterAListIsAParagraphBelowIt() {
        val text = "- a\n- b\n\nAfter"
        assertEquals(listOf(0, 0, 22), gaps(text, MarkdownElementTypes.PARAGRAPH, MarkdownSpacing.Chat))
    }
}
