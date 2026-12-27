package main

import (
	"bytes"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unsafe"
)

// The structs as codec_app_def.h lays them out on a 64-bit computer.
func TestTheStructsAreLaidOutAsOpenH264s(t *testing.T) {
	for _, c := range []struct {
		name      string
		got, want uintptr
	}{
		{"SEncParamBase", unsafe.Sizeof(encParamBase{}), 24},
		{"SSourcePicture", unsafe.Sizeof(sourcePicture{}), 80},
		{"SSourcePicture.pData", unsafe.Offsetof(sourcePicture{}.data), 24},
		{"SSourcePicture.uiTimeStamp", unsafe.Offsetof(sourcePicture{}.timestamp), 64},
		{"SLayerBSInfo", unsafe.Sizeof(layerInfo{}), 56},
		{"SLayerBSInfo.pNalLengthInByte", unsafe.Offsetof(layerInfo{}.nalLengths), 24},
		{"SFrameBSInfo", unsafe.Sizeof(frameInfo{}), 7192},
		{"SFrameBSInfo.sLayerInfo", unsafe.Offsetof(frameInfo{}.layers), 8},
		{"SFrameBSInfo.eFrameType", unsafe.Offsetof(frameInfo{}.frameType), 7176},
	} {
		if c.got != c.want {
			t.Errorf("%s: %d, want %d", c.name, c.got, c.want)
		}
	}
}

func TestAPictureTakesRectanglesInsideItAndConvertsWhereTheyChanged(t *testing.T) {
	var p picture
	p.resize(3, 2)
	if p.width != 4 || p.height != 2 || len(p.u) != 2 {
		t.Fatalf("an odd width grows by one: %dx%d", p.width, p.height)
	}
	p.convert()
	if p.y[0] != 16 || p.u[0] != 128 || p.v[0] != 128 {
		t.Errorf("black is Y 16, U and V 128: %d %d %d", p.y[0], p.u[0], p.v[0])
	}
	white := bytes.Repeat([]byte{255, 255, 255, 0}, 4)
	if err := p.paint(2, 0, 2, 2, white); err != nil {
		t.Fatal(err)
	}
	if err := p.paint(3, 0, 2, 1, white[:8]); err == nil {
		t.Error("a rectangle past the edge is refused")
	}
	if err := p.paint(0, 0, 1, 1, white); err == nil {
		t.Error("pixels of the wrong length are refused")
	}
	p.convert()
	if p.y[0] != 16 || p.y[2] != 235 || p.y[7] != 235 || p.u[1] != 128 || p.v[1] != 128 {
		t.Errorf("white is Y 235 where painted: %v %v %v", p.y, p.u, p.v)
	}
	red := []byte{255, 0, 0, 0}
	if err := p.paint(1, 1, 1, 1, red); err != nil {
		t.Fatal(err)
	}
	p.convert()
	// The 2x2 block around it averages one red pixel with three black ones.
	if p.y[5] != 82 || p.u[0] != 119 || p.v[0] != 156 {
		t.Errorf("red: Y %d U %d V %d", p.y[5], p.u[0], p.v[0])
	}
}

// "not the library", compressed with bzip2.
var notTheLibrary, _ = hex.DecodeString("425a6839314159265359da5959af00000411804000326594202000310340d029803d4305535ce81b070bb9229c28486d2cacd780")

func TestOpenH264IsFetchedOnlyAsTheBuildItsHashNames(t *testing.T) {
	build, err := openh264Build()
	if err != nil {
		t.Skip(err)
	}
	served := 0
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		served++
		if r.URL.Path != "/"+build.name+".bz2" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(notTheLibrary)
	}))
	defer site.Close()
	dir := t.TempDir()
	if _, err := fetchOpenH264(dir, site.URL+"/"); err == nil || !strings.Contains(err.Error(), "SHA-256") {
		t.Fatalf("a library of another hash: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, build.name)); !os.IsNotExist(err) {
		t.Error("a library of another hash is not kept")
	}
	if _, err := fetchOpenH264(dir, site.URL+"/missing/"); err == nil {
		t.Error("a failed download is an error")
	}
	if served != 2 {
		t.Errorf("served %d", served)
	}
	if _, err := newEncoder(filepath.Join(dir, "none")); err == nil {
		t.Error("a library that is not there does not load")
	}
}

// With OPENH264 naming Cisco's library, it encodes a picture that a decoder would start on.
func TestOpenH264EncodesAKeyframe(t *testing.T) {
	path := os.Getenv("OPENH264")
	if path == "" {
		t.Skip("OPENH264 names no library")
	}
	e, err := newEncoder(path)
	if err != nil {
		t.Fatal(err)
	}
	defer e.close()
	var p picture
	p.resize(640, 360)
	for i := range p.rgbx {
		p.rgbx[i] = byte(i)
	}
	p.convert()
	if err := e.start(640, 360, 2_000_000); err != nil {
		t.Fatal(err)
	}
	unit, err := e.encode(&p, true)
	if err != nil || !keyframe(unit) {
		t.Fatalf("a keyframe of %d bytes: %v", len(unit), err)
	}
	if err := p.paint(0, 0, 2, 2, make([]byte, 16)); err != nil {
		t.Fatal(err)
	}
	p.convert()
	if err := e.start(640, 360, 1_000_000); err != nil {
		t.Fatal(err)
	}
	next, err := e.encode(&p, false)
	if err != nil || len(next) == 0 || keyframe(next) {
		t.Fatalf("the next picture, %d bytes: %v", len(next), err)
	}
}

func TestPixelsNeedOpenH264(t *testing.T) {
	inR, inW := io.Pipe()
	done := make(chan error, 1)
	go func() { done <- run(inR, io.Discard, func() {}, "") }()
	write(t, inW, 'z', []byte{0, 4, 0, 2})
	write(t, inW, 'e', nil)
	if err := <-done; err == nil || err.Error() != "pixels with no OpenH264" {
		t.Fatalf("run: %v", err)
	}
}
