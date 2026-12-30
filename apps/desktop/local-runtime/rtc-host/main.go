// rtc-host offers this computer's screen to one viewer over WebRTC (#7476). Nuphos Desktop starts
// one per viewer (rtc-host.ts) and talks to it over stdin and stdout in frames of a 4-byte
// big-endian length, a type byte, and a payload:
//
//	in  'c'  the viewer's ICE servers as JSON: starts the peer connection, whose offer comes out
//	in  's'  a signal from the viewer as JSON: its answer or a candidate
//	in  'v'  one H.264 access unit in Annex B, as the screen host encoded it
//	in  'z'  the screen's new size: a 16-bit width and height
//	in  'r'  a changed rectangle: 16-bit x, y, width and height, then its RGBX pixels
//	in  'e'  the end of a screen update: its picture is encoded and sent as one 'v' would be
//	out 't'  a text for the viewer's stream: {"rtc":…} to signal, {"input":…} for an input event
//	out 'w'  the screen may send its next frame: one for each 'v', once the link has room for it
//	out 'k'  the next frame must be a keyframe
//	out 'q'  the RFB quality level, one byte 0-9, whose bitrate the link has room for
//
// The units go into RTP as they are (RFC 6184): the screen is encoded once, by the screen host,
// or where it sends pixels ('z', 'r', 'e'), by OpenH264 here (openh264.go). That takes the
// library's path as the one argument; `rtc-host openh264 <dir>` fetches it there and prints it.
// Lost packets are sent again (NACK, RTX) or the picture restarts on a keyframe (PLI, FIR), and
// the bitrate follows the send-side estimate made from transport-wide feedback (TWCC, GCC).
package main

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/interceptor/pkg/cc"
	"github.com/pion/interceptor/pkg/gcc"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

// Bits per second of each RFB quality level, as the screen host encodes it (mac-screen-host.swift).
// Level 6, noVNC's default, is what the host always sent before.
var levels = []int{500_000, 1_000_000, 1_500_000, 2_000_000, 3_000_000, 4_000_000, 6_000_000, 8_000_000, 10_000_000, 12_000_000}

const (
	// The estimate starts where level 6 fits, and is never asked to carry more than level 9 with room.
	startBitrate = 8_000_000
	minBitrate   = 300_000
	maxBitrate   = 16_000_000
	// The encoder gets this share of the estimate: the rest is RTP, retransmissions and keyframes.
	encoderShare = 0.8
	// A level holds at least this long, so the encoder is not retuned on every report.
	levelHold = time.Second
	// The next frame is asked for once what was sent before it leaves within one frame at 30 a second.
	frameSlack = 33 * time.Millisecond
	// A frame that would wait longer than this behind the ones before it is dropped, and the
	// picture restarts on a keyframe once the link has room again.
	maxBacklog = 250 * time.Millisecond
	// A viewer that lost its picture gets one keyframe in this long: a loss report sent before the
	// last keyframe reached it asks for nothing new.
	keyHold = 500 * time.Millisecond
	// An input event is a few dozen bytes.
	maxInput = 128
	maxFrame = 16 << 20
)

// level is the highest quality level whose bitrate fits in `bitrate`.
func level(bitrate int) byte {
	for i := len(levels) - 1; i > 0; i-- {
		if float64(levels[i]) <= float64(bitrate)*encoderShare {
			return byte(i)
		}
	}
	return 0
}

// keyframe tells whether an Annex B access unit starts a picture on its own: an IDR slice or the
// parameter sets the screen host puts before one.
func keyframe(unit []byte) bool {
	for i := 0; i+3 < len(unit); i++ {
		if unit[i] == 0 && unit[i+1] == 0 && unit[i+2] == 1 {
			if kind := unit[i+3] & 0x1f; kind == 5 || kind == 7 {
				return true
			}
			i += 2
		}
	}
	return false
}

// out writes frames to Nuphos Desktop, one at a time.
type out struct {
	mu sync.Mutex
	w  io.Writer
	// Ends this process: its viewer or Nuphos Desktop is gone.
	quit func()
}

