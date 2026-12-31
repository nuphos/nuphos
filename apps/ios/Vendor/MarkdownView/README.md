# MarkdownView (local copy)

[Lakr233/MarkdownView](https://github.com/Lakr233/MarkdownView) 4.8.5, MIT (see `LICENSE`), with only the `MarkdownView` and `MarkdownParser` targets.

Local changes. Keep this list when updating from upstream.

Behind `MarkdownTheme` options:

- Tables: no title bar (Copy Table and Expand move to the selection's edit menu,
  a long press outside a cell's text, and VoiceOver actions), column width
  limits, a header style, tabular figures, a trailing overflow fade, and no
  stretching of columns.
- Code blocks: corner radius, hiding the Expand button, no line numbers.
- Heading levels; heading, list marker and quote text colours.
- A filled blockquote, a thematic break without a line, numbered list markers
  as text, and underlined links.

Always on:

- List markers: indent 20 (upstream 24), size 14 (16), spacing 6 (8).
- Bullets: radius 2.5 (3); depth 2 and deeper draw a ring, not a filled square.
- Inline code corner radius 6 (5).
- The quote bar is drawn behind the text.
- Table cells are accessibility elements with their text as the label, read row
  by row, with the first row as headers (UIKit). A cell without text takes the
  whole cell as its accessibility frame. In the expanded table the
  headers are also buttons that sort, the sorted one reads its direction, and
  each link in a cell is a custom action.
- Emphasis is italic, not underlined, in headings and table headers too. Text in
  a font without an italic face, such as Chinese, Japanese and Korean, is slanted.
  Inline code keeps its face. `colors.emphasis`, the old underline colour, is unused.
- An exported table or code block is staged in the app's `local-files` temporary
  folder (UIKit).
