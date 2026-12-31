import Foundation
import Testing
@testable import nuphos_ios

/// Bot DM Add people excludes the conversation record owner even when `participants` is empty (#7549).
enum ChannelMembersAddPeopleTests {
    private final class Backend: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var detail = ""
        override class func canInit(with request: URLRequest) -> Bool { request.url?.path.contains("botdm-owner-test") == true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            guard let url = request.url else { return }
            let body = url.path.hasSuffix("/agents") ? #"{"agents":[]}"# : Self.detail
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                                                   headerFields: ["Content-Type": "application/json"])!,
                                cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    private static func member(_ id: String, _ name: String, removed: Bool = false) -> TeamMember {
        TeamMember(id: id, name: name, email: "\(id)@example.invalid", username: id, avatarURL: "", role: "MEMBER",
                   removedAt: removed ? Date(timeIntervalSince1970: 1) : nil)
    }

    private static func participant(_ id: String, owner: Bool = false) -> SessionAccess.Participant {
        SessionAccess.Participant(id: id, name: id.capitalized, email: "\(id)@example.invalid", avatarURL: nil,
                                  deactivated: nil, isOwner: owner, role: owner ? "owner" : "reply")
    }

    @Test @MainActor static func botDmExcludesRecordOwnerForOwnerAndTeammate() async {
        URLProtocol.registerClass(Backend.self)
        defer { URLProtocol.unregisterClass(Backend.self) }

        let owner = member("jordan", "Jordan Lee")
        let riley = member("riley", "Riley Chen")
        let morgan = member("morgan", "Morgan Diaz")
        let former = member("former", "Former Member", removed: true)
        let team = [owner, riley, morgan, former]

        // 1. Owner viewing a Bot DM: detail carries `owner.id`, participants is empty.
        Backend.detail = """
        {"sessionId":"botdm-owner-test","kind":"channel","title":"Release Bot","messagesFirstIndex":0,"messageCount":0,
         "owner":{"id":"jordan","name":"Jordan Lee","email":"jordan@example.invalid","avatarURL":""},"isOwner":true,"readOnly":false,"timelineEvents":[],"messages":[]}
        """
        let ownerSession = ChannelSession(token: "test", teamId: "team", channelId: "botdm-owner-test", title: "Release Bot")
        ownerSession.viewerId = "jordan"
        await ownerSession.refresh(force: true)
        #expect(ownerSession.ownerId == "jordan")
        let ownerJoined = ChannelMembersSheet.addPeopleJoined(participants: [], ownerId: ownerSession.ownerId)
        #expect(InviteRows.invitable(members: team, joined: ownerJoined, search: "").map(\.id) == ["riley", "morgan"])
        #expect(InviteRows.invitable(members: team, joined: ownerJoined, search: "jordan").isEmpty)

        // 2. Teammate viewing a shared Bot DM: record owner (`jordan`) is still excluded.
        Backend.detail = """
        {"sessionId":"botdm-owner-test","kind":"channel","title":"Release Bot","messagesFirstIndex":0,"messageCount":0,
         "owner":{"id":"jordan","name":"Jordan Lee","email":"jordan@example.invalid","avatarURL":""},"isOwner":false,"readOnly":false,"timelineEvents":[],"messages":[]}
        """
        let teammateSession = ChannelSession(token: "test", teamId: "team", channelId: "botdm-owner-test", title: "Release Bot")
        teammateSession.viewerId = "riley"
        await teammateSession.refresh(force: true)
        #expect(teammateSession.ownerId == "jordan")
        let teammateJoined = ChannelMembersSheet.addPeopleJoined(participants: [], ownerId: teammateSession.ownerId)
        #expect(InviteRows.invitable(members: team, joined: teammateJoined, search: "").map(\.id) == ["riley", "morgan"])

        // 3. Older detail without `owner` still falls back to `viewerId` when `isOwner == true`.
        Backend.detail = """
        {"sessionId":"botdm-owner-test","kind":"channel","title":"Release Bot","messagesFirstIndex":0,"messageCount":0,
         "isOwner":true,"readOnly":false,"timelineEvents":[],"messages":[]}
        """
        let fallbackSession = ChannelSession(token: "test", teamId: "team", channelId: "botdm-owner-test", title: "Release Bot")
        fallbackSession.viewerId = "jordan"
        await fallbackSession.refresh(force: true)
        #expect(fallbackSession.ownerId == "jordan")

        // 4. Regular group chat behavior is unchanged: joined participants are excluded.
        let groupJoined = ChannelMembersSheet.addPeopleJoined(
            participants: [participant("jordan", owner: true), participant("riley")],
            ownerId: "jordan"
        )
        #expect(InviteRows.invitable(members: team, joined: groupJoined, search: "").map(\.id) == ["morgan"])
    }
}