func (o *out) send(kind byte, payload []byte) {
	frame := make([]byte, 5+len(payload))
	binary.BigEndian.PutUint32(frame, uint32(1+len(payload)))
	frame[4] = kind
	copy(frame[5:], payload)
	o.mu.Lock()
	defer o.mu.Unlock()
	if _, err := o.w.Write(frame); err != nil {
		o.quit()
	}
}

func (o *out) text(value any) {
	if data, err := json.Marshal(value); err == nil {
		o.send('t', data)
	}
}

// pacer sends each frame as it comes, asks for the next once the link has room for it, and
// drops frames that would wait too long behind the ones before.
type pacer struct {
	mu        sync.Mutex
	out       *out
	track     *webrtc.TrackLocalStaticSample
	connected bool
	// A frame came whose 'w' is not sent yet.
	owed bool
	// The picture restarts on the next keyframe; frames before it are dropped.
	needKey bool
	// When what was sent so far has left, at the estimated bitrate.
	busy     time.Time
	keyed    time.Time
	bitrate  int
	level    byte
	leveled  time.Time
	lastSent time.Time
	timer    *time.Timer
}

func (p *pacer) frame(unit []byte) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.owed = true
	now := time.Now()
	key := keyframe(unit)
	if !p.connected || !key && (p.needKey || p.busy.Sub(now) > maxBacklog) {
		if p.connected && !p.needKey {
			p.out.send('k', nil)
		}
		p.needKey = true
		p.want()
		return
	}
	p.needKey = false
	if key {
		p.keyed = now
	}
	duration := frameSlack
	if !p.lastSent.IsZero() {
		duration = now.Sub(p.lastSent)
	}
	p.lastSent = now
	if err := p.track.WriteSample(media.Sample{Data: unit, Duration: duration}); err != nil {
		fmt.Fprintln(os.Stderr, "rtc-host: write:", err)
	}
	if p.busy.Before(now) {
		p.busy = now
	}
	p.busy = p.busy.Add(time.Duration(float64(len(unit)*8) / float64(p.bitrate) * float64(time.Second)))
	p.want()
}

// want sends the owed 'w' once the link has room, or sets a timer for when it will; under p.mu.
func (p *pacer) want() {
	if !p.owed || !p.connected || p.timer != nil {
		return
	}
	if backlog := time.Until(p.busy); backlog > frameSlack {
		p.timer = time.AfterFunc(backlog-frameSlack, func() {
			p.mu.Lock()
			defer p.mu.Unlock()
			p.timer = nil
			p.want()
		})
		return
	}
	p.owed = false
	p.out.send('w', nil)
}

// skip is an update that changed nothing worth sending: the screen may send its next.
func (p *pacer) skip() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.owed = true
	p.want()
}

// target is the bitrate to encode at and whether the next frame must be a keyframe.
func (p *pacer) target() (int, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return levels[p.level], p.needKey
}

// lost asks for a keyframe for a viewer whose picture broke, unless one is asked for and not come,
// or was sent within keyHold.
func (p *pacer) lost() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.connected || p.needKey || time.Since(p.keyed) < keyHold {
		return
	}
	p.needKey = true
	p.out.send('k', nil)
}

func (p *pacer) connect() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.connected {
		return
	}
	p.connected = true
	p.needKey = true
	p.out.send('q', []byte{p.level})
	p.leveled = time.Now()
	p.out.send('k', nil)
	p.want()
}

func (p *pacer) estimate(bitrate int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.bitrate = max(bitrate, minBitrate)
	next := level(p.bitrate)
	if next != p.level && p.connected && time.Since(p.leveled) >= levelHold {
		p.level = next
		p.leveled = time.Now()
		p.out.send('q', []byte{next})
	}
}

// server is an ICE server as the browser takes it: urls may be one or a list.
type server struct {
	URLs       json.RawMessage `json:"urls"`
	Username   string          `json:"username"`
	Credential string          `json:"credential"`
}

