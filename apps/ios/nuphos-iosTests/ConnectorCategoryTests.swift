import Foundation
import Testing
@testable import nuphos_ios

struct ConnectorCategoryTests {
    @Test static func run() {
        #expect(Connector.Category.allCases.contains(.design))
        #expect(Connector.all.filter { $0.category == .design }.map(\.key) == ["figma"])

        let json = JSONValue.parse(#"{"figma":[{"id":"figma-fixture","label":"Figma fixture"}]}"#)!
        let sections = ConnectorInventory(json: json).boundSections
        #expect(sections.map(\.category) == [.design])
        #expect(sections[0].connectors.map(\.key) == ["figma"])
        print("Figma appears under Design in the catalog and bound inventory")
    }
}
