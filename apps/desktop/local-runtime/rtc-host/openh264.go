package main

// A Linux computer's screen comes as pixels (Xvnc's Raw rectangles), so rtc-host encodes it
// itself with OpenH264: Cisco's own binary, which carries Cisco's H.264 patent licence only when
// each computer downloads it from Cisco. It is fetched once at a fixed version, checked against
// its SHA-256 before every load, and called through purego, so this program needs no C to build.

import (
	"compress/bzip2"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"time"
	"unsafe"

	"github.com/ebitengine/purego"
)

// Cisco's builds of OpenH264 2.7.0 and the SHA-256 Cisco publishes for each.
var openh264Builds = map[string]struct{ name, sum string }{
	"linux/amd64": {"libopenh264-2.7.0-linux64.8.so", "1522f873a482923c5ec018a4415e1866898197528828c50f90fd300c94620df3"},
	"linux/arm64": {"libopenh264-2.7.0-linux-arm64.8.so", "9ac664b0154fd0868491c2a904397b8a05779874c0603b8b1f16ad15de1ffd82"},
}

const (
	openh264Site = "https://ciscobinary.openh264.org/"
	// The library is about 1.5 MB; nothing larger is it.
	maxLibrary = 8 << 20
)

func openh264Build() (struct{ name, sum string }, error) {
	build, ok := openh264Builds[runtime.GOOS+"/"+runtime.GOARCH]
	if !ok {
		return build, fmt.Errorf("no OpenH264 build for %s/%s", runtime.GOOS, runtime.GOARCH)
	}
	return build, nil
}