func iceServers(data []byte) ([]webrtc.ICEServer, error) {
	var list []server
	if err := json.Unmarshal(data, &list); err != nil {
		return nil, err
	}
	servers := make([]webrtc.ICEServer, 0, len(list))
	for _, s := range list {
		var urls []string
		if err := json.Unmarshal(s.URLs, &urls); err != nil {
			var one string
			if err := json.Unmarshal(s.URLs, &one); err != nil {
				return nil, err
			}
			urls = []string{one}
		}
		servers = append(servers, webrtc.ICEServer{URLs: urls, Username: s.Username, Credential: s.Credential})
	}
	return servers, nil
}

// direct sends each packet of the one video stream at once. Pion's NoOpPacer does too, but refuses
// packets sent again, whose RTX SSRC it does not know (pion/interceptor#406).
type direct struct{ interceptor.RTPWriter }

func (d *direct) AddStream(_ uint32, writer interceptor.RTPWriter) { d.RTPWriter = writer }
func (d *direct) SetTargetBitrate(int)                             {}
func (d *direct) Close() error                                     { return nil }

// api is Pion with H.264 only, NACK answered over RTX, and the GCC estimate from TWCC feedback.
func api(estimates chan<- cc.BandwidthEstimator) (*webrtc.API, error) {
	m := &webrtc.MediaEngine{}
	feedback := []webrtc.RTCPFeedback{
		{Type: "ccm", Parameter: "fir"}, {Type: "nack"}, {Type: "nack", Parameter: "pli"}, {Type: "transport-cc"},
	}
	// High first, as the screen host encodes it; a viewer that only takes Constrained Baseline still decodes it.
	for i, profile := range []string{"640c1f", "42e01f"} {
		pt := webrtc.PayloadType(102 + 2*i)
		if err := m.RegisterCodec(webrtc.RTPCodecParameters{RTPCodecCapability: webrtc.RTPCodecCapability{
			MimeType: webrtc.MimeTypeH264, ClockRate: 90000, RTCPFeedback: feedback,
			SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=" + profile,
		}, PayloadType: pt}, webrtc.RTPCodecTypeVideo); err != nil {
			return nil, err
		}
		if err := m.RegisterCodec(webrtc.RTPCodecParameters{RTPCodecCapability: webrtc.RTPCodecCapability{
			MimeType: webrtc.MimeTypeRTX, ClockRate: 90000, SDPFmtpLine: fmt.Sprintf("apt=%d", pt),
		}, PayloadType: pt + 1}, webrtc.RTPCodecTypeVideo); err != nil {
			return nil, err
		}
	}
	// A packet goes through these last added first: NACK keeps it as the application wrote it,
	// then it gets its transport-wide sequence number, which the estimate is made from.
	r := &interceptor.Registry{}
	// No pacer of its own: frames are paced before they are encoded, so nothing waits here.
	congestion, err := cc.NewInterceptor(func() (cc.BandwidthEstimator, error) {
		return gcc.NewSendSideBWE(
			gcc.SendSideBWEInitialBitrate(startBitrate), gcc.SendSideBWEMinBitrate(minBitrate),
			gcc.SendSideBWEMaxBitrate(maxBitrate), gcc.SendSideBWEPacer(&direct{}),
		)
	})
	if err != nil {
		return nil, err
	}
	congestion.OnNewPeerConnection(func(_ string, estimator cc.BandwidthEstimator) { estimates <- estimator })
	r.Add(congestion)
	if err := webrtc.ConfigureTWCCHeaderExtensionSender(m, r); err != nil {
		return nil, err
	}
	if err := webrtc.ConfigureNack(m, r); err != nil {
		return nil, err
	}
	if err := m.RegisterHeaderExtension(webrtc.RTPHeaderExtensionCapability{URI: playoutDelay}, webrtc.RTPCodecTypeVideo); err != nil {
		return nil, err
	}
	r.Add(&atOnce{})
	if err := webrtc.ConfigureRTCPReports(r); err != nil {
		return nil, err
	}
	return webrtc.NewAPI(webrtc.WithMediaEngine(m), webrtc.WithInterceptorRegistry(r)), nil
}

// playoutDelay says how long a viewer may hold a frame before it shows it: a shortest and a longest
// time, 12 bits each. Unless told, a browser holds each one for a while to play them evenly, which
// suits a call but makes a desktop feel slow.
const playoutDelay = "http://www.webrtc.org/experiments/rtp-hdrext/playout-delay"

