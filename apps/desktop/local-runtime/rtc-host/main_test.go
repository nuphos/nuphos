package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"io"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/interceptor/pkg/cc"
	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

func TestLevelKeepsLevelSixAtTheStartingEstimate(t *testing.T) {
	for bitrate, want := range map[int]byte{startBitrate: 6, 0: 0, 1_300_000: 1, 20_000_000: 9} {
		if got := level(bitrate); got != want {
			t.Errorf("level(%d) = %d, want %d", bitrate, got, want)
		}
	}
}

func TestKeyframeIsAnIDROrTheParameterSetsBeforeOne(t *testing.T) {
	if !keyframe([]byte{0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x68, 1, 0, 0, 1, 0x65, 1}) {
		t.Error("parameter sets and an IDR slice are a keyframe")
	}
	if keyframe([]byte{0, 0, 0, 1, 0x41, 0, 0, 1, 2}) {
		t.Error("a slice of a later picture is not a keyframe")
	}
}

func TestICEServersTakeOneURLOrAList(t *testing.T) {
	servers, err := iceServers([]byte(`[{"urls":"stun:a:3478"},{"urls":["turn:b:3478"],"username":"u","credential":"c"}]`))
	if err != nil {
		t.Fatal(err)
	}
	if len(servers) != 2 || servers[0].URLs[0] != "stun:a:3478" || servers[1].Username != "u" {
		t.Errorf("servers = %+v", servers)
	}
}

type frame struct {
	kind    byte
	payload []byte
}

func write(t *testing.T, w io.Writer, kind byte, payload []byte) {
	t.Helper()
	head := make([]byte, 5)
	binary.BigEndian.PutUint32(head, uint32(1+len(payload)))
	head[4] = kind
	if _, err := w.Write(append(head, payload...)); err != nil {
		t.Fatal(err)
	}
}

func read(r io.Reader, frames chan<- frame) {
	head := make([]byte, 5)
	for {
		if _, err := io.ReadFull(r, head); err != nil {
			close(frames)
			return
		}
		payload := make([]byte, binary.BigEndian.Uint32(head)-1)
		if _, err := io.ReadFull(r, payload); err != nil {
			close(frames)
			return
		}
		frames <- frame{head[4], payload}
	}
}

// A viewer takes no candidate before the offer, and the Desktop one gives up on WebRTC then.
func TestTheOfferComesBeforeAnyCandidate(t *testing.T) {
	// Which came first was up to chance, a few times in a hundred, so many connections are opened.
	var group sync.WaitGroup
	var early atomic.Int32
	const at, each = 16, 60
	for i := 0; i < at; i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			for j := 0; j < each; j++ {
				if !offerFirst() {
					early.Add(1)
				}
			}
		}()
	}
	group.Wait()
	if n := early.Load(); n != 0 {
		t.Fatalf("a candidate came before the offer in %d of %d connections", n, at*each)
	}
}

func offerFirst() bool {
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	go func() {
		_ = run(inR, outW, func() {}, "")
		_ = outW.Close()
	}()
	frames := make(chan frame, 64)
	go read(outR, frames)
	go func() { _, _ = inW.Write([]byte{0, 0, 0, 3, 'c', '[', ']'}) }()
	first := false
	for f := range frames {
		first = bytes.Contains(f.payload, []byte(`"kind":"offer"`))
		if first || bytes.Contains(f.payload, []byte(`"kind":"candidate"`)) {
			break
		}
	}
	_ = inW.Close()
	for range frames {
	}
	return first
}

