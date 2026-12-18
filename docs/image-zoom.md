# Image preview

Desktop's ImageLightbox opens an image from a chat thumbnail by growing it out
of the thumbnail on a 0.3 s spring, over a 4 px blur and a black scrim (32% in
dark, 12% in light) that fades in over 100 ms. Closing shrinks it back into
the thumbnail in 0.22 s when it is at fit size and the thumbnail is on screen,
and fades it otherwise; the blur and scrim drop at once. Without a thumbnail
the viewer simply fades in.

The controls sit in one bar under the image: previous/next (for a gallery
only), the file name with a menu (the gallery's images, Copy image, Download,
Copy file name), zoom out/in, a %
menu (Zoom to fit and fixed steps from 25% to 800%), Copy and Download where
the image offers them, a details panel listing the gallery, and close. The bar
is dark in both themes, at most 600 px wide and 16 px above the window's
bottom edge. Below a 528 px window, where the whole row no longer fits, the
arrows, the name and the zoom go together and the bar shrinks around Copy,
Download, Details and close, which fit at any window size. It is faded and inert
while the image grows in or shrinks away. At fit size the image is laid out
above the bar, never under it.

Two pointer shortcuts repeat bar controls where the pointer already is.
SideArrows puts previous/next at the image's left and right edges for a
gallery; they are skipped by the keyboard, since the bar's buttons and ← →
stay the accessible path, and they fade with the bar. Right-clicking the image
opens useImageMenu's menu with Copy image (still images only) and Download,
where the image offers them.

ZoomableImage keeps the zoom and pan from the earlier toolbar. A click toggles
between fit and a zoom of actual size, or twice the fitted size when it
already fits; so do Enter and Space on the focused image. − and + step by
×1.5 up to 800%, and zooming out to the fitted size is fit again, which
follows the window. ⌘/Ctrl with + or =, − and 0 zoom in, out and back to fit
instead of zooming the whole window while a still image is open: the viewer
claims those keys, and the main process then keeps them from the page and the
View menu and sends each press to the viewer. The bare +, −, 0 and 1 keys
still work. Ctrl/⌘ + wheel and a trackpad or touch pinch zoom toward the
pointer; mouse drag and ordinary scroll pan; arrows pan 40 px while the
focused image is enlarged. Otherwise ← and → step through the gallery.
Switching images resets zoom. Esc, the Back shortcut (⌘[ on macOS, Alt+←
elsewhere), the mouse Back button, the X and a click on empty space close it.
Video uses its existing viewer. With reduced motion the open, close and zoom
are instant.

imageZoom.ts owns fit/zoom bounds, the % steps, the click and wheel zoom and
the thumbnail-to-viewer geometry; useImageZoom.ts holds the zoom state;
imageFlight.ts runs the grow, shrink and zoom animations. The `.theme-dark`
class in index.css keeps the bar dark in the light theme. No image transport
or API contract changes are involved.

Captures are from the Desktop dev app on a local stack, with a neutral test
pattern and fixtures/long-image.svg rasterized to 1440x10000.

![The bar, light](images/image-zoom/viewer-bar-light.png)
![100%, dark](images/image-zoom/viewer-100-dark.png)
![Details panel, dark](images/image-zoom/viewer-details-dark.png)
