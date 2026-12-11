import Foundation
import Testing
@testable import nuphos_ios

struct ConnectorCategoryTests {
    @Test static func run() {
        #expect(Connector.Category.allCases.contains(.design))
        #expect(Connector.all.filter { $0.category == .design }.map(\.key) == ["canva", "figma"])

        let json = JSONValue.parse(#"{"figma":[{"id":"figma-fixture","label":"Figma fixture"}],"canva":[{"id":"canva-fixture","label":"Canva fixture"}]}"#)!
        let sections = ConnectorInventory(json: json).boundSections
        #expect(sections.map(\.category) == [.design])
        #expect(Set(sections[0].connectors.map(\.key)) == ["figma", "canva"])
        print("Figma and Canva appear under Design in the catalog and bound inventory")
    }
}
