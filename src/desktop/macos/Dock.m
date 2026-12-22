#define NAPI_VERSION 8
#import <node_api.h>
#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>
#import "DockArt.h"

// The closed app's tile belongs to the Dock plug-in. Save only the still, once
// per change, in the app's preferences so it survives a moved or upgraded app.
static void saveStill(NSData *pixels) {
    NSData *previous = CFBridgingRelease(CFPreferencesCopyAppValue(DockKey, DockDomain));
    if ([pixels isEqual:previous]) return;
    CFPreferencesSetAppValue(DockKey, (__bridge CFDataRef)pixels, DockDomain);
    CFPreferencesAppSynchronize(DockDomain);
    [NSDistributedNotificationCenter.defaultCenter postNotificationName:DockChanged
        object:nil userInfo:nil deliverImmediately:YES];
}

enum { RippleFrames = 15, PaintingFrames = 30 };

// All rendering runs on the AppKit thread. Build a single frame on demand on
// the first pass, then blit cached images. Only the current scene stays alive.
@interface JCSceneView : NSView {
    CGImageSourceRef _source;
    CGImageRef _background;
    NSMutableArray<NSImage *> *_frames;
    NSUInteger _index;
    NSTimer *_timer;
}
- (BOOL)load:(NSData *)data photo:(BOOL)photo persist:(BOOL)persist;
- (void)stopTimer;
- (void)play:(int)fps;
@end

@implementation JCSceneView
- (void)dealloc {
    [_timer invalidate];
    if (_source) CFRelease(_source);
    CGImageRelease(_background);
}

- (NSData *)appendFrame {
    NSUInteger i = _frames.count;
    CGImageRef image = _source ? CGImageSourceCreateImageAtIndex(_source, i, NULL)
                               : CGImageRetain(_background);
    if (!image) return nil;
    NSData *pixels = DrawTile(image, TilePixels, (double)i / RippleFrames);
    CGImageRelease(image);
    CGImageRef tile = CreateTileImage(pixels, TilePixels);
    if (!tile) return nil;
    [_frames addObject:[[NSImage alloc] initWithCGImage:tile size:self.bounds.size]];
    CGImageRelease(tile);
    return pixels;
}

- (BOOL)load:(NSData *)data photo:(BOOL)photo persist:(BOOL)persist {
    if (photo) {
        // The shell already decoded and cropped the photo. Never interpret
        // bytes supplied by a renderer as an encoded image or a file name.
        _background = CreateTileImage(data, TilePixels);
    } else {
        _source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
        if (!_source) return NO;
        if (CGImageSourceGetCount(_source) != PaintingFrames) {
            _background = CGImageSourceCreateImageAtIndex(_source, 0, NULL);
            CFRelease(_source);
            _source = NULL;
        }
    }
    if (!_source && !_background) return NO;
    _frames = [NSMutableArray array];
    NSData *still = [self appendFrame];
    if (!still) return NO;
    if (persist) saveStill(still);
    return YES;
}

- (void)drawRect:(NSRect)dirty {
    [_frames[_index] drawInRect:self.bounds fromRect:NSZeroRect
                      operation:NSCompositingOperationCopy fraction:1];
}

- (void)advance {
    NSUInteger next = (_index + 1) % (_source ? PaintingFrames : RippleFrames);
    if (next == _frames.count && ![self appendFrame]) {
        [self play:0];
        return;
    }
    _index = next;
    [NSApp.dockTile display];
}

- (void)stopTimer {
    [_timer invalidate];
    _timer = nil;
}

- (void)play:(int)fps {
    [self stopTimer];
    if (!fps) {
        _index = 0;
        [_frames removeObjectsInRange:NSMakeRange(1, _frames.count - 1)];
        [NSApp.dockTile display];
        return;
    }
    __weak JCSceneView *view = self;
    _timer = [NSTimer timerWithTimeInterval:1.0 / fps repeats:YES block:^(NSTimer *timer) {
        [view advance];
    }];
    _timer.tolerance = .01;
    [NSRunLoop.mainRunLoop addTimer:_timer forMode:NSRunLoopCommonModes];
}
@end

// The main process supplies the artwork only on a scene change. A change of
// speed preserves the playhead and the cache.
static napi_value update(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value args[4];
    int32_t fps;
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||
        (argc != 1 && argc != 4) || napi_get_value_int32(env, args[0], &fps) != napi_ok ||
        (fps != 0 && fps != 6 && fps != 12)) {
        napi_throw_type_error(env, NULL, "Invalid Dock playback rate");
        return NULL;
    }
    @autoreleasepool {
        NSDockTile *dock = NSApp.dockTile;
        NSView *content = dock.contentView;
        JCSceneView *view = [content isKindOfClass:JCSceneView.class] ? (JCSceneView *)content : nil;
        if (argc == 4) {
            void *bytes;
            size_t length;
            bool photo, persist, isBuffer;
            if (napi_is_buffer(env, args[1], &isBuffer) != napi_ok || !isBuffer ||
                napi_get_buffer_info(env, args[1], &bytes, &length) != napi_ok ||
                napi_get_value_bool(env, args[2], &photo) != napi_ok ||
                napi_get_value_bool(env, args[3], &persist) != napi_ok) {
                napi_throw_type_error(env, NULL, "Invalid Dock artwork");
                return NULL;
            }
            JCSceneView *next = [[JCSceneView alloc] initWithFrame:(NSRect){NSZeroPoint, dock.size}];
            next.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
            if (![next load:[NSData dataWithBytes:bytes length:length] photo:photo persist:persist]) {
                napi_throw_error(env, NULL, "Could not decode Dock artwork");
                return NULL;
            }
            [view stopTimer];
            dock.contentView = next;
            view = next;
            if (fps) [dock display];
        }
        [view play:fps];
    }
    return NULL;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    if (napi_create_function(env, "update", NAPI_AUTO_LENGTH, update, NULL, &fn) != napi_ok)
        return NULL;
    return fn;
}
