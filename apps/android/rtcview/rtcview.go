// Package rtcview is the phone's half of a desktop over WebRTC (#7476). It answers the computer's
// offer, puts the H.264 track's RTP back together into access units (RFC 6184) for the phone's own
// hardware decoder, and sends input on the computer's data channels. gomobile binds it for the
// Android and iOS apps; signals go over the desktop's WebSocket as they do for Nuphos Desktop.
//
// A missing packet is asked for again (NACK) while the units after it wait; one that does not come
// in time, or a picture the decoder lost, asks the computer for a keyframe (PLI).
package rtcview

import (
	"encoding/json"
	"errors"
	"net"
	"sync"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/interceptor/pkg/nack"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4"
)

const (
	// A missing packet is waited for this long, so that a NACK can bring it back.
	lateWait = 300 * time.Millisecond
	// Missing packets are asked for this often, until they come.
	nackEvery = 50 * time.Millisecond
	// While packets are missing, the track is read again this often: Pion hands over a packet sent again
	// only when a read starts, and would leave it until the next picture otherwise.
	readEvery = 5 * time.Millisecond
	// More packets than this held behind a gap give up on it at once.
	maxPending = 4096
	// While the picture waits for a keyframe, one is asked for at most this often.
	askEvery = 500 * time.Millisecond
)

// Listener gets what the viewer has for the app, on the viewer's own threads.
type Listener interface {
	// Signal is a signal for the computer: the JSON that goes in {"rtc":…}.
	Signal(json string)
	// Frame is one H.264 access unit in Annex B. key tells that it starts a picture on its own, with
	// a sequence parameter set and an IDR slice; the first frame, and the first after a loss, is one.
	Frame(unit []byte, key bool)
	// Open is called once the input channel is open.
	Open()
	// Lost is called once, if the connection fails or the computer ends it, and never after Close.
	Lost()
}

// Viewer is one peer connection to a computer's screen.
type Viewer struct {
	pc *webrtc.PeerConnection
	l  Listener

	mu       sync.Mutex
	channels map[string]*webrtc.DataChannel
	ssrc     uint32
	asked    time.Time

	end sync.Once
}

// NewViewer starts a peer connection with the ICE servers the backend sent, as JSON; the offer comes next.
func NewViewer(iceServers string, l Listener) (*Viewer, error) {
	var servers []webrtc.ICEServer
	if err := json.Unmarshal([]byte(iceServers), &servers); err != nil {
		return nil, err
	}
	media := &webrtc.MediaEngine{}
	if err := media.RegisterDefaultCodecs(); err != nil {
		return nil, err
	}
	// NACK, RTCP reports, and the transport-wide feedback the computer's estimate is made from.
	registry := &interceptor.Registry{}
	if err := webrtc.RegisterDefaultInterceptorsWithOptions(media, registry,
		webrtc.WithNackGeneratorOptions(nack.GeneratorInterval(nackEvery))); err != nil {
		return nil, err
	}
	api := webrtc.NewAPI(webrtc.WithMediaEngine(media), webrtc.WithInterceptorRegistry(registry))
	pc, err := api.NewPeerConnection(webrtc.Configuration{ICEServers: servers})
	if err != nil {
		return nil, err
	}
	v := &Viewer{pc: pc, l: l, channels: map[string]*webrtc.DataChannel{}}
	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c != nil {
			v.signal(map[string]any{"kind": "candidate", "candidate": c.ToJSON()})
		}
	})
	pc.OnDataChannel(func(d *webrtc.DataChannel) {
		d.OnOpen(func() {
			v.mu.Lock()
			v.channels[d.Label()] = d
			v.mu.Unlock()
			if d.Label() == "input" {
				l.Open()
			}
		})
	})
	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		if track.Kind() == webrtc.RTPCodecTypeVideo {
			v.read(track)
		}
	})
	pc.OnConnectionStateChange(func(s webrtc.PeerConnectionState) {
		if s == webrtc.PeerConnectionStateFailed || s == webrtc.PeerConnectionStateClosed {
			v.lose()
		}
	})
	return v, nil
}

// Signal takes a signal from the computer, the JSON inside its {"rtc":…}: its offer, a candidate, or bye.
func (v *Viewer) Signal(data string) error {
	var s struct {
		Kind      string                   `json:"kind"`
		SDP       string                   `json:"sdp"`
		Candidate *webrtc.ICECandidateInit `json:"candidate"`
	}
	if err := json.Unmarshal([]byte(data), &s); err != nil {
		return err
	}
	switch s.Kind {
	case "offer":
		if err := v.pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: s.SDP}); err != nil {
			return err
		}
		answer, err := v.pc.CreateAnswer(nil)
		if err != nil {
			return err
		}
		// Sent before setting it starts gathering: rtc-host takes no candidate before the answer.
		v.signal(map[string]any{"kind": "answer", "sdp": answer.SDP})
		return v.pc.SetLocalDescription(answer)
	case "candidate":
		if s.Candidate == nil {
			return errors.New("no candidate")
		}
		return v.pc.AddICECandidate(*s.Candidate)
	case "bye":
		// The computer's peer ended, perhaps killed: no need to wait for ICE to notice.
		v.lose()
	}
	return nil
}

// Send sends an input event as text: on the hover channel where lossy and it is open, else on the
// input channel. It tells whether a channel was open to take it.
func (v *Viewer) Send(text string, lossy bool) bool {
	v.mu.Lock()
	channel := v.channels["input"]
	if hover := v.channels["hover"]; lossy && hover != nil {
		channel = hover
	}
	v.mu.Unlock()
	return channel != nil && channel.SendText(text) == nil
}

