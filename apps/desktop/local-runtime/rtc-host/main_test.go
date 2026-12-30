package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"io"
	"testing"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/interceptor/pkg/gcc"
	"github.com/pion/interceptor/pkg/twcc"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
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

// A viewer made with Pion as a browser would: it answers the offer, plays the track, and clicks.
func TestAViewerGetsTheScreenAndItsInputComesOut(t *testing.T) {
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	done := make(chan error, 1)
	go func() { done <- run(inR, outW, func() {}, "") }()
	frames := make(chan frame, 64)
	go read(outR, frames)

	viewer, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer viewer.Close()
	packets := make(chan struct{}, 16)
	viewer.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		for {
			if _, _, err := track.ReadRTP(); err != nil {
				return
			}
			packets <- struct{}{}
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
					if err := viewer.SetLocalDescription(answer); err != nil {
						t.Fatal(err)
					}
					data, _ := json.Marshal(map[string]string{"kind": "answer", "sdp": answer.SDP})
					write(t, inW, 's', data)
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

// A link at half the starting bitrate, 200 ms away, with a queue of 200 ms: the estimate has to come
// down to it, or nearly every packet sent is late or lost and the viewer never sees a picture.
func TestTheEstimateFollowsALinkSlowerThanTheStart(t *testing.T) {
	const rate, delay, queue = startBitrate / 2, 200 * time.Millisecond, 200 * time.Millisecond
	estimator, err := gcc.NewSendSideBWE(
		gcc.SendSideBWEInitialBitrate(startBitrate), gcc.SendSideBWEMinBitrate(minBitrate),
		gcc.SendSideBWEMaxBitrate(maxBitrate), gcc.SendSideBWEPacer(gcc.NewNoOpPacer()),
	)
	if err != nil {
		t.Fatal(err)
	}
	defer estimator.Close()

	type arrival struct {
		sequence uint16
		at       time.Time
	}
	var onTheWay []arrival
	var free time.Time // when the link has sent all it was given
	info := &interceptor.StreamInfo{SSRC: 1, RTPHeaderExtensions: []interceptor.RTPHeaderExtension{
		{URI: "http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01", ID: 1},
	}}
	link := estimator.AddStream(info, interceptor.RTPWriterFunc(func(h *rtp.Header, payload []byte, _ interceptor.Attributes) (int, error) {
		now := time.Now()
		if free.Before(now) {
			free = now
		}
		if free.Sub(now) < queue {
			free = free.Add(time.Duration(len(payload)*8) * time.Second / rate)
			onTheWay = append(onTheWay, arrival{binary.BigEndian.Uint16(h.GetExtension(1)), free.Add(delay)})
		}
		return len(payload), nil
	}))

	viewer := twcc.NewRecorder(2)
	payload := make([]byte, 1200)
	var sequence uint16
	start := time.Now()
	for estimator.GetTargetBitrate() > rate {
		if time.Since(start) > 10*time.Second {
			t.Fatalf("the estimate is %d after 10 s on a link of %d", estimator.GetTargetBitrate(), rate)
		}
		// One picture, at the bitrate the encoder is given, and one report of what has arrived.
		for sent := 0; float64(sent*8*30) < float64(estimator.GetTargetBitrate())*encoderShare; sent += len(payload) {
			h := &rtp.Header{SSRC: 1}
			if err := h.SetExtension(1, binary.BigEndian.AppendUint16(nil, sequence)); err != nil {
				t.Fatal(err)
			}
			sequence++
			if _, err := link.Write(h, payload, nil); err != nil {
				t.Fatal(err)
			}
		}
		time.Sleep(time.Second / 30)
		reported := false
		for len(onTheWay) > 0 && time.Since(onTheWay[0].at) > delay {
			viewer.Record(1, onTheWay[0].sequence, onTheWay[0].at.UnixMicro())
			onTheWay, reported = onTheWay[1:], true
		}
		if reported {
			if err := estimator.WriteRTCP(viewer.BuildFeedbackPacket(), nil); err != nil {
				t.Fatal(err)
			}
		}
	}
	t.Logf("%d after %v", estimator.GetTargetBitrate(), time.Since(start))
}