// atOnce asks for no such delay, on every packet, if the viewer knows the extension.
type atOnce struct{ interceptor.NoOp }

func (a *atOnce) NewInterceptor(string) (interceptor.Interceptor, error) { return a, nil }

func (*atOnce) BindLocalStream(info *interceptor.StreamInfo, writer interceptor.RTPWriter) interceptor.RTPWriter {
	for _, e := range info.RTPHeaderExtensions {
		if e.URI == playoutDelay {
			return interceptor.RTPWriterFunc(func(h *rtp.Header, payload []byte, a interceptor.Attributes) (int, error) {
				if err := h.SetExtension(uint8(e.ID), []byte{0, 0, 0}); err != nil {
					return 0, err
				}
				return writer.Write(h, payload, a)
			})
		}
	}
	return writer
}

// peer is the one connection to the viewer.
type peer struct {
	out   *out
	pacer *pacer
	pc    *webrtc.PeerConnection
}

func (p *peer) start(config []byte) error {
	servers, err := iceServers(config)
	if err != nil {
		return err
	}
	estimates := make(chan cc.BandwidthEstimator, 1)
	a, err := api(estimates)
	if err != nil {
		return err
	}
	pc, err := a.NewPeerConnection(webrtc.Configuration{ICEServers: servers})
	if err != nil {
		return err
	}
	p.pc = pc
	estimator := <-estimates
	p.pacer.estimate(estimator.GetTargetBitrate())
	estimator.OnTargetBitrateChange(p.pacer.estimate)

	track, err := webrtc.NewTrackLocalStaticSample(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeH264}, "video", "screen")
	if err != nil {
		return err
	}
	p.pacer.track = track
	transceiver, err := pc.AddTransceiverFromTrack(track, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly})
	if err != nil {
		return err
	}
	go p.feedback(transceiver.Sender())

	// Clicks and keys arrive in order and all of them; a move with no button down only matters
	// until the next one, so it is never sent again. One that comes late must not let go of a
	// button pressed after it: while one is down, moves come on the input channel and late ones are dropped.
	input, err := pc.CreateDataChannel("input", nil)
	if err != nil {
		return err
	}
	unordered, none := false, uint16(0)
	hover, err := pc.CreateDataChannel("hover", &webrtc.DataChannelInit{Ordered: &unordered, MaxRetransmits: &none})
	if err != nil {
		return err
	}
	var mu sync.Mutex
	down := false
	input.OnMessage(func(message webrtc.DataChannelMessage) {
		if !message.IsString || len(message.Data) > maxInput {
			return
		}
		var event struct {
			K string `json:"k"`
			B int    `json:"b"`
		}
		mu.Lock()
		if json.Unmarshal(message.Data, &event) == nil && event.K == "p" {
			down = event.B != 0
		}
		mu.Unlock()
		p.out.text(map[string]string{"input": string(message.Data)})
	})
	hover.OnMessage(func(message webrtc.DataChannelMessage) {
		mu.Lock()
		late := down
		mu.Unlock()
		if !late && message.IsString && len(message.Data) <= maxInput {
			p.out.text(map[string]string{"input": string(message.Data)})
		}
	})
	pc.OnICECandidate(func(candidate *webrtc.ICECandidate) {
		if candidate != nil {
			p.out.text(map[string]any{"rtc": map[string]any{"kind": "candidate", "candidate": candidate.ToJSON()}})
		}
	})
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		switch state {
		case webrtc.PeerConnectionStateConnected:
			p.pacer.connect()
		case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
			// The viewer goes back to the RFB bytes on its stream; this peer is over.
			p.out.quit()
		}
	})
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		return err
	}
	// Sent before setting it starts gathering: a viewer takes no candidate before the offer.
	p.out.text(map[string]any{"rtc": map[string]string{"kind": "offer", "sdp": offer.SDP}})
	return pc.SetLocalDescription(offer)
}

// feedback reads what the viewer reports about the video, which the interceptors act on, and
// asks for a keyframe when its picture broke.
func (p *peer) feedback(sender *webrtc.RTPSender) {
	for {
		packets, _, err := sender.ReadRTCP()
		if err != nil {
			return
		}
		for _, packet := range packets {
			switch packet.(type) {
			case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
				p.pacer.lost()
			}
		}
	}
}

