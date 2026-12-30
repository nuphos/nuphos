module github.com/nuphos/nuphos/apps/desktop/rtc-host

go 1.25.0

toolchain go1.27.1

require (
	github.com/ebitengine/purego v0.11.3
	github.com/pion/interceptor v0.1.53
	github.com/pion/rtcp v1.2.21
	github.com/pion/rtp v1.10.6
	github.com/pion/webrtc/v4 v4.2.30
)

require (
	github.com/google/uuid v1.6.0 // indirect
	github.com/pion/datachannel v1.6.4 // indirect
	github.com/pion/dtls/v3 v3.1.16 // indirect
	github.com/pion/ice/v4 v4.4.10 // indirect
	github.com/pion/logging v0.2.4 // indirect
	github.com/pion/mdns/v2 v2.2.2 // indirect
	github.com/pion/randutil v0.1.0 // indirect
	github.com/pion/sctp v1.12.3 // indirect
	github.com/pion/sdp/v3 v3.0.20 // indirect
	github.com/pion/srtp/v3 v3.1.3 // indirect
	github.com/pion/stun/v4 v4.0.1 // indirect
	github.com/pion/transport/v5 v5.1.7 // indirect
	github.com/pion/turn/v5 v5.1.4 // indirect
	github.com/wlynxg/anet v0.0.5 // indirect
	golang.org/x/crypto v0.52.0 // indirect
	golang.org/x/net v0.55.0 // indirect
	golang.org/x/sys v0.45.0 // indirect
	golang.org/x/time v0.14.0 // indirect
)

// v0.1.53 with two fixes to its bandwidth estimate, which otherwise never comes down to a link slower
// than the one it starts at: https://github.com/nuphos/interceptor/commits/v0.1.53-nuphos.
// Only for this version: once a release of Pion passes TestTheEstimateFollowsALinkSlowerThanTheStart, delete it.
replace github.com/pion/interceptor v0.1.53 => github.com/nuphos/interceptor v0.0.0-20261230073457-2ca55b734b14
