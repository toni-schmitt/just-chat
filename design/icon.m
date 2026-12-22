// Render the static app icon with the Dock drawing code at each target size.
#import "../src/desktop/macos/DockArt.h"
#import <ImageIO/ImageIO.h>

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 4) return 1;
        size_t size = strtoul(argv[2], NULL, 10);
        if (!size || size > 1024) return 1;
        NSURL *input = [NSURL fileURLWithPath:@(argv[1])];
        NSURL *output = [NSURL fileURLWithPath:@(argv[3])];
        CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)input, NULL);
        if (!source) return 1;
        CGImageRef scene = CGImageSourceCreateImageAtIndex(source, 0, NULL);
        CFRelease(source);
        if (!scene) return 1;
        CGImageRef icon = CreateTileImage(DrawTile(scene, size, 0), size);
        CGImageRelease(scene);
        if (!icon) return 1;
        CGImageDestinationRef file = CGImageDestinationCreateWithURL(
            (__bridge CFURLRef)output, CFSTR("public.png"), 1, NULL);
        if (file) CGImageDestinationAddImage(file, icon, NULL);
        CGImageRelease(icon);
        if (!file) return 1;
        bool saved = CGImageDestinationFinalize(file);
        CFRelease(file);
        return saved ? 0 : 1;
    }
}