func (p *peer) signal(data []byte) error {
	if p.pc == nil {
		return errors.New("a signal before the config")
	}
	var rtc struct {
		Kind      string                   `json:"kind"`
		SDP       string                   `json:"sdp"`
		Candidate *webrtc.ICECandidateInit `json:"candidate"`
	}
	if err := json.Unmarshal(data, &rtc); err != nil {
		return err
	}
	switch {
	case rtc.Kind == "answer":
		return p.pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: rtc.SDP})
	case rtc.Kind == "candidate" && rtc.Candidate != nil:
		return p.pc.AddICECandidate(*rtc.Candidate)
	}
	return nil
}

// encode sends the screen's picture as it is now.
func (p *peer) encode(e *encoder, picture *picture) error {
	if picture.width == 0 {
		return errors.New("pixels before a size")
	}
	picture.convert()
	bitrate, key := p.pacer.target()
	if err := e.start(picture.width, picture.height, bitrate); err != nil {
		return err
	}
	unit, err := e.encode(picture, key)
	if err != nil {
		return err
	}
	if unit == nil {
		p.pacer.skip()
	} else {
		p.pacer.frame(unit)
	}
	return nil
}

// run serves one viewer until Nuphos Desktop closes stdin; a screen that sends pixels needs the
// OpenH264 at library.
func run(in io.Reader, w io.Writer, quit func(), library string) error {
	o := &out{w: w, quit: quit}
	p := &peer{out: o, pacer: &pacer{out: o, bitrate: startBitrate, level: level(startBitrate)}}
	var e *encoder
	picture := &picture{}
	defer func() {
		if p.pc != nil {
			_ = p.pc.Close()
		}
		if e != nil {
			e.close()
		}
	}()
	if library != "" {
		var err error
		if e, err = newEncoder(library); err != nil {
			return err
		}
	}
	head := make([]byte, 5)
	for {
		if _, err := io.ReadFull(in, head); err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
		length := binary.BigEndian.Uint32(head)
		if length == 0 || length > maxFrame {
			return errors.New("a frame of a wrong size")
		}
		payload := make([]byte, length-1)
		if _, err := io.ReadFull(in, payload); err != nil {
			return err
		}
		var err error
		switch head[4] {
		case 'c':
			if p.pc == nil {
				err = p.start(payload)
			}
		case 's':
			err = p.signal(payload)
		case 'v':
			if p.pc != nil && len(payload) > 0 {
				p.pacer.frame(payload)
			}
		case 'z':
			if len(payload) != 4 {
				return errors.New("a size of a wrong length")
			}
			// A screen that sends H.264 has no picture here to size.
			if e != nil {
				picture.resize(int(binary.BigEndian.Uint16(payload)), int(binary.BigEndian.Uint16(payload[2:])))
			}
		case 'r':
			if len(payload) < 8 {
				return errors.New("a rectangle of a wrong length")
			}
			at := func(i int) int { return int(binary.BigEndian.Uint16(payload[i:])) }
			err = picture.paint(at(0), at(2), at(4), at(6), payload[8:])
		case 'e':
			if e == nil {
				return errors.New("pixels with no OpenH264")
			}
			if p.pc != nil {
				err = p.encode(e, picture)
			}
		default:
			err = fmt.Errorf("an unknown frame %q", head[4])
		}
		if err != nil {
			return err
		}
	}
}

func main() {
	if len(os.Args) == 3 && os.Args[1] == "openh264" {
		path, err := fetchOpenH264(os.Args[2], openh264Site)
		if err != nil {
			fmt.Fprintln(os.Stderr, "rtc-host:", err)
			os.Exit(1)
		}
		fmt.Println(path)
		return
	}
	library := ""
	if len(os.Args) == 2 {
		library = os.Args[1]
	}
	if err := run(os.Stdin, os.Stdout, func() { os.Exit(0) }, library); err != nil {
		fmt.Fprintln(os.Stderr, "rtc-host:", err)
		os.Exit(1)
	}
}