// A viewer made with Pion as a browser would: it answers the offer, plays the track, and clicks.
func TestAViewerGetsTheScreenAndItsInputComesOut(t *testing.T) {
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	done := make(chan error, 1)
	go func() { done <- run(inR, outW, func() {}, "") }()
	frames := make(chan frame, 64)
	go read(outR, frames)

	// The viewer knows the playout delay extension, as a browser does.
	media := &webrtc.MediaEngine{}
	if err := media.RegisterDefaultCodecs(); err != nil {
		t.Fatal(err)
	}
	if err := media.RegisterHeaderExtension(webrtc.RTPHeaderExtensionCapability{
		URI: "http://www.webrtc.org/experiments/rtp-hdrext/playout-delay",
	}, webrtc.RTPCodecTypeVideo); err != nil {
		t.Fatal(err)
	}
	viewer, err := webrtc.NewAPI(webrtc.WithMediaEngine(media)).NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer viewer.Close()
	// Each packet's playout delay, nil if it says none.
	packets := make(chan []byte, 16)
	viewer.OnTrack(func(track *webrtc.TrackRemote, receiver *webrtc.RTPReceiver) {
		for {
			packet, _, err := track.ReadRTP()
			if err != nil {
				return
			}
			var delay []byte
			for _, e := range receiver.GetParameters().HeaderExtensions {
				if e.URI == "http://www.webrtc.org/experiments/rtp-hdrext/playout-delay" {
					delay = packet.GetExtension(uint8(e.ID))
				}
			}
			packets <- delay
		}
	})
	labels := make(chan string, 2)
	viewer.OnDataChannel(func(channel *webrtc.DataChannel) {
		channel.OnOpen(func() {
			labels <- channel.Label()
			if channel.Label() == "input" {
				_ = channel.SendText(`{"k":"p","x":1,"y":2,"b":1}`)
			}
		})
	})
	viewer.OnICECandidate(func(candidate *webrtc.ICECandidate) {
		if candidate != nil {
			data, _ := json.Marshal(map[string]any{"kind": "candidate", "candidate": candidate.ToJSON()})
			write(t, inW, 's', data)
		}
	})

	write(t, inW, 'c', []byte(`[]`))
	// A frame before the viewer is there is owed its 'w' once it is.
	write(t, inW, 'v', []byte{0, 0, 0, 1, 0x41, 1})
	var connected, wants, keyframes int
	var input string
	deadline := time.After(20 * time.Second)
	for connected == 0 || wants < 2 || input == "" || len(packets) == 0 {
		select {
		case f, ok := <-frames:
			if !ok {
				t.Fatalf("rtc-host ended: %v", <-done)
			}
			switch f.kind {
			case 't':
				var text struct {
					RTC *struct {
						Kind      string                   `json:"kind"`
						SDP       string                   `json:"sdp"`
						Candidate *webrtc.ICECandidateInit `json:"candidate"`
					} `json:"rtc"`
					Input string `json:"input"`
				}
				if err := json.Unmarshal(f.payload, &text); err != nil {
					t.Fatal(err)
				}
				switch {
				case text.Input != "":
					input = text.Input
				case text.RTC.Kind == "offer":
					if err := viewer.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: text.RTC.SDP}); err != nil {
						t.Fatal(err)
					}
					answer, err := viewer.CreateAnswer(nil)
					if err != nil {
						t.Fatal(err)
					}
					// Before setting it starts gathering: rtc-host takes no candidate before the answer.
					data, _ := json.Marshal(map[string]string{"kind": "answer", "sdp": answer.SDP})
					write(t, inW, 's', data)
					if err := viewer.SetLocalDescription(answer); err != nil {
						t.Fatal(err)
					}
				case text.RTC.Kind == "candidate":
					if err := viewer.AddICECandidate(*text.RTC.Candidate); err != nil {
						t.Fatal(err)
					}
				}
			case 'q':
				connected++
				if f.payload[0] != 6 {
					t.Errorf("starting level = %d, want 6", f.payload[0])
				}
			case 'k':
				keyframes++
			case 'w':
				wants++
				// The screen answers the keyframe request: parameter sets and an IDR slice.
				write(t, inW, 'v', []byte{0, 0, 0, 1, 0x67, 0x64, 0, 0x1f, 0, 0, 0, 1, 0x68, 1, 0, 0, 0, 1, 0x65, 1, 2, 3})
			}
		case <-deadline:
			t.Fatalf("connected %d, wants %d, input %q, packets %d", connected, wants, input, len(packets))
		}
	}
	if delay := <-packets; !bytes.Equal(delay, []byte{0, 0, 0}) {
		t.Errorf("playout delay = %v, want none: the viewer should show each frame at once", delay)
	}
	if keyframes == 0 {
		t.Error("no keyframe was asked for once the viewer was there")
	}
	if input != `{"k":"p","x":1,"y":2,"b":1}` {
		t.Errorf("input = %q", input)
	}
	got := map[string]bool{<-labels: true, <-labels: true}
	if !got["input"] || !got["hover"] {
		t.Errorf("channels = %v", got)
	}
	_ = inW.Close()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

