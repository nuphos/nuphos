desktop-red.h264 is a generated 64x64 red H.264 baseline keyframe used by the
TextureView decoder test. It contains no captured screen or private data.

Generate with ffmpeg:

    ffmpeg -f lavfi -i color=c=red:s=64x64:r=1 -frames:v 1 -c:v libx264 -profile:v baseline -pix_fmt yuv420p -tune zerolatency -f h264 desktop-red.h264