// verified reads the library at path and tells whether it is the build this program expects.
func verified(path string) error {
	build, err := openh264Build()
	if err != nil {
		return err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if sum := sha256.Sum256(data); hex.EncodeToString(sum[:]) != build.sum {
		return errors.New("OpenH264 does not match its SHA-256")
	}
	return nil
}

// fetchOpenH264 makes sure dir holds Cisco's library, downloading it when it is missing or not
// the expected build, and checks that it loads; it returns the library's path.
func fetchOpenH264(dir, site string) (string, error) {
	build, err := openh264Build()
	if err != nil {
		return "", err
	}
	path := filepath.Join(dir, build.name)
	if verified(path) != nil {
		if err := download(site+build.name+".bz2", path); err != nil {
			return "", err
		}
	}
	e, err := newEncoder(path)
	if err != nil {
		return "", err
	}
	e.close()
	return path, nil
}

// download puts Cisco's library at path only once it has the expected SHA-256.
func download(url, path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	client := http.Client{Timeout: 2 * time.Minute}
	response, err := client.Get(url)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("OpenH264 download: %s", response.Status)
	}
	temp, err := os.CreateTemp(filepath.Dir(path), ".openh264-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	data := bzip2.NewReader(io.LimitReader(response.Body, maxLibrary))
	if _, err := io.Copy(temp, io.LimitReader(data, maxLibrary)); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	if err := verified(temp.Name()); err != nil {
		return err
	}
	return os.Rename(temp.Name(), path)
}

// The C structs OpenH264 is called with (codec_app_def.h); Go lays these fields out as C does.
type encParamBase struct {
	usageType     int32
	width, height int32
	bitrate       int32
	rcMode        int32
	maxFrameRate  float32
}

type sourcePicture struct {
	colorFormat   int32
	stride        [4]int32
	data          [4]*byte
	width, height int32
	timestamp     int64
	psnr          [3]bool
}

type layerInfo struct {
	temporalID, spatialID, qualityID uint8
	frameType                        int32
	layerType                        uint8
	subSeqID                         int32
	nalCount                         int32
	nalLengths                       *int32
	bitstream                        *byte
	psnr                             [3]float32
}

type frameInfo struct {
	layerNum  int32
	layers    [128]layerInfo
	frameType int32
	frameSize int32
	timestamp int64
}

type bitrateInfo struct {
	layer   int32
	bitrate int32
}

const (
	screenContentRealTime = 1
	rcBitrateMode         = 1
	videoFormatI420       = 23
	frameTypeSkip         = 4
	optionDataFormat      = 0
	optionBitrate         = 5
	optionFrameSkip       = 9
	optionTraceLevel      = 25
	logError              = 1
	spatialLayerAll       = 4
)

// The functions of ISVCEncoderVtbl (codec_api.h), by their place in it.
const (
	vInitialize      = 0
	vUninitialize    = 3
	vEncodeFrame     = 4
	vForceIntraFrame = 6
	vSetOption       = 7
)

type encoder struct {
	destroy func(**[9]uintptr)
	// An ISVCEncoder*: a pointer to the pointer to its table of functions.
	self    **[9]uintptr
	width   int
	height  int
	bitrate int
	started time.Time
	info    frameInfo
}

func newEncoder(path string) (*encoder, error) {
	if err := verified(path); err != nil {
		return nil, err
	}
	lib, err := purego.Dlopen(path, purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		return nil, err
	}
	var create func(***[9]uintptr) int32
	purego.RegisterLibFunc(&create, lib, "WelsCreateSVCEncoder")
	e := &encoder{started: time.Now()}
	purego.RegisterLibFunc(&e.destroy, lib, "WelsDestroySVCEncoder")
	if create(&e.self) != 0 || e.self == nil {
		return nil, errors.New("OpenH264 made no encoder")
	}
	// Its warnings are about settings it adjusts for screen content itself.
	level := new(int32)
	*level = logError
	e.call(vSetOption, optionTraceLevel, uintptr(unsafe.Pointer(level)))
	runtime.KeepAlive(level)
	return e, nil
}

// call runs the encoder's function at place n of its table.
func (e *encoder) call(n int, args ...uintptr) int32 {
	self := uintptr(unsafe.Pointer(e.self))
	r, _, _ := purego.SyscallN((*e.self)[n], append([]uintptr{self}, args...)...)
	return int32(r)
}

// start sets the encoder up for pictures of this size, again if it was for another.
func (e *encoder) start(width, height, bitrate int) error {
	if e.width == width && e.height == height {
		return e.rate(bitrate)
	}
	if e.width != 0 {
		e.call(vUninitialize)
	}
	param := &encParamBase{
		usageType: screenContentRealTime, width: int32(width), height: int32(height),
		bitrate: int32(bitrate), rcMode: rcBitrateMode, maxFrameRate: 30,
	}
	if e.call(vInitialize, uintptr(unsafe.Pointer(param))) != 0 {
		e.width = 0
		return errors.New("OpenH264 did not start")
	}
	format := new(int32)
	*format = videoFormatI420
	e.call(vSetOption, optionDataFormat, uintptr(unsafe.Pointer(format)))
	// The pacer keeps to the link's bitrate, so a frame is never skipped to: a skipped last
	// change would stay unseen on a screen that then keeps still.
	skip := new(bool)
	e.call(vSetOption, optionFrameSkip, uintptr(unsafe.Pointer(skip)))
	runtime.KeepAlive(param)
	runtime.KeepAlive(format)
	runtime.KeepAlive(skip)
	e.width, e.height, e.bitrate = width, height, bitrate
	return nil
}

func (e *encoder) rate(bitrate int) error {
	if bitrate == e.bitrate {
		return nil
	}
	info := &bitrateInfo{layer: spatialLayerAll, bitrate: int32(bitrate)}
	if e.call(vSetOption, optionBitrate, uintptr(unsafe.Pointer(info))) != 0 {
		return errors.New("OpenH264 took no bitrate")
	}
	runtime.KeepAlive(info)
	e.bitrate = bitrate
	return nil
}

// encode makes one access unit in Annex B from a picture, or nothing where the encoder skipped it.
func (e *encoder) encode(p *picture, key bool) ([]byte, error) {
	if key {
		// ForceIntraFrame(bIDR true, iLayerId -1 for every layer); -1 is all ones in the register.
		e.call(vForceIntraFrame, 1, ^uintptr(0))
	}
	source := &sourcePicture{
		colorFormat: videoFormatI420,
		stride:      [4]int32{int32(p.width), int32(p.width / 2), int32(p.width / 2)},
		data:        [4]*byte{&p.y[0], &p.u[0], &p.v[0]},
		width:       int32(p.width), height: int32(p.height),
		timestamp: time.Since(e.started).Milliseconds(),
	}
	e.info = frameInfo{}
	if e.call(vEncodeFrame, uintptr(unsafe.Pointer(source)), uintptr(unsafe.Pointer(&e.info))) != 0 {
		return nil, errors.New("OpenH264 did not encode")
	}
	runtime.KeepAlive(source)
	runtime.KeepAlive(p)
	if e.info.frameType == frameTypeSkip {
		return nil, nil
	}
	var unit []byte
	for _, layer := range e.info.layers[:e.info.layerNum] {
		size := 0
		for _, n := range unsafe.Slice(layer.nalLengths, layer.nalCount) {
			size += int(n)
		}
		unit = append(unit, unsafe.Slice(layer.bitstream, size)...)
	}
	return unit, nil
}

func (e *encoder) close() {
	if e.width != 0 {
		e.call(vUninitialize)
	}
	e.destroy(e.self)
}

// picture is the screen as it is now: its RGBX pixels, kept whole so any frame can be encoded
// from them, and the I420 planes the encoder takes, brought up to date where they changed.
type picture struct {
	width, height int
	rgbx          []byte
	y, u, v       []byte
	dirty         image.Rectangle
}

// resize starts a picture of this size, black; H.264 takes an even size, so an odd side grows by one.
func (p *picture) resize(width, height int) {
	p.width, p.height = (width+1)&^1, (height+1)&^1
	p.rgbx = make([]byte, p.width*p.height*4)
	p.y = make([]byte, p.width*p.height)
	p.u = make([]byte, p.width*p.height/4)
	p.v = make([]byte, p.width*p.height/4)
	p.dirty = image.Rect(0, 0, p.width, p.height)
}

// paint copies one rectangle of RGBX pixels in.
func (p *picture) paint(x, y, width, height int, pixels []byte) error {
	area := image.Rect(x, y, x+width, y+height)
	if !area.In(image.Rect(0, 0, p.width, p.height)) || len(pixels) != width*height*4 {
		return errors.New("a rectangle outside the screen")
	}
	for row := 0; row < height; row++ {
		copy(p.rgbx[((y+row)*p.width+x)*4:], pixels[row*width*4:(row+1)*width*4])
	}
	p.dirty = p.dirty.Union(area)
	return nil
}

// convert brings the I420 planes up to date where the pixels changed (BT.601, limited range).
func (p *picture) convert() {
	r := p.dirty
	r.Min.X, r.Min.Y = r.Min.X&^1, r.Min.Y&^1
	r.Max.X, r.Max.Y = min((r.Max.X+1)&^1, p.width), min((r.Max.Y+1)&^1, p.height)
	for y := r.Min.Y; y < r.Max.Y; y += 2 {
		for x := r.Min.X; x < r.Max.X; x += 2 {
			var red, green, blue int
			for _, at := range [4]int{y*p.width + x, y*p.width + x + 1, (y+1)*p.width + x, (y+1)*p.width + x + 1} {
				R, G, B := int(p.rgbx[at*4]), int(p.rgbx[at*4+1]), int(p.rgbx[at*4+2])
				p.y[at] = byte((66*R+129*G+25*B+128)>>8 + 16)
				red, green, blue = red+R, green+G, blue+B
			}
			red, green, blue = red/4, green/4, blue/4
			c := y/2*p.width/2 + x/2
			p.u[c] = byte((-38*red-74*green+112*blue+128)>>8 + 128)
			p.v[c] = byte((112*red-94*green-18*blue+128)>>8 + 128)
		}
	}
	p.dirty = image.Rectangle{}
}
