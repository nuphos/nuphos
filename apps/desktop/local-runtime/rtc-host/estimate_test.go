package main

import (
	"encoding/binary"
	"testing"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/interceptor/pkg/gcc"
	"github.com/pion/interceptor/pkg/twcc"
	"github.com/pion/rtp"
)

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
