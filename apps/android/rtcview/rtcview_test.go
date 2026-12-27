package rtcview

import (
	"bytes"
	"encoding/json"
	"testing"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

var (
	sps = []byte{0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f}
	pps = []byte{0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80}
)

// picture is an access unit of `size` bytes: a keyframe with its parameter sets, or a P slice.
func picture(key bool, size int, fill byte) []byte {
	slice := bytes.Repeat([]byte{fill}, size)
	if !key {
		return append([]byte{0, 0, 0, 1, 0x41}, slice...)
	}
	unit := append(append(append([]byte{}, sps...), pps...), 0, 0, 0, 1, 0x65)
	return append(unit, slice...)
}

// packets puts a unit into RTP from sequence number `seq`, as a sender would (RFC 6184).
func packets(unit []byte, seq uint16, ts uint32) []*rtp.Packet {
	var out []*rtp.Packet
	payloads := (&codecs.H264Payloader{}).Payload(1200, unit)
	for i, payload := range payloads {
		out = append(out, &rtp.Packet{Header: rtp.Header{SequenceNumber: seq + uint16(i), Timestamp: ts, Marker: i == len(payloads)-1}, Payload: payload})
	}
	return out
}

// annexB is a unit as the depacketizer gives it back: each NAL unit after a 4-byte start code.
func annexB(unit []byte) []byte {
	var out []byte
	for _, nal := range bytes.Split(unit, []byte{0, 0, 0, 1})[1:] {
		out = append(append(out, 0, 0, 0, 1), nal...)
	}
	return out
}

func TestAssemblerPutsUnitsBackInOrder(t *testing.T) {
	key, next := picture(true, 5000, 1), picture(false, 3000, 2)
	all := append(packets(key, 65530, 0), packets(next, 65530+uint16(len(packets(key, 0, 0))), 3000)...)
	// The second packet comes last: nothing is given out until it does.
	order := append([]*rtp.Packet{all[0]}, all[2:]...)
	order = append(order, all[1])
	var a assembler
	var got []unit
	now := time.Unix(0, 0)
	for i, p := range order {
		units := a.push(p, now)
		if i < len(order)-1 && len(units) > 0 {
			t.Fatalf("a unit came out before its packets did")
		}
		got = append(got, units...)
	}
	if len(got) != 2 || !got[0].key || got[1].key {
		t.Fatalf("got %d units", len(got))
	}
	if !bytes.Equal(got[0].data, annexB(key)) || !bytes.Equal(got[1].data, annexB(next)) {
		t.Fatal("the units changed")
	}
}

func TestAssemblerWaitsForAKeyframeAfterALoss(t *testing.T) {
	var a assembler
	now := time.Unix(0, 0)
	seq := uint16(100)
	send := func(picture []byte, skip int) []unit {
		var out []unit
		for i, p := range packets(picture, seq, uint32(seq)) {
			if i != skip {
				out = append(out, a.push(p, now)...)
			}
		}
		seq += uint16(len(packets(picture, 0, 0)))
		return out
	}
	// Nothing until the first keyframe.
	if got := send(picture(false, 100, 1), -1); len(got) != 0 || !a.waitKey {
		t.Fatal("a P frame came before any keyframe")
	}
	if got := send(picture(true, 3000, 2), -1); len(got) != 1 || !got[0].key {
		t.Fatal("no keyframe")
	}
	// A packet of a P frame is lost: the frames after it wait, then go with it.
	if got := send(picture(false, 3000, 3), 1); len(got) != 0 {
		t.Fatal("a frame with a gap came out")
	}
	if got := send(picture(false, 100, 4), -1); len(got) != 0 {
		t.Fatal("a frame came out from behind a gap")
	}
	now = now.Add(lateWait / 2)
	if got := send(picture(false, 100, 5), -1); len(got) != 0 {
		t.Fatal("gave up on the gap too soon")
	}
	now = now.Add(lateWait)
	if got := send(picture(false, 100, 6), -1); len(got) != 0 || !a.waitKey {
		t.Fatal("P frames after a loss came out")
	}
	if len(a.pending) != 0 {
		t.Fatalf("%d packets are still held", len(a.pending))
	}
	if got := send(picture(true, 3000, 7), -1); len(got) != 1 || !got[0].key || a.waitKey {
		t.Fatal("the keyframe after the loss did not come")
	}
	if got := send(picture(false, 100, 8), -1); len(got) != 1 || got[0].key {
		t.Fatal("the P frame after it did not come")
	}
}

func TestKeyframe(t *testing.T) {
	if !keyframe(picture(true, 10, 1)) || keyframe(picture(false, 10, 1)) || keyframe(sps) {
		t.Fatal("wrong")
	}
}

type events struct {
	signals chan string
	frames  chan unit
	open    chan struct{}
	lost    chan struct{}
}

func newEvents() *events {
	return &events{make(chan string, 64), make(chan unit, 64), make(chan struct{}, 1), make(chan struct{}, 1)}
}

func (e *events) Signal(json string)          { e.signals <- json }
func (e *events) Frame(data []byte, key bool) { e.frames <- unit{data, key} }
func (e *events) Open()                       { e.open <- struct{}{} }
func (e *events) Lost()                       { e.lost <- struct{}{} }

// computer is the other side, as rtc-host is: it offers an H.264 track and the input channels.
type computer struct {
	pc     *webrtc.PeerConnection
	track  *webrtc.TrackLocalStaticSample
	input  chan string
	hover  chan string
	pli    chan struct{}
	viewer *Viewer
	events *events
}

func connect(t *testing.T) *computer {
	t.Helper()
	media := &webrtc.MediaEngine{}
	if err := media.RegisterDefaultCodecs(); err != nil {
		t.Fatal(err)
	}
	registry := &interceptor.Registry{}
	if err := webrtc.RegisterDefaultInterceptors(media, registry); err != nil {
		t.Fatal(err)
	}
	pc, err := webrtc.NewAPI(webrtc.WithMediaEngine(media), webrtc.WithInterceptorRegistry(registry)).NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	c := &computer{pc: pc, input: make(chan string, 16), hover: make(chan string, 16), pli: make(chan struct{}, 16), events: newEvents()}
	t.Cleanup(func() { _ = pc.Close() })
	c.track, err = webrtc.NewTrackLocalStaticSample(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeH264, ClockRate: 90000}, "screen", "screen")
	if err != nil {
		t.Fatal(err)
	}
	sender, err := pc.AddTrack(c.track)
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		for {
			packets, _, err := sender.ReadRTCP()
			if err != nil {
				return
			}
			for _, p := range packets {
				if _, ok := p.(*rtcp.PictureLossIndication); ok {
					c.pli <- struct{}{}
				}
			}
		}
	}()
	input, _ := pc.CreateDataChannel("input", nil)
	input.OnMessage(func(m webrtc.DataChannelMessage) { c.input <- string(m.Data) })
	none, unordered := uint16(0), false
	hover, _ := pc.CreateDataChannel("hover", &webrtc.DataChannelInit{Ordered: &unordered, MaxRetransmits: &none})
	hover.OnMessage(func(m webrtc.DataChannelMessage) { c.hover <- string(m.Data) })
	// As rtc-host does, its candidates follow its offer.
	candidates := make(chan string, 16)
	pc.OnICECandidate(func(candidate *webrtc.ICECandidate) {
		if candidate != nil {
			data, _ := json.Marshal(map[string]any{"kind": "candidate", "candidate": candidate.ToJSON()})
			candidates <- string(data)
		}
	})

	c.viewer, err = NewViewer(`[]`, c.events)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.viewer.Close)
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := pc.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(map[string]string{"kind": "offer", "sdp": offer.SDP})
	if err := c.viewer.Signal(string(data)); err != nil {
		t.Fatal(err)
	}
	go func() {
		for candidate := range candidates {
			if err := c.viewer.Signal(candidate); err != nil {
				t.Error(err)
			}
		}
	}()
	// rtc-host takes no candidate before the answer, so the answer comes first.
	var answer struct{ Kind, SDP string }
	_ = json.Unmarshal([]byte(wait(t, c.events.signals)), &answer)
	if answer.Kind != "answer" {
		t.Fatalf("the first signal is %q, not the answer", answer.Kind)
	}
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: answer.SDP}); err != nil {
		t.Fatal(err)
	}
	go func() {
		for s := range c.events.signals {
			var candidate struct{ Candidate webrtc.ICECandidateInit }
			if json.Unmarshal([]byte(s), &candidate) == nil {
				_ = pc.AddICECandidate(candidate.Candidate)
			}
		}
	}()
	wait(t, c.events.open)
	return c
}