// A viewer that reports a lost packet gets that packet again, not only a later keyframe.
func TestALostPacketIsSentAgain(t *testing.T) {
	a, err := api(make(chan cc.BandwidthEstimator, 1))
	if err != nil {
		t.Fatal(err)
	}
	host, err := a.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer host.Close()
	viewer, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer viewer.Close()
	track, err := webrtc.NewTrackLocalStaticSample(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeH264}, "video", "screen")
	if err != nil {
		t.Fatal(err)
	}
	sender, err := host.AddTrack(track)
	if err != nil {
		t.Fatal(err)
	}
	// The interceptors see the viewer's reports as they are read.
	go func() {
		for {
			if _, _, err := sender.ReadRTCP(); err != nil {
				return
			}
		}
	}()
	again := make(chan uint16, 1)
	viewer.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		for {
			packet, attributes, err := track.ReadRTP()
			if err != nil {
				return
			}
			if attributes.Get(webrtc.AttributeRtxSsrc) != nil {
				again <- packet.SequenceNumber
				return
			}
			_ = viewer.WriteRTCP([]rtcp.Packet{&rtcp.TransportLayerNack{
				MediaSSRC: uint32(track.SSRC()), Nacks: rtcp.NackPairsFromSequenceNumbers([]uint16{packet.SequenceNumber}),
			}})
		}
	})
	// describe sets a description with all of its candidates on both ends.
	describe := func(from, to *webrtc.PeerConnection, description webrtc.SessionDescription, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		gathered := webrtc.GatheringCompletePromise(from)
		if err := from.SetLocalDescription(description); err != nil {
			t.Fatal(err)
		}
		<-gathered
		if err := to.SetRemoteDescription(*from.LocalDescription()); err != nil {
			t.Fatal(err)
		}
	}
	offer, err := host.CreateOffer(nil)
	describe(host, viewer, offer, err)
	answer, err := viewer.CreateAnswer(nil)
	describe(viewer, host, answer, err)

	deadline := time.After(10 * time.Second)
	for {
		select {
		case <-again:
			return
		case <-deadline:
			t.Fatal("a packet the viewer reported lost was not sent again")
		case <-time.After(33 * time.Millisecond):
			if err := track.WriteSample(media.Sample{Data: []byte{0, 0, 0, 1, 0x65, 1, 2, 3}, Duration: frameSlack}); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// Every loss report a viewer sends while its keyframe is on the way asks for no other.
func TestRepeatedPictureLossAsksForOneKeyframe(t *testing.T) {
	var sent bytes.Buffer
	track, err := webrtc.NewTrackLocalStaticSample(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeH264}, "video", "screen")
	if err != nil {
		t.Fatal(err)
	}
	p := &pacer{out: &out{w: &sent, quit: func() {}}, track: track, bitrate: startBitrate, connected: true}
	asked := func() int { return bytes.Count(sent.Bytes(), []byte{0, 0, 0, 1, 'k'}) }
	idr := []byte{0, 0, 0, 1, 0x65, 1}

	p.frame(idr)
	for range 5 {
		p.lost()
	}
	if n := asked(); n != 0 {
		t.Errorf("%d keyframes asked for right after one was sent", n)
	}
	p.keyed = time.Now().Add(-keyHold)
	for range 5 {
		p.lost()
		p.frame([]byte{0, 0, 0, 1, 0x41, 1})
	}
	if n := asked(); n != 1 {
		t.Errorf("%d keyframes asked for by five loss reports, want 1", n)
	}
	p.frame(idr)
	p.keyed = time.Now().Add(-keyHold)
	p.lost()
	if n := asked(); n != 2 {
		t.Errorf("%d keyframes asked for after the keyframe came, want 2", n)
	}
}
