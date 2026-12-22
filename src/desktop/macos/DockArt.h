#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

// 128 points at 2x. Keep the saved tile a fixed-size, uncompressed RGBA bitmap.
enum { TilePixels = 256 };

// The only information shared with the system plug-in is the finished still.
#define DockDomain CFSTR("io.github.toni-schmitt.just-chat")
#define DockKey CFSTR("DockIconRGBA")
#define DockChanged @"io.github.toni-schmitt.just-chat.dockIconChanged"

static inline CGImageRef CreateTileImage(NSData *pixels, size_t size) {
    if (![pixels isKindOfClass:NSData.class] || pixels.length != size * size * 4) return NULL;
    CGDataProviderRef data = CGDataProviderCreateWithCFData((__bridge CFDataRef)pixels);
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGImageRef image = CGImageCreate(size, size, 8, 32, size * 4, rgb,
                                  (CGBitmapInfo)kCGImageAlphaPremultipliedLast, data, NULL, true,
                                  kCGRenderingIntentDefault);
    CGColorSpaceRelease(rgb);
    CGDataProviderRelease(data);
    return image;
}

NSData *DrawTile(CGImageRef scene, size_t size, double phase);
