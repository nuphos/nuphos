import Foundation

@main
enum AttachmentRefsTests {
    static func check(_ condition: Bool, _ message: String) {
        if !condition { fatalError(message) }
    }

    static func main() {
        let refs = AttachmentRefs(inlineImages: 1, groups: [["a.png", "notes.pdf", "Video.mov"], ["b.JPG"]])
        let image1 = AttachmentRefs.Ref(.image, 1), image3 = AttachmentRefs.Ref(.image, 3), video = AttachmentRefs.Ref(.video, 1)
        check(refs.uploads.map(\.ref) == [AttachmentRefs.Ref(.image, 2), video, image3], "images and videos number apart, inline first")
        check(refs.pieces(of: "see [Image #1] and [Video #1].") == [.text("see "), .ref(image1), .text(" and "), .ref(video), .text(".")], "both kinds")
        check(refs.referenced(in: "[Image #4] [Image #0] [Video #2]").isEmpty, "a token with nothing to point at stays")
        check(refs.pieces(of: "[Image #4]") == [.text("[Image #4]")], "unmatched text is unchanged")
        for code in ["`[Image #1]`", "``a ` [Image #1]``", "```\n[Image #1]\n```", "~~~\n[Image #1]", "````\n```\n[Image #1]\n````"] {
            check(refs.referenced(in: code).isEmpty, "code is left alone: \(code)")
            check(refs.linked(code) == code, "code is unchanged: \(code)")
        }
        check(refs.referenced(in: "```\nx\n```\nthen [Image #3]") == [image3], "after a fence")
        check(refs.referenced(in: "a ` lone tick [Image #1]") == [image1], "an unclosed tick is text")
        check(refs.linked("**[Image #1]**") == "**[Image 1](nuphos-attachment://image/1)**", "markdown link")
        check(AttachmentRefs.Ref(url: URL(string: video.link)!) == video, "link round trip")
        let matched = refs.refs(for: [(id: "x", name: "a.png"), (id: "y", name: "notes.pdf"), (id: "z", name: "Video.mov")], groups: 0..<1)
        check(matched == ["x": AttachmentRefs.Ref(.image, 2), "z": video], "downloads match their references")
        check(refs.refs(for: [(id: "w", name: "b.JPG")], groups: 1..<2) == ["w": image3], "a later group")
        print("AttachmentRefsTests passed")
    }
}