// Keyframe asks the computer to start the picture again, as when the decoder had to start over.
func (v *Viewer) Keyframe() {
	v.mu.Lock()
	v.asked = time.Time{}
	v.mu.Unlock()
	v.ask()
}

// Close ends the connection without calling Lost.
func (v *Viewer) Close() {
	v.end.Do(func() {})
	_ = v.pc.Close()
}

func (v *Viewer) lose() {
	v.end.Do(v.l.Lost)
	_ = v.pc.Close()
}

func (v *Viewer) signal(s map[string]any) {
	if data, err := json.Marshal(s); err == nil {
		v.l.Signal(string(data))
	}
}

// ask sends a PLI, at most once in askEvery unless Keyframe asked for one now.
func (v *Viewer) ask() {
	v.mu.Lock()
	ssrc, now := v.ssrc, time.Now()
	if ssrc == 0 || now.Sub(v.asked) < askEvery {
		v.mu.Unlock()
		return
	}
	v.asked = now
	v.mu.Unlock()
	_ = v.pc.WriteRTCP([]rtcp.Packet{&rtcp.PictureLossIndication{MediaSSRC: ssrc}})
}

func (v *Viewer) read(track *webrtc.TrackRemote) {
	v.mu.Lock()
	v.ssrc = uint32(track.SSRC())
	v.mu.Unlock()
	var units assembler
	for {
		// A still screen sends nothing more, so neither a gap nor a keyframe can wait for the next packet.
		var deadline time.Time
		if units.gap() {
			deadline = time.Now().Add(readEvery)
		} else if units.waitKey {
			deadline = time.Now().Add(askEvery)
		}
		_ = track.SetReadDeadline(deadline)
		packet, _, err := track.ReadRTP()
		var timeout net.Error
		var whole []unit
		if err == nil {
			whole = units.push(packet, time.Now())
		} else if errors.As(err, &timeout) && timeout.Timeout() {
			whole = units.release(time.Now())
		} else {
			return
		}
		for _, u := range whole {
			v.l.Frame(u.data, u.key)
		}
		if units.waitKey {
			v.ask()
		}
	}
}

type unit struct {
	data []byte
	key  bool
}

// assembler puts packets back in order into access units, each ending with the packet whose marker
// bit is set (RFC 6184 5.1). A gap holds the units after it until its packets come or it is older
// than lateWait; then the unit with the gap is dropped, and so is every unit
// until a keyframe.
type assembler struct {
	started bool
	next    uint16 // the first packet of the next unit
	last    uint16 // the newest packet held
	pending map[uint16]*held
	waitKey bool
}

type held struct {
	*rtp.Packet
	since time.Time // when this packet or a later one first came, so the age of a gap right before it
}

func (a *assembler) push(p *rtp.Packet, now time.Time) []unit {
	seq := p.SequenceNumber
	if !a.started {
		a.started, a.next, a.last, a.waitKey, a.pending = true, seq, seq, true, map[uint16]*held{}
	}
	// Already used, given up on, or here.
	if int16(seq-a.next) < 0 || a.pending[seq] != nil {
		return nil
	}
	h := &held{p, now}
	for later := seq + 1; int16(a.last-later) >= 0; later++ {
		if a.pending[later] != nil {
			h.since = a.pending[later].since
			break
		}
	}
	a.pending[seq] = h
	if int16(seq-a.last) > 0 {
		a.last = seq
	}
	return a.release(now)
}

// gap tells whether a packet before the newest one is missing.
func (a *assembler) gap() bool {
	return a.last-a.next+1 != uint16(len(a.pending))
}

// release gives the whole units that are ready, after giving up on every gap that is too old.
func (a *assembler) release(now time.Time) []unit {
	out := a.take(nil)
	for a.gap() {
		after := a.next
		for a.pending[after] != nil {
			after++
		}
		for a.pending[after] == nil {
			after++
		}
		if now.Sub(a.pending[after].since) <= lateWait && len(a.pending) <= maxPending {
			break
		}
		// The unit with the gap goes: the next starts after the missing packets.
		for ; a.next != after; a.next++ {
			delete(a.pending, a.next)
		}
		a.waitKey = true
		out = a.take(out)
	}
	return out
}

// take appends each whole unit from next on, as long as all its packets are here.
func (a *assembler) take(out []unit) []unit {
	end := a.next
	for ; a.pending[end] != nil; end++ {
		if !a.pending[end].Marker {
			continue
		}
		var h264 codecs.H264Packet
		var data []byte
		broken := false
		for ; a.next != end+1; a.next++ {
			part, err := h264.Unmarshal(a.pending[a.next].Payload)
			broken = broken || err != nil
			data = append(data, part...)
			delete(a.pending, a.next)
		}
		switch {
		case !broken && keyframe(data):
			a.waitKey = false
			out = append(out, unit{data, true})
		case !broken && !a.waitKey && len(data) > 0:
			out = append(out, unit{data, false})
		default:
			a.waitKey = true
		}
	}
	return out
}

// keyframe tells whether an access unit starts a picture on its own: a sequence parameter set and an IDR slice.
func keyframe(data []byte) bool {
	sps, idr := false, false
	for i := 0; i+3 < len(data); i++ {
		if data[i] == 0 && data[i+1] == 0 && data[i+2] == 1 {
			switch data[i+3] & 0x1f {
			case 5:
				idr = true
			case 7:
				sps = true
			}
			i += 2
		}
	}
	return sps && idr
}
