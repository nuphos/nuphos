import Foundation

@main
enum MarkdownTablesTests {
    static func check(_ condition: Bool, _ message: String) {
        if !condition { fatalError(message) }
    }

    static func main() {
        let table = "| a | b |\n|---|:--:|\n| 1 | 2 |"
        check(MarkdownTables.blocks(of: "before\n\n\(table)\n\nafter") == [.text("before"), .table(table), .text("after")], "text around a table")
        check(MarkdownTables.blocks(of: table) == [.table(table)], "a table alone")
        check(MarkdownTables.blocks(of: "a | b\n--- | ---\n1 | 2") == [.table("a | b\n--- | ---\n1 | 2")], "no outer pipes")
        for plain in ["a | b", "| a | b |\n| 1 | 2 |", "title\n---", "| a | b |\n|---|", "```\n\(table)\n```", "    | a |\n    |---|"] {
            check(MarkdownTables.blocks(of: plain) == [.text(plain)], "not a table: \(plain)")
        }
        check(MarkdownTables.blocks(of: "| a \\| b |\n|---|") == [.table("| a \\| b |\n|---|")], "an escaped pipe is text")
        check(MarkdownTables.blocks(of: "\(table)\n\n\(table)") == [.table(table), .table(table)], "two tables")
        for code in ["````\n```\n\(table)\n````", "```\n```js\n\(table)\n```"] {
            check(MarkdownTables.blocks(of: code) == [.text(code)], "a fence closed early: \(code)")
        }
        let inline = "```code``` first\n\n\(table)"
        check(MarkdownTables.blocks(of: inline) == [.text("```code``` first"), .table(table)], "an inline span is no fence")
        print("MarkdownTablesTests passed")
    }
}
