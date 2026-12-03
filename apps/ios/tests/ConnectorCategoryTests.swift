import Foundation

@main
struct ConnectorCategoryTests {
    static func main() {
        precondition(Connector.Category.allCases.contains(.design))
        precondition(Connector.all.filter { $0.category == .design }.map(\.key) == ["figma"])

        let json = JSONValue.parse(#"{"figma":[{"id":"figma-fixture","label":"Figma fixture"}]}"#)!
        let sections = ConnectorInventory(json: json).boundSections
        precondition(sections.map(\.category) == [.design])
        precondition(sections[0].connectors.map(\.key) == ["figma"])
        print("Figma appears under Design in the catalog and bound inventory")
    }
}
