package rtcview

import (
	"bytes"
	"encoding/json"
	"sync/atomic"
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

// Packets keep getting lost while others come again: a gap waits from when it was found, not from
// when the first of an unbroken run of gaps was.
func TestAssemblerGivesEachGapItsOwnTime(t *testing.T) {
	var a assembler
	start := time.Unix(0, 0)
	seq := uint16(0)
	for _, p := range packets(picture(true, 100, 1), seq, 9) {
		a.push(p, start)
		seq++
	}
	units := make([][]*rtp.Packet, 4)
	for i := range units {
		units[i] = packets(picture(false, 3000, byte(i)), seq, uint32(i))
		seq += uint16(len(units[i]))
	}
	// Each unit loses its second packet, which comes again after 200 ms, when the next has lost one too.
	const apart = 150 * time.Millisecond
	shown := 0
	for i := 0; i <= len(units); i++ {
		now := start.Add(time.Duration(i) * apart)
		if i < len(units) {
			for j, p := range units[i] {
				if j != 1 {
					shown += len(a.push(p, now))
				}
			}
		}
		if i > 0 {
			shown += len(a.push(units[i-1][1], now.Add(50*time.Millisecond)))
		}
	}
	if shown != len(units) || a.waitKey {
		t.Fatalf("%d of %d frames shown, waiting for a keyframe: %v", shown, len(units), a.waitKey)
	}
}

// A link that loses much leaves many gaps: the ones too old go together, so that the picture does
// not fall further and further behind.
func TestAssemblerDropsAllOldGapsAtOnce(t *testing.T) {
	var a assembler
	now := time.Unix(0, 0)
	seq := uint16(0)
	for _, p := range packets(picture(true, 100, 1), seq, 8) {
		a.push(p, now)
		seq++
	}
	for i := 0; i < 5; i++ {
		for j, p := range packets(picture(false, 3000, 2), seq, uint32(i)) {
			if j != 1 {
				a.push(p, now)
			}
			seq++
		}
	}
	now = now.Add(lateWait + time.Millisecond)
	var got []unit
	for _, p := range packets(picture(true, 100, 3), seq, 9) {
		got = append(got, a.push(p, now)...)
	}
	if len(got) != 1 || !got[0].key || len(a.pending) != 0 {
		t.Fatalf("%d frames came out and %d packets are still held", len(got), len(a.pending))
	}
}

func TestAssemblerDoesNotStartTheTimeOfAGapAgain(t *testing.T) {
	var a assembler
	now := time.Unix(0, 0)
	for _, p := range packets(picture(true, 100, 1), 0, 8) {
		a.push(p, now)
	}
	unit := packets(picture(false, 9000, 2), a.next, 9)
	// All but the first and the last are lost, and come again last first.
	a.push(unit[0], now)
	for i := len(unit) - 1; i > 0 && !a.waitKey; i-- {
		a.push(unit[i], now)
		now = now.Add(100 * time.Millisecond)
	}
	if waited := now.Sub(time.Unix(0, 0)); !a.waitKey || waited > lateWait+200*time.Millisecond {
		t.Fatalf("after %v, given up: %v", waited, a.waitKey)
	}
}

func TestKeyframe(t *testing.T) {
	if !keyframe(picture(true, 10, 1)) || keyframe(picture(false, 10, 1)) || keyframe(sps) {
		t.Fatal("wrong")
	}
}

// lossy loses one packet from inside a frame when told to.
type lossy struct {
	interceptor.NoOp
	lose atomic.Bool
	gone atomic.Bool // what is sent again is lost too
}

func (l *lossy) NewInterceptor(string) (interceptor.Interceptor, error) { return l, nil }

func (l *lossy) BindLocalStream(info *interceptor.StreamInfo, w interceptor.RTPWriter) interceptor.RTPWriter {
	return interceptor.RTPWriterFunc(func(h *rtp.Header, payload []byte, a interceptor.Attributes) (int, error) {
		// Neither the first nor the last part of a NAL unit sent in parts (FU-A, RFC 6184 5.8).
		inside := payload[0]&0x1f == 28 && payload[1]&0xc0 == 0
		if inside && l.lose.CompareAndSwap(true, false) {
			return len(payload), nil
		}
		if l.gone.Load() && h.SSRC != info.SSRC {
			return len(payload), nil
		}
		return w.Write(h, payload, a)
	})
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
	link   *lossy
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
	link := &lossy{}
	registry.Add(link)
	if err := webrtc.RegisterDefaultInterceptors(media, registry); err != nil {
		t.Fatal(err)
	}
	pc, err := webrtc.NewAPI(webrtc.WithMediaEngine(media), webrtc.WithInterceptorRegistry(registry)).NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	c := &computer{pc: pc, link: link, input: make(chan string, 16), hover: make(chan string, 16), pli: make(chan struct{}, 16), events: newEvents()}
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
	sent := make(chan struct{})
	go func() {
		defer close(sent)
		for i := 0; i < 20; i++ {
			_ = c.track.WriteSample(media.Sample{Data: picture(false, 100, 9), Duration: time.Second / 30})
			time.Sleep(10 * time.Millisecond)
		}
	}()
	wait(t, c.pli)
	// Two frames written at once would mix their packets.
	<-sent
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

func TestViewerShowsAFrameOnceItsLostPacketComesAgain(t *testing.T) {
	c := connect(t)
	// The track may start after the first frames, and shows nothing before a keyframe.
	for len(c.events.frames) == 0 {
		_ = c.track.WriteSample(media.Sample{Data: picture(true, 3000, 1), Duration: time.Second / 30})
		time.Sleep(20 * time.Millisecond)
	}
	next := picture(false, 5000, 2)
	c.link.lose.Store(true)
	if err := c.track.WriteSample(media.Sample{Data: next, Duration: time.Second / 30}); err != nil {
		t.Fatal(err)
	}
	// No packet follows the frame, as on a screen that no longer changes.
	for {
		if got := wait(t, c.events.frames); !got.key {
			if c.link.lose.Load() || !bytes.Equal(got.data, annexB(next)) {
				t.Fatal("not the frame that lost a packet")
			}
			return
		}
	}
}

func TestViewerAsksForAKeyframeWhenALostPacketNeverComes(t *testing.T) {
	c := connect(t)
	for len(c.events.frames) == 0 {
		_ = c.track.WriteSample(media.Sample{Data: picture(true, 3000, 1), Duration: time.Second / 30})
		time.Sleep(20 * time.Millisecond)
	}
	for len(c.pli) > 0 {
		<-c.pli
	}
	c.link.gone.Store(true)
	c.link.lose.Store(true)
	if err := c.track.WriteSample(media.Sample{Data: picture(false, 5000, 2), Duration: time.Second / 30}); err != nil {
		t.Fatal(err)
	}
	// No packet follows, as on a screen that no longer changes. The first request may be lost too.
	wait(t, c.pli)
	wait(t, c.pli)
	if err := c.track.WriteSample(media.Sample{Data: picture(true, 3000, 3), Duration: time.Second / 30}); err != nil {
		t.Fatal(err)
	}
	for {
		got := wait(t, c.events.frames)
		if !got.key {
			t.Fatal("the frame that lost a packet was shown")
		}
		if bytes.Equal(got.data, annexB(picture(true, 3000, 3))) {
			return
		}
	}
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
