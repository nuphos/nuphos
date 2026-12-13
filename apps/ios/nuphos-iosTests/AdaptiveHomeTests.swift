import SwiftUI
import Testing
import UIKit
@testable import nuphos_ios

@MainActor
struct AdaptiveHomeTests {
    private func height(_ view: some View, at size: DynamicTypeSize, width: CGFloat = 250) -> CGFloat {
        let host = UIHostingController(rootView: view.dynamicTypeSize(size))
        return host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height
    }

    @Test func aLongChannelNameGetsMoreLinesAtAccessibilitySizes() {
        func row(_ title: String) -> some View {
            ListRow(title: title, time: Date(timeIntervalSince1970: 0)) {
                EmptyView()
            } avatar: {
                EmptyView()
            } detail: {
                Text("Detail")
            } accessory: {
                EmptyView()
            }
        }
        let short = row("QA")
        let long = row("release-planning")
        #expect(height(long, at: .large) == height(short, at: .large))
        #expect(height(long, at: .accessibility5) > height(short, at: .accessibility5))
    }

    @Test func runtimeHeadingAndActionGrowWithDynamicType() {
        let header = ThisIPhoneHeader()
        let rows = ThisIPhoneRows()
        #expect(height(header, at: .accessibility5) > height(header, at: .large))
        #expect(height(rows, at: .accessibility5) > height(rows, at: .large))
    }
}