func wait[T any](t *testing.T, ch chan T) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(10 * time.Second):
		t.Fatal("timed out")
		panic("unreachable")
	}
}

func TestViewerShowsTheScreenAndSendsInput(t *testing.T) {
	c := connect(t)
	// Until a keyframe comes, P frames are dropped, and the computer is asked for one.
	go func() {
		for i := 0; i < 20; i++ {
			_ = c.track.WriteSample(media.Sample{Data: picture(false, 100, 9), Duration: time.Second / 30})
			time.Sleep(10 * time.Millisecond)
		}
	}()
	wait(t, c.pli)
	key, next := picture(true, 20000, 1), picture(false, 2000, 2)
	if err := c.track.WriteSample(media.Sample{Data: key, Duration: time.Second / 30}); err != nil {
		t.Fatal(err)
	}
	if err := c.track.WriteSample(media.Sample{Data: next, Duration: time.Second / 30}); err != nil {
		t.Fatal(err)
	}
	if got := wait(t, c.events.frames); !got.key || !bytes.Equal(got.data, annexB(key)) {
		t.Fatalf("first frame: key %v, %d bytes", got.key, len(got.data))
	}
	// The frame comes as soon as its last packet does, without waiting for one after it.
	if got := wait(t, c.events.frames); got.key || !bytes.Equal(got.data, annexB(next)) {
		t.Fatal("second frame")
	}

	if !c.viewer.Send(`{"k":"p","x":1,"y":2,"b":1}`, false) || wait(t, c.input) != `{"k":"p","x":1,"y":2,"b":1}` {
		t.Fatal("input")
	}
	if !c.viewer.Send(`{"k":"p","x":3,"y":4,"b":0}`, true) || wait(t, c.hover) != `{"k":"p","x":3,"y":4,"b":0}` {
		t.Fatal("hover")
	}

	for len(c.pli) > 0 {
		<-c.pli
	}
	c.viewer.Keyframe()
	wait(t, c.pli)
}

func TestViewerIsLostWhenTheComputerSaysBye(t *testing.T) {
	c := connect(t)
	if err := c.viewer.Signal(`{"kind":"bye"}`); err != nil {
		t.Fatal(err)
	}
	wait(t, c.events.lost)
	if c.viewer.Send(`{}`, false) && len(c.input) > 0 {
		t.Fatal("input after bye")
	}
}

func TestViewerClosedIsNotLost(t *testing.T) {
	c := connect(t)
	c.viewer.Close()
	select {
	case <-c.events.lost:
		t.Fatal("Lost after Close")
	case <-time.After(500 * time.Millisecond):
	}
}
